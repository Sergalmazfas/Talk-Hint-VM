import express from "express";
import request from "supertest";
import { afterEach, describe, expect, it, vi } from "vitest";
import { prepareCandidate, DEFAULT_SWITCHES, ReadyPhrase, isSimpleGreeting } from "./candidate";
import { turnMetrics, summarizeVoiceTurns, voiceMark, type VoiceTurn, type VoiceMark } from "./metrics";
import { registerAgataVoiceLabRoutes, VOICE_LAB_BASE } from "./routes";
import { VoiceLabReadiness } from "./readiness";
import { publishedBaseline } from "./baseline";
import { COMPACT_VOICE_INSTRUCTIONS } from "./voiceInstructions";

afterEach(() => vi.unstubAllEnvs());
const base = {
  variant: "B" as const, switches: DEFAULT_SWITCHES, text: "Привет", pendingCard: false,
  previousUserTurns: 0, instructions: "Safety.\n\nShared.\n\nSafety.",
  tools: [{ name: "propose_memory_change" }, { name: "propose_call_plan" }], supportedEfforts: ["low"],
};
describe("candidate preparation does not change working Agata", () => {
  it.each(["Привет", "hola", "Hello!", "Здравствуйте."])("recognizes only isolated greetings: %s", text => {
    expect(isSimpleGreeting(text, false, 0)).toBe(true);
    expect(isSimpleGreeting(text, true, 0)).toBe(false);
    expect(isSimpleGreeting(text, false, 1)).toBe(false);
  });
  it.each(["да", "давай заполним мои карточки", "Hola. Can you hear me?",
    "Привет. Подготовь звонок", "Вернусь позже, сначала мои карточки", "GAF", "1200 / 600"])(
    "preserves every already allowed capability for substantive/ambiguous input: %s", text => {
      const output = prepareCandidate({ ...base, text });
      expect(output.tools).toEqual(/заполним/.test(text) ? base.tools : [{ name: "propose_call_plan" }]);
      expect(output.effort).toBe("low");
    });
  it("never invents unsupported minimal/none, changes model, or routes a second user turn as trivial", () => {
    const output = prepareCandidate(base);
    expect(output.model).toBe("gpt-6-sol");
    expect(output.effort).toBe("low");
    expect(output.reasoningBlocked).toBe(true);
    expect(prepareCandidate({ ...base, supportedEfforts: ["low", "minimal"] }).effort).toBe("minimal");
    expect(prepareCandidate({ ...base, previousUserTurns: 1, supportedEfforts: ["none"] }).effort).toBe("low");
  });
  it("A remains byte-identical; switches cannot alter it", () => {
    const output = prepareCandidate({ ...base, variant: "A", supportedEfforts: ["none"] });
    expect(output.instructions).toBe(base.instructions);
    expect(output.tools).toEqual(base.tools);
    expect(output.effort).toBe("low");
    expect(Object.values(output.changes)).toEqual([false, false, false, false]);
  });
  it("replaces the long B prompt, never the A prompt or the history", () => {
    const output = prepareCandidate(base);
    expect(output.instructions).toBe(COMPACT_VOICE_INSTRUCTIONS);
    expect(prepareCandidate({ ...base, switches: { ...DEFAULT_SWITCHES, compactInstructions: false } }).instructions)
      .toBe(base.instructions);
  });
  it("bounds phrase buffers and physically drops queued fragments on cancellation", () => {
    const p = new ReadyPhrase();
    expect(p.push("A partial")).toBe("");
    p.cancel();
    expect(p.push("New reply.", true)).toBe("New reply.");
    expect(() => p.push("x".repeat(20_001))).toThrow("VOICE_LAB_PHRASE_TOO_LARGE");
  });
  it("emits a complete first phrase while the rest is still pending", () => {
    const p = new ReadyPhrase();
    expect(p.push("Первая фраза. Вторая")).toBe("Первая фраза.");
    expect(p.push(" фраза.", true)).toBe(" Вторая фраза.");
  });
  it.each(["Price $189.99", "3.1 cubic feet", "Dr. Smith", "Mt. Vernon", "St. Louis", "ул. Ленина"])(
    "does not split address, abbreviation or decimal: %s", text => {
      const p = new ReadyPhrase();
      expect(p.push(text)).toBe("");
      expect(p.push("", true)).toBe(text);
    });
});
function turn(outcome: VoiceTurn["outcome"] = "complete", ms = 1200): VoiceTurn {
  const points: [VoiceMark["point"], VoiceMark["source"], number][] = [
    ["T0", "local_vad", 100], ["T1", "server_event", 5000], ["T2", "server_event", 5100],
    ["T3", "server_event", 5500], ["T4", "server_event", 5520], ["T5", "output_analyzer", 100 + ms],
  ];
  return { variant: "A", turn: "turn1", responseId: 1, epoch: 0, outcome, warmup: false,
    marks: points.map(([point, source, milliseconds]) => ({
      turn: "turn1", responseId: 1, epoch: 0, point, source, milliseconds, uncertaintyMs: 20,
      clock: point === "T0" || point === "T5" ? "client" : "server",
    })) };
}
describe("honest voice timing", () => {
  it("calculates same-clock spans and never subtracts server time from client time", () => {
    const metrics = turnMetrics(turn());
    expect(metrics.total).toMatchObject({ ms: 1200, uncertaintyMs: 40, source: "output_analyzer" });
    expect(metrics.firstToken?.ms).toBe(400);
    expect(metrics.delivery?.ms).toBe(20);
    expect(metrics.retellBeforeServer).toBeNull();
    expect(metrics.retellVoice).toBeNull();
  });
  it.each(["cancelled", "failed", "incomplete"] as const)("keeps %s separate, not a zero-latency win", outcome => {
    expect(turnMetrics(turn(outcome)).total).toBeNull();
    const report = summarizeVoiceTurns([turn(), turn(outcome)]);
    expect(report[0]).toMatchObject({ attempted: 2, measured: 1, failed: 1, medianMs: 1200 });
  });
  it("does not manufacture results for an empty experiment or incomplete marks", () => {
    expect(summarizeVoiceTurns([])[0]).toMatchObject({ medianMs: null, worstMs: null, measured: 0 });
    const t = turn(); t.marks = t.marks.filter(m => m.point !== "T5");
    expect(summarizeVoiceTurns([t])[0]).toMatchObject({ unmeasured: 1, medianMs: null, worstMs: null });
  });
  it("separates warmups and does not pool different audible measurement methods", () => {
    const warmup = { ...turn(), warmup: true };
    const manual = turn("complete", 800); manual.marks.at(-1)!.source = "manual_audible";
    expect(summarizeVoiceTurns([warmup, turn(), manual])[0])
      .toMatchObject({ attempted: 2, warmups: 1, mixedMethods: true, medianMs: null });
  });
  it("rejects speech, credentials, talking events, duplicate points and cross-turn marks", () => {
    const t = turn();
    expect(voiceMark.safeParse({ ...t.marks[0], text: "private" }).success).toBe(false);
    expect(voiceMark.safeParse({ ...t.marks.at(-1), source: "talking_event" }).success).toBe(false);
    expect(() => turnMetrics({ ...t, marks: [...t.marks, t.marks[0]] })).toThrow("DUPLICATE_MARK");
    expect(() => turnMetrics({ ...t, marks: t.marks.map(m => ({ ...m, epoch: 1 })) })).toThrow("CROSS_TURN");
  });
});
describe("preparation ACL and no paid side effects", () => {
  const open: express.RequestHandler = (_req, _res, next) => next();
  function app(gate = open) {
    const a = express();
    registerAgataVoiceLabRoutes(a, new VoiceLabReadiness(async () => "different Dev source"), gate);
    return a;
  }
  it.each(["production", "test"])("is absent outside actual development: %s", async env => {
    vi.stubEnv("NODE_ENV", env);
    expect((await request(app()).get(`${VOICE_LAB_BASE}/status`)).status).toBe(404);
    expect((await request(app()).post(`${VOICE_LAB_BASE}/start`).send({})).status).toBe(404);
  });
  it("also rejects a deployment mistakenly labelled development", async () => {
    vi.stubEnv("NODE_ENV", "development"); vi.stubEnv("REPLIT_DEPLOYMENT", "1");
    expect((await request(app()).get(`${VOICE_LAB_BASE}/protocol`)).status).toBe(404);
  });
  it("requires admin on every endpoint, including report and start", async () => {
    vi.stubEnv("NODE_ENV", "development"); vi.stubEnv("REPLIT_DEPLOYMENT", "0");
    const denied = app((_req, res) => { res.sendStatus(403); });
    for (const endpoint of ["status", "report", "protocol"])
      expect((await request(denied).get(`${VOICE_LAB_BASE}/${endpoint}`)).status).toBe(403);
    expect((await request(denied).post(`${VOICE_LAB_BASE}/start`).send({})).status).toBe(403);
  });
  it("reports mismatches and does not pretend source hashes are a runnable baseline", async () => {
    vi.stubEnv("NODE_ENV", "development"); vi.stubEnv("REPLIT_DEPLOYMENT", "0");
    const response = await request(app()).get(`${VOICE_LAB_BASE}/status`);
    expect(response.status).toBe(200);
    expect(response.headers["cache-control"]).toBe("no-store");
    expect(response.body.baseline.ready).toBe(false);
    expect(response.body.baseline.sources).toHaveLength(Object.keys(publishedBaseline.sources).length);
    expect(response.body.paidEnabled).toBe(false);
    expect(response.body.sessions).toEqual([]);
  });
  it("old paid flags, money and replay cannot license a live call", async () => {
    vi.stubEnv("NODE_ENV", "development"); vi.stubEnv("REPLIT_DEPLOYMENT", "0");
    vi.stubEnv("CHAT_LAB_PAID_ENABLED", "true"); vi.stubEnv("CHAT_AGATA_DAILY_USD", "5");
    const a = app();
    expect((await request(a).post(`${VOICE_LAB_BASE}/start`).send({ cap: 5 })).status).toBe(403);
    for (let i = 0; i < 2; i++) {
      const response = await request(a).post(`${VOICE_LAB_BASE}/start`)
        .set("X-Agata-Voice-Lab", "1").send({ cap: 5, approved: true });
      expect(response.status).toBe(409);
      expect(response.body.error).toBe("VOICE_LAB_LIVE_NOT_APPROVED");
    }
    const report = await request(a).get(`${VOICE_LAB_BASE}/report`);
    expect(report.body.spend.chargedTests).toBe(0);
    expect(report.body.statistics.every((s: any) => s.medianMs === null)).toBe(true);
  });
});
