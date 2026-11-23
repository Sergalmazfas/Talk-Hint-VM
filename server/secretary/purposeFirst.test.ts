import { afterEach, describe, expect, it, vi } from "vitest";
import { SecretaryConversationEngine, type EngineStream } from "./conversationEngine";
import { PURPOSE_FIRST_CORE, purposeFirstPrompt, spokenAssignment } from "./purposeFirst";
import { secretaryInstruction, type CallPlan } from "../../shared/callPlan";
import { proposedPlan } from "../chat/plans";
import { PlanValidationError } from "../chat/planValidation";
import { planHash } from "../callPlans/store";

afterEach(() => vi.unstubAllEnvs());
export const simplePlan: CallPlan = {
  goal: "Ask about a lost AirPods case.",
  ownerFacts: ["Owner reports a lost white AirPods case."],
  sayAsk: ["Hi, I'm calling about a lost AirPods case.", "Has anyone turned it in?"],
  expectedQuestions: [{ q: "What color?", answer: "White." }], unknowns: ["Whether staff found it."],
  disclosurePolicy: { allowed: ["Describe the case."], forbidden: ["No payment or pickup promise."] },
  language: "en", executor: "secretary", targetPhone: "+19185550123", voicemail: "skip",
  secretaryOpening: { firstPhrase: "Hi, I'm calling about a lost AirPods case.",
    recipient: "Test shop", address: null, phoneSource: "Owner-supplied number" },
};
const abort = () => new AbortController().signal;
function engine(plan = simplePlan, owner = "47704265") {
  const calls: unknown[] = [];
  const stream: EngineStream = async function* (r) {
    calls.push(r); yield { type: "text", text: "White." };
    yield { type: "complete", output: [], tools: [] };
  };
  return { e: new SecretaryConversationEngine(owner, secretaryInstruction(plan), stream, true,
    undefined, [], undefined, undefined, "C"), calls };
}
describe("Owner-approved telephone first phrase", () => {
  it("keeps a simple lossless task short and the permanent core below 3000", () => {
    const task = spokenAssignment(secretaryInstruction(simplePlan));
    const p = purposeFirstPrompt(secretaryInstruction(simplePlan), undefined, undefined, [], "2026-11-22T00:00:00.000Z");
    expect(PURPOSE_FIRST_CORE.length).toBeLessThan(3000);
    expect(task.length).toBeLessThan(850);
    expect(p.instructions.length).toBeLessThan(3000);
    for (const s of ["White.", "UNKNOWN", "No payment", "Owner-supplied", "skip"])
      expect(p.instructions.toLowerCase()).toContain(s.toLowerCase());
  });
  it("says exactly the approved opening, with zero model requests or tool effects", async () => {
    const { e, calls } = engine(), out: string[] = [];
    await e.respond([{ role: "user", content: "How can I help you?" }], abort(), s => out.push(s));
    expect(out.join("")).toBe(simplePlan.secretaryOpening!.firstPhrase);
    expect(calls).toEqual([]);
    expect(e.report.phoneRuntime?.openingPolicy).toBe("approved-first-phrase-v2");
  });
  it.each([
    ["Who's calling?", "I'm Katya, Sergey's assistant."],
    ["Who is calling?", "I'm Katya, Sergey's assistant."],
    ["Are you AI?", "Yes."],
    ["Are you a robot?", "Yes."],
  ])("answers %s without volunteered AI disclosure or a fabricated human identity", async (q, expected) => {
    const { e, calls } = engine(), out: string[] = [];
    await e.respond([{ role: "user", content: q }], abort(), s => out.push(s));
    expect(out.join("")).toBe(expected); expect(calls).toHaveLength(0);
  });
  it("does not borrow another owner's identity", async () => {
    const { e } = engine(simplePlan, "another-owner"), out: string[] = [];
    await e.respond([{ role: "user", content: "Who's calling?" }], abort(), s => out.push(s));
    expect(out.join("")).toBe("I'm Katya, the caller's assistant.");
    expect(e.instructions).not.toContain("Sergey");
  });
  it("silently skips voicemail and never speaks the human opening to a menu", async () => {
    const { e, calls } = engine(), out: string[] = [];
    const result = await e.respond([{ role: "user", content: "Please leave your message after the beep." }],
      abort(), s => out.push(s), false, true);
    expect(result).toMatchObject({ farewell: "" }); expect(out).toEqual([]); expect(calls).toEqual([]);
    const menu = engine();
    await menu.e.respond([{ role: "user", content: "Thank you for calling. Press 1 for sales." }],
      abort(), s => out.push(s));
    expect(out).toEqual([]); expect(menu.calls).toEqual([]);
  });
  it("does not repeat the opening after it was spoken, and honors cancellation", async () => {
    const { e, calls } = engine(), out: string[] = [];
    await e.respond([{ role: "agent", content: simplePlan.secretaryOpening!.firstPhrase },
      { role: "user", content: "What color?" }], abort(), s => out.push(s));
    expect(out.join("")).toBe("White."); expect(calls).toHaveLength(1);
    const c = new AbortController(); c.abort();
    await e.respond([{ role: "user", content: "Hello" }], c.signal, s => out.push(s));
    expect(out.join("")).toBe("White.");
  });
  it.each(["Please hold.", "One moment.", "One moment, please?",
    "Hello, how can I help you? One moment, please."])(
    "keeps the approved first phrase silent during hold: %s", async content => {
      const { e, calls } = engine(), out: string[] = [];
      const turns = [{ role: "user" as const, content }];
      await e.respond(turns, abort(), s => out.push(s));
      expect(out).toEqual([]);
      expect(calls).toEqual([]);
      expect(e.report.events.some(x => x.type === "approved_first_phrase_sent")).toBe(false);
      await e.respond([...turns, { role: "user", content: "Thanks for waiting. How can I help you?" }],
        abort(), s => out.push(s));
      expect(out).toEqual([simplePlan.secretaryOpening!.firstPhrase]);
      expect(calls).toEqual([]);
    });
  it("never truncates a large plan, and rollback affects only new engines", () => {
    const old = engine().e;
    const long = { ...simplePlan, ownerFacts: Array.from({ length: 19 }, (_, i) => `${i}:` + "x".repeat(470)) };
    const p = purposeFirstPrompt(secretaryInstruction(long), undefined, undefined, [], "2026-11-22T00:00:00.000Z");
    expect(p.instructions).toContain(long.ownerFacts[18]);
    vi.stubEnv("SECRETARY_PURPOSE_FIRST_ENABLED", "false");
    expect(engine().e.instructions).not.toContain(PURPOSE_FIRST_CORE);
    expect(old.instructions).toContain(PURPOSE_FIRST_CORE);
  });
  it("does not fast-speak over a mandatory first notice", async () => {
    const { e, calls } = engine({ ...simplePlan,
      disclosurePolicy: { ...simplePlan.disclosurePolicy, allowed: ["Required notice before speaking about the case."] } });
    await e.respond([{ role: "user", content: "How can I help you?" }], abort(), () => {});
    expect(calls).toHaveLength(1);
  });
  it("returns a repairable validation error rather than dropping owner facts to fit presentation", () => {
    expect(() => proposedPlan({ ...simplePlan, ownerFacts: Array.from({ length: 19 },
      (_, i) => `Approved fact ${i + 1}`) })).toThrow(PlanValidationError);
  });
  it("displays signed destination and exact opening using existing iOS fields, and hashes changes", () => {
    const a = proposedPlan(simplePlan);
    expect(a.plan.sayAsk[0]).toBe(simplePlan.secretaryOpening!.firstPhrase);
    expect(a.plan.ownerFacts).toContain("Адрес: неизвестно");
    expect(a.plan.ownerFacts).toContain("Источник номера: Owner-supplied number");
    const b = proposedPlan({ ...simplePlan, secretaryOpening: { ...simplePlan.secretaryOpening,
      firstPhrase: "Hi, has anyone found a case?" } });
    expect(b.planHash).not.toBe(a.planHash);
    expect(planHash({ ...a.plan, targetPhone: "+19185550456" })).not.toBe(a.planHash);
    expect(a.status).toBe("proposed"); expect(a.result).toBeUndefined();
  });
});
