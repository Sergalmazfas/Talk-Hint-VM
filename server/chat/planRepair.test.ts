import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
const mocks = vi.hoisted(() => ({ create: vi.fn() }));
vi.mock("openai", () => ({ default: class { responses = { create: mocks.create }; } }));
import { taskQuestionIssue, bundledTaskQuestion } from "./taskIntake";
import { correctionFeedback, protectSayAskRepair, PlanValidationError } from "./planValidation";
import { ResponsesChatProvider } from "./provider";
import { shortTaskCases } from "./taskIntake.fixtures";

const base = () => structuredClone(shortTaskCases[0].plan);
afterEach(() => { vi.unstubAllEnvs(); vi.clearAllMocks(); });
beforeEach(() => {
  vi.stubEnv("OPENAI_API_KEY", "offline-test-not-a-credential");
  vi.stubEnv("CHAT_CONCISE_TASK_INTAKE_ENABLED", "true");
});

describe("Single-item Secretary plan repair", () => {
  it.each([
    ["Please explain the available options for collecting this item tomorrow", "length"],
    ["Where? When?", "multiple_questions"],
    ["Where and when?", "multiple_questions"],
    ["Where; ask when?", "multiple_questions"],
    ["Keep it until eight", "deadline"],
    ["Приехать не позднее утра", "deadline"],
    ["No payment", "formulation"],
    ["Без вознаграждения", "formulation"],
    ["I will arrive", "formulation"],
  ])("categorizes %s without returning its contents", (text, reason) => {
    const p = base(); p.sayAsk = ["Is it ready?", text];
    const d = taskQuestionIssue(p)!;
    expect(d).toMatchObject({ index: 1, reasons: expect.arrayContaining([reason]) });
    expect(bundledTaskQuestion(p)).toBe(1);
    expect(JSON.stringify(d)).not.toContain(text);
  });
  it("still accepts exactly eight spoken words and rejects nine", () => {
    const p = base(); p.sayAsk = ["one two three four five six seven eight"];
    expect(taskQuestionIssue(p)).toBeUndefined();
    p.sayAsk[0] += " nine";
    expect(taskQuestionIssue(p)).toMatchObject({ index: 0, reason: "length", wordCount: 9 });
  });
  it("reports every applicable category, preserving the original eight-word check", () => {
    const p = base(); p.sayAsk = ["Please explain everything about the pickup until eight? Where?"];
    expect(taskQuestionIssue(p)?.reasons).toEqual(expect.arrayContaining(["length", "deadline", "multiple_questions"]));
  });
  it("allows replacing/splitting only the selected item", () => {
    const p = base(); p.sayAsk = ["Is it ready?", "Where? When?", "Thank you."];
    const next = structuredClone(p); next.sayAsk.splice(1, 1, "Where?", "When?");
    expect(() => protectSayAskRepair({ plan: p, index: 1, intake: { action: "ask" } },
      next, { action: "ask" })).not.toThrow();
    next.sayAsk[0] = "New request?";
    expect(() => protectSayAskRepair({ plan: p, index: 1, intake: { action: "ask" } },
      next, { action: "ask" })).toThrow("INVALID_CALL_PLAN");
  });
  it.each(["goal", "ownerFacts", "disclosurePolicy", "expectedQuestions", "unknowns", "secretaryOpening",
    "taskFrame", "targetPhone", "executor", "language", "voicemail"])("locks %s outside the target", field => {
    const p = base(), next: any = structuredClone(p);
    next[field] = field === "goal" ? "Other goal" : null;
    expect(() => protectSayAskRepair({ plan: p, index: 0, intake: undefined }, next, undefined))
      .toThrow("INVALID_CALL_PLAN");
  });
  it("locks intake and rejects removal of the item or later neighbours", () => {
    const p = base(); p.sayAsk = ["Opening", "Where? When?", "End"];
    const next = structuredClone(p);
    expect(() => protectSayAskRepair({ plan: p, index: 1, intake: { action: "ask" } }, next, {})).toThrow();
    next.sayAsk.splice(1, 1);
    expect(() => protectSayAskRepair({ plan: p, index: 1, intake: undefined }, next, undefined)).toThrow();
    next.sayAsk = ["Opening", "Where?", "Changed neighbour"];
    expect(() => protectSayAskRepair({ plan: p, index: 1, intake: undefined }, next, undefined)).toThrow();
  });

  const round = (plan: unknown) => ({ withResponse: async () => ({ data: (async function* () {
    const item = { type: "function_call", name: "propose_call_plan", call_id: "offline-proposal",
      arguments: JSON.stringify(plan) };
    yield { type: "response.output_item.done", item };
    yield { type: "response.completed", response: { output: [item], usage: {} } };
  })() }) });
  async function generate(events: any[]) {
    const provider = new ResponsesChatProvider({ available: () => false } as any);
    for await (const e of provider.generate([{ role: "user", text: shortTaskCases[0].user, status: "complete" }] as any,
      [], new AbortController().signal)) events.push(e);
  }
  it("passes index/reason to the one model correction and returns a proposed card", async () => {
    const p = base(); p.sayAsk.push("Please explain the available options for collecting this item tomorrow");
    const n = p.sayAsk.length - 1, fixed = structuredClone(p); fixed.sayAsk[n] = "Which entrance?";
    mocks.create.mockReturnValueOnce(round(p)).mockReturnValueOnce(round(fixed));
    const events: any[] = []; await generate(events);
    const diagnostic = events.find(e => e.validation)?.validation;
    expect(diagnostic.issues[0]).toMatchObject({ path: `sayAsk.${n}`, reason: "length", maximum: 8 });
    const feedback = JSON.parse(mocks.create.mock.calls[1][0].input.find((x: any) => x.type === "function_call_output").output);
    expect(feedback.repairScope).toMatchObject({ index: n, preserveOtherItemsAndFields: true });
    expect(events.find(e => e.action)?.action.plan.sayAsk).toEqual(fixed.sayAsk);
    expect(mocks.create).toHaveBeenCalledTimes(2);
  });
  it("fails closed when correction rewrites another field; never a third request", async () => {
    const p = base(); p.sayAsk.push("Where? When?");
    const fixed = structuredClone(p); fixed.sayAsk.splice(-1, 1, "Where?", "When?");
    fixed.goal += " rewritten";
    mocks.create.mockReturnValueOnce(round(p)).mockReturnValueOnce(round(fixed));
    const events: any[] = [];
    await expect(generate(events)).rejects.toBeInstanceOf(PlanValidationError);
    expect(events.some(e => e.action)).toBe(false);
    expect(mocks.create).toHaveBeenCalledTimes(2);
  });
  it("does not invent target scope for unrelated schema failures", () => {
    expect(JSON.parse(correctionFeedback({ phase: "schema", issues: [{ path: "goal", code: "too_small" }],
      issueCount: 1 }))).not.toHaveProperty("repairScope");
  });
});
