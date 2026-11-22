import { afterEach, expect, it, vi } from "vitest";
const network = vi.hoisted(() => ({ create: vi.fn() }));
vi.mock("openai", () => ({ default: class { responses = { create: network.create }; } }));
import { SecretaryConversationEngine } from "../secretary/conversationEngine";
import { speedEngine } from "./speedRuntime";
import { C_NO_LOOP_POLICY } from "../rehearsal/cNoLoop";
import { MANNERS_V1_POLICY } from "../rehearsal/mannersV1";
import { LIVE_V2_STYLE, LIVE_V2_IDENTITY, LIVE_V2_FIRST_REPLY } from "../rehearsal/liveV2";
import { secretaryIntroductionPolicy } from "../secretary/ownerIdentity";
import { PHONE_OPENING_POLICY } from "../secretary/opening";
import { PHONE_C_NO_LOOP_POLICY } from "../secretary/cNoLoop";
import { defaultRehearsalScenes, rehearsalInstruction } from "../rehearsal/catalog";
import { PURPOSE_FIRST_CORE } from "../secretary/purposeFirst";
afterEach(() => { vi.useRealTimers(); vi.unstubAllEnvs(); vi.clearAllMocks(); });
it("refuses experimental engines outside Dev and in a deployment", () => {
  vi.stubEnv("NODE_ENV", "production");
  expect(() => speedEngine("fixture-owner", "Fictional test only", "B")).toThrow("SPEED_DEV_ONLY");
  vi.stubEnv("NODE_ENV", "development"); vi.stubEnv("REPLIT_DEPLOYMENT", "1");
  expect(() => speedEngine("fixture-owner", "Fictional test only", "C")).toThrow("SPEED_DEV_ONLY");
});
function setup() {
  vi.stubEnv("NODE_ENV", "development"); vi.stubEnv("REPLIT_DEPLOYMENT", "0");
  vi.stubEnv("OPENAI_API_KEY", "unit-test-placeholder-not-a-credential");
  return speedEngine("fixture", "Fictional test: clarify the goal only", "C");
}
it("keeps the old rehearsal baseline frozen while the new stand uses actual approved first-phrase C", async () => {
  setup();
  vi.stubEnv("SECRETARY_PURPOSE_FIRST_ENABLED", "true");
  const scene = defaultRehearsalScenes().find(s => s.id === "lost-case-opening")!;
  const instruction = rehearsalInstruction(scene);
  const before = speedEngine("47704265", instruction, "C", undefined,
    { productionRules: true, waiting: false });
  const after = speedEngine("47704265", instruction, "C", undefined,
    { productionRules: true, waiting: false, purposeFirst: true });
  expect(before.instructions).not.toContain(PURPOSE_FIRST_CORE);
  expect(after.instructions).toContain(PURPOSE_FIRST_CORE);
  expect(after.report.phoneRuntime).toMatchObject({ openingPolicy: "approved-first-phrase-v2",
    conversationVersion: "streaming-v1" });
  const emit = vi.fn();
  await after.respond([{ role: "user", content: "How can I help you?" }], new AbortController().signal, emit);
  expect(emit.mock.calls.map(c => c[0]).join("")).toBe(scene.plan.secretaryOpening!.firstPhrase);
  expect(network.create).not.toHaveBeenCalled();
});
it("injects manners only for New Dev rehearsal; ordinary C and production-profile snapshot remain unchanged", () => {
  setup();
  const plain = speedEngine("fixture", "Fictional test", "C");
  const next = speedEngine("fixture", "Fictional test", "C", undefined,
    { productionRules: false, waiting: true, manners: true });
  const previous = speedEngine("fixture", "Fictional test", "C", undefined,
    { productionRules: true, waiting: false });
  expect(next.instructions).toContain("DEV-C REHEARSAL MANNERS");
  expect(plain.instructions).not.toContain("DEV-C REHEARSAL MANNERS");
  expect(previous.instructions).not.toContain("DEV-C REHEARSAL MANNERS");
  expect(() => speedEngine("fixture", "Fictional", "C", undefined,
    { productionRules: true, waiting: false, manners: true })).toThrow("DEV_REHEARSAL_MANNERS_ONLY");
  expect(network.create).not.toHaveBeenCalled();
});
function response(broken = false) {
  return { withResponse: async () => ({
    response: new Response(null, { status: 200, headers: { "x-request-id": "fixture-request-id" } }),
    data: (async function* () {
      if (broken) throw Error("fixture stream interrupted");
      yield { type: "response.output_text.delta", delta: "Hello" };
      yield { type: "response.completed", response: { output: [], usage: { input_tokens: 100, output_tokens: 10 } } };
    })(),
  }) };
}
it("new C uses baseline phone-profile request parameters with only the declared developer policy added", async () => {
  vi.useFakeTimers(); vi.setSystemTime(new Date("2026-11-05T12:00:00Z"));
  setup(); network.create.mockImplementation(() => response());
  const baseline = speedEngine("fixture", "Owner-approved call plan. Ask price, no booking.", "C", undefined,
    { productionRules: true, waiting: false });
  const next = speedEngine("fixture", "Owner-approved call plan. Ask price, no booking.", "C", undefined,
    { productionRules: true, waiting: false, noLoop: true });
  expect(next.instructions).toBe(baseline.instructions);
  expect(next.instructions).not.toContain("DEV WAITING RULES");
  expect(next.instructions).not.toContain("DEV-C REHEARSAL MANNERS");
  for (const e of [baseline, next])
    await e.respond([{ role: "user", content: "Hello, truck service." }], new AbortController().signal, () => {});
  const [before, after] = network.create.mock.calls.map(call => call[0]);
  expect(after).toEqual({ ...before, input: [...before.input, { role: "developer", content: C_NO_LOOP_POLICY }] });
  expect(after).toMatchObject({ model: "gpt-6-sol", reasoning: { effort: "low" }, max_output_tokens: 300, stream: true });
  expect((next.report as any).rehearsalPolicy.placement).toBe("developer-input-per-request");
  expect((baseline.report as any).rehearsalPolicy).toBeUndefined();
});
it("rejects mixing the prompt-only variant with waiting/manners or non-C profiles", () => {
  setup();
  for (const variant of ["A", "B", "C"] as const) {
    expect(() => speedEngine("fixture", "Fictional", variant, undefined,
      { productionRules: false, waiting: true, noLoop: true })).toThrow("DEV_REHEARSAL_C_NO_LOOP_ONLY");
  }
});
it("manners v1 retains promoted C model/reasoning/stream/clarification and only adds the new policy", async () => {
  // Archived experiment: compare with its original C opening, not the new style.
  vi.stubEnv("SECRETARY_BRIEF_OPENING_ENABLED", "false");
  vi.useFakeTimers(); vi.setSystemTime(new Date("2026-11-11T12:00:00Z"));
  setup(); network.create.mockImplementation(() => response());
  const base = speedEngine("fixture", "Owner-approved call plan. Ask price.", "C", undefined,
    { productionRules: true, waiting: false, timed: true });
  base.configurePhoneConversation("streaming-v1");
  const next = speedEngine("fixture", "Owner-approved call plan. Ask price.", "C", undefined,
    { productionRules: true, waiting: false, timed: true, mannersV1: true });
  expect(next.instructions).toBe(base.instructions);
  for (const e of [base, next])
    await e.respond([{ role: "user", content: "Hello, store electronics." }], new AbortController().signal, () => {});
  const [a, b] = network.create.mock.calls.map(c => c[0]);
  expect(b).toEqual({ ...a, instructions: a.instructions + "\n\n" + MANNERS_V1_POLICY });
  expect(b.input.some((m: any) => m.content === PHONE_C_NO_LOOP_POLICY)).toBe(true);
  expect(b).toMatchObject({ model: "gpt-6-sol", reasoning: { effort: "low" }, max_output_tokens: 300, stream: true });
  expect(next.report.phoneRuntime?.conversationVersion).toBe("streaming-v1");
});
it("live v2 preserves C transport while replacing only trusted introduction instructions", async () => {
  vi.stubEnv("SECRETARY_BRIEF_OPENING_ENABLED", "false");
  vi.useFakeTimers(); vi.setSystemTime(new Date("2026-11-11T12:00:00Z"));
  setup(); network.create.mockImplementation(() => response());
  const base = speedEngine("fixture", "Owner-approved call plan. Ask price.", "C", undefined,
    { productionRules: true, waiting: false, timed: true });
  base.configurePhoneConversation("streaming-v1");
  const next = speedEngine("fixture", "Owner-approved call plan. Ask price.", "C", undefined,
    { productionRules: true, waiting: false, timed: true, liveV2: true });
  expect(next.instructions).toBe(base.instructions);
  for (const e of [base, next])
    await e.respond([{ role: "user", content: "Hello, store electronics." }], new AbortController().signal, () => {});
  const [a, b] = network.create.mock.calls.map(c => c[0]);
  expect(b).toEqual({ ...a,
    instructions: a.instructions.replace(secretaryIntroductionPolicy(), LIVE_V2_IDENTITY) + "\n\n" + LIVE_V2_STYLE,
    input: b.input });
  expect(b.input).toHaveLength(a.input.length);
  a.input.forEach((m: any, i: number) => {
    if (m.role === "developer" && m.content === PHONE_OPENING_POLICY) {
      expect(b.input[i].content).not.toContain("introduce yourself immediately");
      expect(b.input[i].content).toContain("recorded announcement or IVR");
    } else if (m.role === "developer" && m.content.startsWith("The completed first speech")) {
      expect(b.input[i].content).toBe(LIVE_V2_FIRST_REPLY);
    } else expect(b.input[i]).toEqual(m);
  });
  expect(b.instructions).not.toContain("Start with the recipient's explicitly known name, then the introduction");
  expect(b.instructions).toContain("answer truthfully and briefly: yes, an AI assistant");
  expect(b.instructions).not.toContain(MANNERS_V1_POLICY);
  expect(next.report.phoneRuntime?.conversationVersion).toBe("streaming-v1");
  expect(next.report.rehearsalPolicy).toMatchObject({ text: LIVE_V2_STYLE, base: "streaming-v1" });
});
it("never permits live v2 together with manners/hold/no-loop experiments", () => {
  setup();
  for (const conflict of [{ mannersV1: true }, { manners: true }, { noLoop: true }, { waiting: true }])
    expect(() => speedEngine("fixture", "Ask price", "C", undefined,
      { productionRules: true, waiting: false, timed: true, liveV2: true, ...conflict })).toThrow();
});
it("reproduces the silent rehearsal full-prompt fallback and now streams without a money envelope", async () => {
  setup(); network.create.mockImplementation(() => response());
  // Historical fallback/rollback remains supported; v2 no longer uses the oversized character.
  vi.stubEnv("SECRETARY_PURPOSE_FIRST_ENABLED", "false");
  const e = speedEngine("fixture", "Owner supplied full plan. " + "Trusted condition. ".repeat(800), "C", undefined,
    { productionRules: true, waiting: false, noLoop: true, timed: true });
  expect(e.instructions.length).toBeGreaterThan(9000);
  expect(e.report.events.some(event => event.type === "compact_fallback_full_prompt")).toBe(true);
  const emit = vi.fn();
  await e.respond([{ role: "user", content: "Hello, tire service." }], new AbortController().signal, emit);
  expect(network.create).toHaveBeenCalledTimes(1);
  expect(emit).toHaveBeenCalledWith("Hello");
  expect((e.report as any).speed.requestBudget).toMatchObject({ modelEnvelopeMicroUsd: null, policy: "time-only", denied: 0 });
  expect(network.create.mock.calls[0][0]).toMatchObject({ model: "gpt-6-sol", max_output_tokens: 300, stream: true });
});
it("reproduces a long multi-turn call: the thirteenth provider request succeeds without paid traffic", async () => {
  network.create.mockImplementation(() => response());
  const e = setup();
  for (let i = 0; i < 20; i++)
    await e.respond([{ role: "user", content: "Continue the test" }], new AbortController().signal, () => {});
  expect(network.create).toHaveBeenCalledTimes(20);
  expect(network.create.mock.calls.every(([body]) => body.service_tier === "default")).toBe(true);
  expect((e.report as any).speed).toMatchObject({ requests: 20, usageRequests: 20, limitReason: null,
    requestBudget: { admitted: 20, totalHeldMicroUsd: 12_000 } });
});
it("stream cancellation keeps its envelope; local money refusals never call OpenAI or count as requests", async () => {
  network.create.mockImplementation(() => response(true));
  const e = setup();
  let denied = false;
  for (let i = 0; i < 100; i++) {
    try { await e.respond([{ role: "user", content: "Pause and resume" }], new AbortController().signal, () => {}); }
    catch (error: any) { if (error.code === "SPEED_SESSION_BUDGET_EXHAUSTED") { denied = true; break; } }
  }
  const m = (e.report as any).speed;
  expect(denied).toBe(true);
  expect(m.requests).toBe(network.create.mock.calls.length);
  expect(m.usageRequests).toBe(0);
  expect(m.requestBudget).toMatchObject({ unknown: m.requests, denied: 1 });
  expect(m.limitReason.code).toBe("SPEED_SESSION_BUDGET_EXHAUSTED");
  expect(m.requestBudget.totalHeldMicroUsd).toBeLessThanOrEqual(2_000_000);
  expect(m.requestLog.every((r: any) => r.httpStatus === 200 && r.requestId === "fixture-request-id")).toBe(true);
});
it("a compact lab override can never affect a telephone engine", () => {
  vi.stubEnv("NODE_ENV", "development");
  expect(() => new SecretaryConversationEngine("fixture", "test", undefined, true, undefined, [], undefined,
    { instructions: "lab", model: "gpt-6-sol" })).toThrow("Speed experiment is Dev-only and never telephone");
});
it("B/C use their actual models, keep test-only permissions and start with zero paid requests", () => {
  vi.stubEnv("NODE_ENV", "development"); vi.stubEnv("REPLIT_DEPLOYMENT", "0");
  vi.stubEnv("OPENAI_API_KEY", "unit-test-placeholder-not-a-credential");
  for (const [variant, model] of [["B", "gpt-6.1-sol"], ["C", "gpt-6-sol"]] as const) {
    const e = speedEngine("fixture", "Fictional test: no prices or commitments", variant);
    expect(e.report.model).toBe(model); expect(e.report.testOnly).toBe(true);
    expect(e.instructions.length).toBeLessThanOrEqual(9000);
    expect((e.report as any).speed.requests).toBe(0);
    expect(e.instructions).toContain("No payments");
  }
});
