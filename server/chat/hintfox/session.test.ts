import { EventEmitter } from "node:events";
import { randomUUID } from "node:crypto";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { HintFoxSession } from "./session";

class Socket extends EventEmitter {
  readyState = 1; bufferedAmount = 0; sent: any[] = [];
  send(raw: string) { this.sent.push(JSON.parse(raw)); }
  close() { this.readyState = 3; this.emit("close"); }
  event(e: object) { this.emit("message", Buffer.from(JSON.stringify(e)), false); }
}
const drain = async () => { for (let i = 0; i < 60; i++) await Promise.resolve(); };
function setup(options: { pending?: boolean; known?: boolean; writeFails?: boolean; assistants?: any } = {}) {
  const ws = new Socket(), row: any = { id: randomUUID(), user_id: "owner", conversation_id: randomUUID(),
    state: "admitting", evidence: { language: "ru", phase: "attached", providerAttempted: false } };
  const store = {
    recordProviderError: vi.fn(async () => {}),
    context: vi.fn(async () => ({ history: [], historyMayBeTruncated: false })),
    markAttempt: vi.fn(async () => { row.evidence.providerAttempted = true; }),
    active: vi.fn(async () => { row.state = "active"; }),
    own: vi.fn(async () => row),
    finish: vi.fn(async (_u, _i, _r, seconds) => {
      row.state = seconds !== null || !row.evidence.providerAttempted ? "ended" : "unknown";
      row.evidence.providerSeconds = seconds;
    }),
    saveMessage: vi.fn(async () => { if (options.writeFails) throw Error("DB"); return { id: randomUUID(), sequence: 1 }; }),
  };
  let event!: (e: any) => void, connected!: () => void;
  const peer = { connect: vi.fn(() => options.pending ? new Promise<void>(r => { connected = r; }) : Promise.resolve()),
    send: vi.fn(), close: vi.fn(async () => { if (options.known !== false) event({ type: "session.closed", usage: { seconds: 10 } });
      return options.known !== false; }) };
  const factory = vi.fn((_c, cb) => { event = cb; return peer; });
  const session = new HintFoxSession(row, ws as any, store as any, factory, undefined, options.assistants);
  session.attach();
  return { ws, row, store, peer, factory, session, event: (e: any) => event(e),
    resolve: () => connected(), start: async (ack = true) => {
      ws.event({ type: "start", contractVersion: 1, sessionId: row.id }); await drain();
      if (ack) ws.event({ type: "ready.ack", sessionId: row.id });
    } };
}
beforeEach(() => vi.useFakeTimers());
afterEach(() => { vi.useRealTimers(); vi.restoreAllMocks(); vi.unstubAllEnvs(); });
describe("HintFox full duplex server, synthetic sockets only", () => {
  it("native client delegation dispatches in Dev without stopping audio or importing intake into the voice", async () => {
    vi.stubEnv("NODE_ENV", "development"); vi.stubEnv("REPLIT_DEPLOYMENT", "");
    const assistants = { dispatch: vi.fn(async () => "case"), store: { delivery: vi.fn(async () => undefined) } };
    const f = setup({ assistants }); await f.start();
    expect(f.factory.mock.calls[0][0].instructions).toContain("delegate to the client application");
    expect(f.factory.mock.calls[0][0].instructions).not.toContain("Do not delegate.");
    expect(f.factory.mock.calls[0][0].instructions).not.toContain("recipientFirstQuestions");
    f.event({ type: "session.input_transcript.delta", delta: "Подготовь карточку Кате." });
    f.event({ type: "session.delegation.created", delegation: { id: "delegation1", target: "client" } });
    await vi.advanceTimersByTimeAsync(500); await drain();
    expect(assistants.dispatch).toHaveBeenCalledOnce();
    expect(f.ws.readyState).toBe(1);
    f.ws.event({ type: "audio.append", seq: 0, audio: Buffer.alloc(960).toString("base64") });
    await drain(); expect(f.peer.send).toHaveBeenCalledWith(expect.objectContaining({ type: "session.input_audio.append" }));
    await f.session.stop("user");
  });
  it("ignores all persisted language hints when opening Live and keeps sanitized upstream error details", async () => {
    const log = vi.spyOn(console, "info").mockImplementation(() => {});
    const f = setup(); f.row.evidence.language = "en"; f.row.evidence.voiceLanguage = "ru"; await f.start();
    expect(f.factory.mock.calls[0][0].instructions).not.toContain("Initial language");
    f.event({ type: "error", error: { code: "invalid_request_error",
      message: "Unsupported parameter 'audio.input'; token=private-secret" } });
    await drain();
    const entries = log.mock.calls.filter(x => x[0] === "[HintFox]").map(x => JSON.parse(x[1] as string));
    expect(entries.find(x => x.event === "provider_error")).toMatchObject({
      code: "PROVIDER_ERROR", providerCode: "invalid_request_error",
      providerMessage: "Unsupported parameter [quoted]; [credential]" });
    expect(JSON.stringify(entries)).not.toContain("private-secret");
    expect(f.peer.close).toHaveBeenCalledOnce();
    expect(f.store.recordProviderError).toHaveBeenCalledWith(f.row.user_id, f.row.id, "invalid_request_error",
      "Unsupported parameter 'audio.input'; token=private-secret");
  });
  it("reconciles a late closed receipt after an estimated finish, without reopening voice", async () => {
    const f = setup({ known: false }); await f.start();
    await f.session.stop("audio_interrupted"); await drain();
    expect(f.store.finish.mock.calls[0][3]).toBeNull();
    f.event({ type: "session.closed", usage: { seconds: 0 } }); await drain();
    expect(f.store.finish.mock.calls.at(-1)![3]).toBe(0);
    expect(f.peer.connect).toHaveBeenCalledOnce();
    expect(f.store.finish).toHaveBeenCalledTimes(2);
  });
  it("logs ready, only the first accepted audio packet, and the numeric client close code", async () => {
    const log = vi.spyOn(console, "info").mockImplementation(() => {});
    const f = setup(); await f.start();
    f.ws.event({ type: "audio.append", seq: 0, audio: Buffer.alloc(960).toString("base64") });
    f.ws.event({ type: "audio.append", seq: 1, audio: Buffer.alloc(960).toString("base64") });
    f.ws.emit("close", 1006, Buffer.from("PRIVATE CLOSE REASON")); await drain();
    const entries = log.mock.calls.filter(x => x[0] === "[HintFox]").map(x => JSON.parse(x[1] as string));
    expect(entries.filter(x => x.event === "ready")).toHaveLength(1);
    expect(entries.filter(x => x.event === "first_input")).toHaveLength(1);
    expect(entries.find(x => x.event === "client_close")).toMatchObject({
      sessionId: f.row.id, closeCode: 1006, readySeen: true, firstInputSeen: true });
    expect(JSON.stringify(entries)).not.toContain("PRIVATE");
    expect(entries.map(x => x.event).indexOf("ready")).toBeLessThan(entries.map(x => x.event).indexOf("first_input"));
    expect(f.factory).toHaveBeenCalledOnce();
  });
  it("records ready without first input and provider close codes even during cleanup", async () => {
    const log = vi.spyOn(console, "info").mockImplementation(() => {});
    const f = setup(); await f.start();
    f.event({ type: "transport_closed", closeCode: 1011, reason: "PRIVATE UPSTREAM REASON" });
    await drain();
    const entries = log.mock.calls.filter(x => x[0] === "[HintFox]").map(x => JSON.parse(x[1] as string));
    expect(entries.find(x => x.event === "provider_close")).toMatchObject({
      closeCode: 1011, readySeen: true, firstInputSeen: false });
    expect(entries.some(x => x.event === "first_input")).toBe(false);
    expect(JSON.stringify(entries)).not.toContain("PRIVATE");
    expect(f.peer.close).toHaveBeenCalledOnce();
  });
  it("does not open provider until explicit start; validates ready before audio", async () => {
    const f = setup();
    expect(f.factory).not.toHaveBeenCalled();
    await f.start();
    expect(f.factory).toHaveBeenCalledOnce();
    expect(f.ws.sent.find(e => e.type === "ready")).toMatchObject({ model: "gpt-live-1.1", voice: "marin" });
    expect(f.ws.sent.find(e => e.type === "ready")).not.toHaveProperty("context");
    f.ws.event({ type: "audio.append", seq: 0, audio: Buffer.alloc(960).toString("base64") });
    expect(f.peer.send).toHaveBeenCalledWith({ type: "session.input_audio.append", audio: Buffer.alloc(960).toString("base64") });
    await f.session.stop("test");
  });
  it("rejects audio before ready without provider connect", async () => {
    const f = setup(); f.ws.event({ type: "audio.append", seq: 0, audio: "AAA=" }); await drain();
    expect(f.factory).not.toHaveBeenCalled();
    expect(f.ws.sent).toContainEqual(expect.objectContaining({ code: "LIVE_NOT_READY" }));
  });
  it("expires no-start without calling OpenAI or claiming unknown spend", async () => {
    const f = setup(); await vi.advanceTimersByTimeAsync(5001);
    expect(f.factory).not.toHaveBeenCalled(); expect(f.row.state).toBe("ended");
  });
  it("does not enable late-ready microphone after stop during handshake", async () => {
    const f = setup({ pending: true }); await f.start();
    await f.session.stop("user"); f.resolve(); await drain();
    expect(f.store.active).not.toHaveBeenCalled();
    expect(f.ws.sent.some(e => e.type === "ready")).toBe(false);
    expect(f.factory).toHaveBeenCalledOnce();
  });
  it.each(["stop", "disconnect"])("closes provider after %s, single-use stop", async how => {
    const f = setup(); await f.start();
    if (how === "stop") f.ws.event({ type: "stop", reason: "user" }); else f.ws.emit("close");
    await drain(); await f.session.stop("again");
    expect(f.peer.close).toHaveBeenCalledOnce(); expect(f.store.finish).toHaveBeenCalledOnce();
  });
  it("keeps full reserve after lost terminal usage; no reconnect", async () => {
    const f = setup({ known: false }); await f.start(); await f.session.stop("lost");
    expect(f.store.finish).toHaveBeenCalledWith("owner", f.row.id, "lost", null, expect.any(Object));
    expect(f.row.state).toBe("unknown"); expect(f.factory).toHaveBeenCalledOnce();
  });
  it("splits output PCM into bounded frames and preserves sequencing", async () => {
    const f = setup(); await f.start();
    f.event({ type: "session.output_audio.delta", delta: Buffer.alloc(2400).toString("base64") });
    const frames = f.ws.sent.filter(e => e.type === "audio.delta");
    expect(frames.map(e => e.seq)).toEqual([0, 1, 2]);
    expect(frames.map(e => Buffer.from(e.audio, "base64").length)).toEqual([960, 960, 480]);
    await f.session.stop("test");
  });
  it("rejects accelerated, repeated, malformed and oversized input", async () => {
    for (const frame of [{ type: "audio.append", seq: 1, audio: "AAA=" },
      { type: "audio.append", seq: 0, audio: "bad" },
      { type: "audio.append", seq: 0, audio: Buffer.alloc(962).toString("base64") }]) {
      const f = setup(); await f.start(); f.ws.event(frame); await drain();
      expect(f.ws.sent.some(e => e.type === "error")).toBe(true);
      expect(f.peer.send).not.toHaveBeenCalled();
    }
  });
  it("stops with backpressure instead of silently discarding source audio", async () => {
    const f = setup(); await f.start(); f.ws.bufferedAmount = 32001;
    f.event({ type: "session.output_audio.delta", delta: "AAA=" }); await drain();
    expect(f.ws.sent).toContainEqual(expect.objectContaining({ code: "LIVE_BACKPRESSURE" }));
  });
  it("preserves connection when interruption can safely clear only queued output", async () => {
    const f = setup(); await f.start();
    f.ws.event({ type: "interrupt" }); await drain();
    expect(f.ws.sent).toContainEqual({ type: "playback.reset", epoch: 1 });
    expect(f.peer.close).not.toHaveBeenCalled();
    expect(f.factory).toHaveBeenCalledOnce(); await f.session.stop("test");
  });
  it("does not close on active interruption or relabel a continuous old tail", async () => {
    const f = setup(); await f.start();
    const audio = Buffer.alloc(960); for (let i = 0; i < 960; i += 2) audio.writeInt16LE(2000, i);
    f.event({ type: "session.output_audio.delta", delta: audio.toString("base64") });
    f.ws.event({ type: "interrupt" }); await drain();
    f.event({ type: "session.output_audio.delta", delta: audio.toString("base64") });
    expect(f.ws.sent.filter(e => e.type === "audio.delta").at(-1).epoch).toBe(0);
    expect(f.ws.sent.some(e => e.type === "error")).toBe(false);
    expect(f.peer.close).not.toHaveBeenCalled();
    // Native Live keeps emitting silent PCM, so a transport-packet gap is not
    // a speech boundary. Silence must not keep the old tail locked forever.
    for (let i = 0; i < 3; i++) {
      await vi.advanceTimersByTimeAsync(100);
      f.event({ type: "session.output_audio.delta", delta: Buffer.alloc(960).toString("base64") });
    }
    f.event({ type: "session.output_audio.delta", delta: audio.toString("base64") });
    expect(f.ws.sent.filter(e => e.type === "audio.delta").at(-1).epoch).toBe(1);
    expect(f.factory).toHaveBeenCalledOnce();
    await f.session.stop("test");
  });
  it.each(["explicit", "legacy"])("holds provider PCM during connect and ready until %s acknowledgement", async mode => {
    const f = setup({ pending: true }); await f.start(false);
    f.event({ type: "session.output_audio.delta", delta: Buffer.alloc(960).toString("base64") });
    expect(f.ws.sent.some(e => e.type === "audio.delta")).toBe(false);
    f.resolve(); await drain();
    expect(f.ws.sent.some(e => e.type === "ready")).toBe(true);
    expect(f.ws.sent.some(e => e.type === "audio.delta")).toBe(false);
    if (mode === "explicit") f.ws.event({ type: "ready.ack", sessionId: f.row.id });
    else f.ws.event({ type: "audio.append", seq: 0, audio: Buffer.alloc(960).toString("base64") });
    expect(f.ws.sent.filter(e => e.type === "audio.delta")).toHaveLength(1);
    expect(f.ws.sent.findIndex(e => e.type === "ready")).toBeLessThan(f.ws.sent.findIndex(e => e.type === "audio.delta"));
    await f.session.stop("test");
  });
  it("bounds pre-ready audio, rejects another session ack, and never flushes after stop", async () => {
    const f = setup({ pending: true }); await f.start(false);
    for (let i = 0; i < 20; i++)
      f.event({ type: "session.output_audio.delta", delta: Buffer.alloc(64000).toString("base64") });
    expect((f.session as any).pendingBytes).toBeLessThanOrEqual(24000);
    expect(f.peer.close).not.toHaveBeenCalled();
    await f.session.stop("user"); f.resolve(); await drain();
    expect(f.ws.sent.some(e => e.type === "audio.delta")).toBe(false);
    const other = setup(); await other.start(false);
    other.ws.event({ type: "ready.ack", sessionId: randomUUID() }); await drain();
    expect(other.ws.sent.some(e => e.code === "INVALID_REQUEST")).toBe(true);
  });
  it("buffers while active write is pending, and duplicate ready ack never replays audio", async () => {
    const f = setup(); let activate!: () => void;
    f.store.active.mockImplementationOnce(() => new Promise<void>(resolve => { activate = resolve; }));
    await f.start(false);
    f.event({ type: "session.output_audio.delta", delta: Buffer.alloc(960).toString("base64") });
    expect(f.ws.sent).toHaveLength(0);
    activate(); await drain();
    expect(f.ws.sent.map(e => e.type)).toEqual(["ready"]);
    f.ws.event({ type: "ready.ack", sessionId: f.row.id });
    f.ws.event({ type: "ready.ack", sessionId: f.row.id });
    expect(f.ws.sent.filter(e => e.type === "audio.delta")).toHaveLength(1);
    await f.session.stop("test");
  });
  it("keeps ten consecutive synthetic conversations alive through repeated interrupts and saves both roles", async () => {
    for (let n = 0; n < 10; n++) {
      const f = setup(); await f.start();
      const audio = Buffer.alloc(960, 15).toString("base64");
      for (let turn = 0; turn < 3; turn++) {
        f.event({ type: "session.output_audio.delta", delta: audio });
        f.ws.event({ type: "interrupt" });
        f.event({ type: "session.output_audio.delta", delta: audio }); // stale epoch
        await vi.advanceTimersByTimeAsync(251);
        f.event({ type: "session.input_transcript.delta", delta: "Подожди." });
        f.event({ type: "session.output_transcript.delta", delta: "Слушаю." });
        f.event({ type: "session.output_audio.delta", delta: audio });
      }
      expect(f.peer.close).not.toHaveBeenCalled();
      expect(f.ws.sent.some(e => e.type === "error")).toBe(false);
      expect(f.ws.sent.filter(e => e.type === "playback.reset").map(e => e.epoch)).toEqual([1, 2, 3]);
      await f.session.stop("user");
      expect(f.store.saveMessage).toHaveBeenCalled();
      expect(f.ws.sent.filter(e => e.type === "message.saved").map(e => e.role).sort()).toEqual(["assistant", "user"]);
    }
  });
  it("persists captions once, without a second text model request", async () => {
    const f = setup(); await f.start();
    f.event({ type: "session.input_transcript.delta", delta: "Hi", start_ms: 0, end_ms: 200 });
    f.event({ type: "session.input_transcript.delta", delta: " there", start_ms: 200, end_ms: 400 });
    f.event({ type: "session.output_transcript.delta", delta: "Hello.", start_ms: 0, end_ms: 600 });
    await vi.advanceTimersByTimeAsync(701); await f.session.stop("test");
    expect(f.store.saveMessage).toHaveBeenCalledTimes(2);
    expect(f.ws.sent.filter(e => e.type === "message.saved").map(e => e.text)).toEqual(["Hi there", "Hello."]);
    expect(f.peer.send).not.toHaveBeenCalled();
  });
  it("terminates on history failure, never claims a saved message", async () => {
    const f = setup({ writeFails: true }); await f.start();
    f.event({ type: "session.input_transcript.delta", delta: "Hi" });
    await vi.advanceTimersByTimeAsync(701); await drain();
    expect(f.ws.sent.some(e => e.type === "message.saved")).toBe(false);
    expect(f.ws.sent).toContainEqual(expect.objectContaining({ code: "HISTORY_UNAVAILABLE" }));
  });
  it("rejects huge captions without recursion/hidden truncation", async () => {
    const f = setup(); await f.start();
    f.event({ type: "session.input_transcript.delta", delta: "x".repeat(6001) }); await drain();
    expect(f.ws.sent).toContainEqual(expect.objectContaining({ code: "LIVE_INVALID_TRANSCRIPT" }));
  });
  it.each(["session.delegation.requested", "error", "transport_error"])("stops %s; no tools or fallback", async type => {
    const f = setup(); await f.start(); f.event({ type }); await drain();
    expect(f.peer.close).toHaveBeenCalledOnce(); expect(f.factory).toHaveBeenCalledOnce();
  });
  it("enforces idle limit even when silence PCM keeps arriving", async () => {
    const f = setup(); await f.start();
    await vi.advanceTimersByTimeAsync(29_000);
    f.ws.event({ type: "audio.append", seq: 0, audio: Buffer.alloc(960).toString("base64") });
    await vi.advanceTimersByTimeAsync(1001);
    expect(f.store.finish).toHaveBeenCalledWith("owner", f.row.id, "silence_limit", 10, expect.any(Object));
  });
  it("does not swallow a new phrase with stale tailEpoch after interrupt", async () => {
    const f = setup(); await f.start();
    const tone = Buffer.alloc(960);
    for (let i = 0; i < tone.length; i += 2) tone.writeInt16LE(1200, i);
    const b64 = tone.toString("base64");
    // Interrupt while provider is silent: next output audio must use the NEW epoch immediately.
    f.ws.event({ type: "interrupt" });
    f.event({ type: "session.output_audio.delta", delta: b64 });
    const afterSilentInterrupt = f.ws.sent.filter(e => e.type === "audio.delta").at(-1);
    expect(afterSilentInterrupt?.epoch).toBe(1);
    // Interrupt while provider is actively speaking: tailEpoch expires after 500ms so new phrase is not dropped.
    f.ws.event({ type: "interrupt" });
    f.event({ type: "session.output_audio.delta", delta: b64 });
    const duringTail = f.ws.sent.filter(e => e.type === "audio.delta").at(-1);
    expect(duringTail?.epoch).toBe(1);
    await vi.advanceTimersByTimeAsync(501);
    f.event({ type: "session.output_audio.delta", delta: b64 });
    const afterTailCap = f.ws.sent.filter(e => e.type === "audio.delta").at(-1);
    expect(afterTailCap?.epoch).toBe(2);
  });
});
