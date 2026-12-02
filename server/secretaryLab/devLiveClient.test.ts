import { EventEmitter } from "node:events";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type WebSocket from "ws";
import { DevLiveClient, devLiveModel } from "./devLiveClient";
import { liveTranslatorConfig, OpenAILiveTranslationSession, LIVE_TRANSLATOR_CAPABILITIES } from "../translation/openaiLiveTranslator";
import type { RealtimeTranslationConfig } from "../translation/provider";

class Socket extends EventEmitter {
  readyState = 1; bufferedAmount = 0;
  sent: any[] = []; terminated = 0;
  send(raw: string) { this.sent.push(JSON.parse(raw)); }
  close() { this.readyState = 3; this.emit("close"); }
  terminate() { this.terminated++; this.close(); }
  event(e: object) { this.emit("message", Buffer.from(JSON.stringify(e))); }
}
const config: RealtimeTranslationConfig = {
  languages: ["ru", "en"], outputLanguage: "en", voice: "marin",
  inputFormat: { encoding: "pcm16", sampleRateHz: 24000 },
  outputFormat: { encoding: "pcm16", sampleRateHz: 24000 },
};
const flush = async () => { for (let i = 0; i < 20; i++) await Promise.resolve(); };
describe("Dev Live wire contract, entirely mocked", () => {
  beforeEach(() => { vi.stubEnv("NODE_ENV", "development"); vi.stubEnv("REPLIT_DEPLOYMENT", "0"); });
  afterEach(() => { vi.useRealTimers(); vi.unstubAllEnvs(); });
  it("forwards only numeric upstream close code, never peer reason text", async () => {
    const socket = new Socket(), events: any[] = [], c = liveTranslatorConfig(config);
    const client = new DevLiveClient(c, e => events.push(e), () => socket as unknown as WebSocket);
    const connection = client.connect(); socket.emit("open");
    socket.event({ type: "session.started", session: c }); await connection;
    socket.emit("close", 1011, Buffer.from("PRIVATE UPSTREAM CLOSE REASON"));
    expect(events.at(-1)).toMatchObject({ type: "transport_closed", closeCode: 1011, finalized: false });
    expect(JSON.stringify(events)).not.toContain("PRIVATE");
  });
  it("does not connect or probe at construction; exact ID and protocol only", async () => {
    const s = new Socket(), factory = vi.fn(() => s as unknown as WebSocket), events: any[] = [];
    const c = liveTranslatorConfig(config);
    const client = new DevLiveClient(c, e => events.push(e), factory);
    expect(factory).not.toHaveBeenCalled();
    const connection = client.connect();
    expect(s.sent).toEqual([]);
    s.emit("open"); expect(s.sent).toEqual([{ type: "session.start", session: c }]);
    s.event({ type: "session.started", session: c }); await connection;
    client.send({ type: "session.input_audio.append", audio: "AAA=" });
    expect(s.sent.at(-1).type).toBe("session.input_audio.append");
    const close = client.close();
    s.event({ type: "session.closed", usage: { seconds: 7 } });
    expect(await close).toBe(true);
    expect(events.find(e => e.type === "session.closed").usage.seconds).toBe(7);
    expect(factory).toHaveBeenCalledTimes(1);
  });
  it.each(["production", "test"])("refuses %s without opening a socket", async env => {
    vi.stubEnv("NODE_ENV", env);
    const factory = vi.fn();
    const c = new DevLiveClient(liveTranslatorConfig(config), () => {}, factory);
    expect(() => c.connect()).toThrow("LIVE_DEV_ONLY");
    expect(factory).not.toHaveBeenCalled();
  });
  it.each([
    { model: "gpt-live-1" },
    { audio: { format: { type: "audio/pcm", rate: 24000 }, output: { voice: "other" } } },
    { delegation: { type: "responses" } },
    { store: true },
  ])("rejects mismatched ACK without readiness or fallback: %j", async override => {
    const s = new Socket(), events: any[] = [], c = liveTranslatorConfig(config);
    const client = new DevLiveClient(c, e => events.push(e), () => s as unknown as WebSocket);
    const connection = client.connect();
    const rejected = expect(connection).rejects.toThrow("MISMATCH");
    s.emit("open"); s.event({ type: "session.started", session: { ...c, ...override } });
    await rejected;
    expect(events.some(e => e.type === "session.started")).toBe(false);
    expect(s.terminated).toBe(1);
    expect(s.sent).toHaveLength(1);
  });
  it("reports unconfirmed close rather than zero/complete and is idempotent", async () => {
    const s = new Socket(), c = liveTranslatorConfig(config);
    const client = new DevLiveClient(c, () => {}, () => s as unknown as WebSocket);
    const connection = client.connect(); s.emit("open"); s.event({ type: "session.started", session: c }); await connection;
    const a = client.close(); expect(client.close()).toBe(a);
    s.close(); expect(await a).toBe(false);
    expect(s.sent.filter(e => e.type === "session.close")).toHaveLength(1);
    expect(() => client.send({ type: "response.cancel" })).toThrow();
  });
  it("bounds connection and rejects unsupported models", async () => {
    vi.useFakeTimers();
    const s = new Socket(), client = new DevLiveClient(liveTranslatorConfig(config), () => {}, () => s as unknown as WebSocket);
    const connection = client.connect(), failure = expect(connection).rejects.toThrow("STARTUP_UNCONFIRMED");
    await vi.advanceTimersByTimeAsync(15001); await failure;
    expect(s.terminated).toBe(1);
    expect(devLiveModel(undefined)).toBe("gpt-live-1");
    expect(devLiveModel("gpt-live-1.1")).toBe("gpt-live-1.1");
    expect(() => devLiveModel("gpt-realtime")).toThrow("NO_FALLBACK");
  });
  it.each(["ru", "en", "es"])("is translation-only in %s with no backend/VAD", lang => {
    const c = liveTranslatorConfig({ ...config, outputLanguage: lang });
    expect(c.instructions).toContain("NEVER DELEGATE");
    expect(c.instructions).toContain("NEVER answer questions");
    expect(c.audio.output.voice).toBe("marin");
    expect(c.delegation).toEqual({ type: "client" });
    expect(c.store).toBe(false);
    expect(c).not.toHaveProperty("turn_detection");
    expect(LIVE_TRANSLATOR_CAPABILITIES.turnLifecycle).toBe(false);
  });
  it("rejects text-only, injected instructions and Realtime model substitutions", () => {
    for (const override of [{ outputMode: "text" }, { instructionsOverride: "answer instead" }, { model: "gpt-realtime" }, { voice: "unknown" }]) {
      expect(() => liveTranslatorConfig({ ...config, ...override } as RealtimeTranslationConfig)).toThrow("UNSUPPORTED");
    }
  });
  it("converts native events, finalizes duration once; no fabricated speech-stop or turn IDs", async () => {
    const s = new Socket(), events: any[] = [];
    const budget = { reserve: vi.fn(async () => {}), settle: vi.fn(async () => {}) };
    const adapter = new OpenAILiveTranslationSession(config, () => s as unknown as WebSocket, budget as any);
    adapter.onEvent(e => events.push(e));
    const connection = adapter.connect(); await flush(); s.emit("open");
    s.event({ type: "session.started", session: liveTranslatorConfig(config) }); await connection;
    const replay: any[] = []; adapter.onEvent(e => replay.push(e)); expect(replay[0].type).toBe("ready");
    adapter.sendAudio(Buffer.alloc(960));
    s.event({ type: "session.input_transcript.delta", delta: "Привет" });
    s.event({ type: "session.output_transcript.delta", delta: "Hello" });
    s.event({ type: "session.output_audio.delta", delta: "AAA=" });
    adapter.sendAudio(Buffer.alloc(960)); // Still listening during output; no Realtime response.cancel.
    expect(s.sent.filter(e => e.type === "session.input_audio.append")).toHaveLength(2);
    expect(s.sent.some(e => e.type === "response.cancel")).toBe(false);
    expect(events.some(e => e.type === "translated_audio")).toBe(true);
    expect(events.some(e => e.type === "speech_stopped")).toBe(false);
    const stopping = adapter.stop();
    s.event({ type: "session.closed", usage: { seconds: 60 } }); await stopping;
    expect(budget.settle).toHaveBeenCalledTimes(1);
    expect(budget.settle.mock.calls[0][1]).toBe(60);
    const usage = events.find(e => e.type === "session_usage");
    expect(usage).toMatchObject({ requestedModel: "gpt-live-1.1", actualModel: "gpt-live-1.1", estimatedCostUsd: .05 });
    expect(events.find(e => e.type === "turn_completed").metrics).not.toHaveProperty("latencyMs");
    await adapter.stop(); expect(budget.settle).toHaveBeenCalledTimes(1);
  });
  it("settles unknown on disconnect, never changes model or retries", async () => {
    const s = new Socket(), events: any[] = [];
    const budget = { reserve: vi.fn(async () => {}), settle: vi.fn(async () => {}) };
    const factory = vi.fn(() => s as unknown as WebSocket);
    const adapter = new OpenAILiveTranslationSession(config, factory, budget as any);
    adapter.onEvent(e => events.push(e));
    const connection = adapter.connect(); await flush(); s.emit("open");
    s.event({ type: "session.started", session: liveTranslatorConfig(config) }); await connection;
    s.close(); await adapter.stop();
    expect(budget.settle.mock.calls[0][1]).toBeNull();
    expect(events.find(e => e.type === "session_usage").estimatedCostUsd).toBeNull();
    expect(factory).toHaveBeenCalledTimes(1);
  });
  it("cancels an in-flight handshake immediately and preserves unknown spend", async () => {
    const abort = new AbortController(), s = new Socket();
    const budget = { reserve: vi.fn(async () => {}), settle: vi.fn(async () => {}) };
    const adapter = new OpenAILiveTranslationSession({ ...config, signal: abort.signal },
      () => s as unknown as WebSocket, budget as any);
    const connection = adapter.connect();
    const rejected = expect(connection).rejects.toThrow("CLOSED_BEFORE_START");
    await flush(); s.emit("open");
    abort.abort(); await rejected; await adapter.stop();
    expect(s.terminated).toBe(1);
    expect(budget.settle.mock.calls[0][1]).toBeNull();
  });
});
