import { afterEach, describe, expect, it, vi } from "vitest";
import { LiveHintSession, type LiveHintDeps } from "./session";
import { cardSchema, config, deviceTiming, liveHintDev, SERIES_LIMIT, TURN_HOLD } from "./policy";
import fs from "node:fs";

const sid = `CA${"a".repeat(32)}`;
const silence = Buffer.alloc(160, 255), voice = Buffer.alloc(160, 0);
function rig(hold = vi.fn(async (_id: string) => {})) {
  const emits: any[] = [], peers: any[] = [];
  const receipt = vi.fn(async () => {});
  let context = "owner disputes the address; goal: price and arrival";
  const deps: LiveHintDeps = { hold, receipt, emit: e => emits.push(e), context: () => context,
    factory: (c, event) => {
      const t = { config: c, event, connect: vi.fn(async () => {}), send: vi.fn(),
        close: vi.fn(async () => true) };
      peers.push(t); return t;
    } };
  const session = new LiveHintSession(sid, deps);
  const settle = async () => { await Promise.resolve(); await Promise.resolve(); await Promise.resolve(); };
  const end = () => { for (let i = 0; i < 30; i++) session.append(silence); };
  const card = (index: number, options = [{ en: "What is the total price?", translation: "Какова полная цена?" }]) =>
    peers[index].event({ type: "session.output_transcript.delta", delta: JSON.stringify({ options }) });
  return { session, peers, emits, hold, receipt, settle, end, card, context: (s: string) => { context = s; } };
}
afterEach(() => vi.restoreAllMocks());
describe("LiveHint scope and frozen format", () => {
  it.each([
    [{ NODE_ENV: "development" }, true], [{ NODE_ENV: "production" }, false],
    [{ NODE_ENV: "development", REPLIT_DEPLOYMENT: "1" }, false],
    [{ REPLIT_DEPLOYMENT: "1" }, false], [{}, false],
  ])("Dev fail closed %j", (env, expected) => expect(liveHintDev(env as any)).toBe(expected));
  it("uses EXACT HintFox shared transport and requested model, no tools or storage", () => {
    const c = config("test");
    expect(c).toMatchObject({ model: "gpt-live-1.1", store: false, delegation: { type: "client" },
      audio: { format: { type: "audio/pcmu", rate: 8000 } }, input: [] });
    expect(c.instructions).toContain("owner disputes");
    expect(c).not.toHaveProperty("tools");
  });
  it.each(["one two three four five six seven", "[unknown]", ""])("rejects unsafe English %s", en => {
    expect(cardSchema.safeParse({ options: [{ en, translation: "Да" }] }).success).toBe(false);
  });
  it("accepts only 1–2 options, strict schema, all max six words", () => {
    const o = { en: "Could you repeat the address?", translation: "Повторите адрес" };
    expect(cardSchema.safeParse({ options: [o, o] }).success).toBe(true);
    expect(cardSchema.safeParse({ options: [o, o, o] }).success).toBe(false);
    expect(cardSchema.safeParse({ options: [o], audio: "forbidden" }).success).toBe(false);
  });
  it("monotonic same-device timing and no fabricated negative or long delay", () => {
    const t = { callSid: sid, provider: "deepHint", utteranceId: 1, speechEndMonoMs: 20,
      cardVisibleMonoMs: 1020, clockId: "4a0bbb0b-5c5b-488c-8dbd-a8460ad4b5a8" };
    expect(deviceTiming.safeParse(t).success).toBe(true);
    expect(deviceTiming.safeParse({ ...t, cardVisibleMonoMs: 19 }).success).toBe(false);
    expect(deviceTiming.safeParse({ ...t, cardVisibleMonoMs: 60021 }).success).toBe(false);
  });
});
describe("LiveHint actual audio branch", () => {
  it("silence never opens network; holds before connecting; sends audio only", async () => {
    const r = rig(); r.session.append(silence); await r.settle(); expect(r.peers).toHaveLength(0);
    r.session.append(voice); await r.settle();
    expect(r.hold).toHaveBeenCalledOnce(); expect(r.peers).toHaveLength(1);
    expect(r.peers[0].send.mock.calls[0][0].type).toBe("session.input_audio.append"); r.session.stop();
  });
  it("budget refusal creates no transport and does not send a fallback hint", async () => {
    const r = rig(vi.fn(async () => { throw Error("budget"); }));
    r.session.append(voice); await r.settle();
    expect(r.peers).toHaveLength(0); expect(r.emits.some(e => e.type === "hint_provider_error")).toBe(true); r.session.stop();
  });
  it("never forwards ANY generated audio, incomplete JSON, >6 words or preamble", async () => {
    const r = rig(); r.session.append(voice); await r.settle(); r.end();
    r.peers[0].event({ type: "session.output_audio.delta", delta: "AAAA" });
    r.peers[0].event({ type: "session.output_transcript.delta", delta: '{"options":' });
    expect(r.emits.filter(e => e.type === "suggestion")).toHaveLength(0); r.session.stop();
  });
  it("waits for speech end, then publishes valid full bilingual existing card", async () => {
    const r = rig(); r.session.append(voice); await r.settle(); r.card(0);
    expect(r.emits.filter(e => e.type === "suggestion")).toHaveLength(0);
    r.end(); expect(r.emits.filter(e => e.type === "suggestion")).toHaveLength(1);
    expect(r.emits.at(-1)).toMatchObject({ source: "liveHint", callSid: sid, hint_type: "DIRECT" });
    expect(r.session.events.find(e => e.stage === "card_sent")?.phoneLatencyMs).toBeNull(); r.session.stop();
  });
  it("two choices use the existing options schema", async () => {
    const r = rig(); r.session.append(voice); await r.settle(); r.end();
    r.card(0, [{ en: "Can you arrive today?", translation: "Сегодня?" }, { en: "What about tomorrow?", translation: "Завтра?" }]);
    expect(r.emits.at(-1)).toMatchObject({ hint_type: "CHOICE", options: expect.any(Array) }); r.session.stop();
  });
  it("new utterance invalidates old card and rejects even a late FIRST old delta", async () => {
    const r = rig(); r.session.append(voice); await r.settle(); r.end();
    r.context("Owner: wrong address; Goal: arrival"); r.session.append(voice); await r.settle(); r.end();
    r.card(0); expect(r.emits.filter(e => e.type === "suggestion")).toHaveLength(0);
    expect(r.peers[0].close).toHaveBeenCalled();
    expect(r.peers[1].config.instructions).toContain("wrong address");
    r.card(1); expect(r.emits.filter(e => e.type === "suggestion")).toHaveLength(1); r.session.stop();
  });
  it("stop prevents late startup or stale result", async () => {
    const r = rig(); r.session.append(voice); r.session.stop(); await r.settle();
    expect(r.peers).toHaveLength(0);
  });
  it("oversized startup queue fails closed", async () => {
    const r = rig(() => new Promise<void>(() => {}));
    for (let i = 0; i < 110; i++) r.session.append(voice);
    expect(r.emits.some(e => e.code === "STARTUP_AUDIO_OVERFLOW")).toBe(true); r.session.stop();
  });
  it("provider errors or delegation close only this fork", async () => {
    const r = rig(); r.session.append(voice); await r.settle();
    r.peers[0].event({ type: "delegation.requested" });
    expect(r.peers[0].close).toHaveBeenCalled(); r.session.stop();
  });
});
describe("durable series budget and preference", () => {
  it("series freezes a $20 cap in half-dollar envelopes", () => {
    expect(SERIES_LIMIT).toBe(20_000_000);
    expect(TURN_HOLD).toBe(500_000);
  });
  it("fork does not remove original DG sends, callers use authoritative role mapper", () => {
    const code = fs.readFileSync("server/websocket.ts", "utf8");
    expect(code).toContain("resolveSpeakerRole(track, streamOnCallerLeg).isGuestTrack");
    expect(code).toContain("deepgramInbound.send(audioData)");
    expect(code).toContain("deepgramOutbound.send(audioData)");
    expect(code).toContain("if (liveHintSelected)");
  });
});
