import { describe, expect, it, vi, beforeEach } from "vitest";
const mock = vi.hoisted(() => ({ create: vi.fn() }));
vi.mock("openai", () => ({ default: class { responses = { create: mock.create }; } }));
import { ResponsesChatProvider } from "./provider";
import { shortTaskCases } from "./taskIntake.fixtures";
import { taskGap, reviewIntakeAtLimit } from "./taskIntake";
import { proposedPlan } from "./plans";
import { intakeQuestionBudget, reviewCardText } from "./intakeQuestions";
import type { Message } from "./contracts";

const history = () => [{ role: "user", text: shortTaskCases[0].user },
  ...["Первый?", "Второй?", "Третий?"].flatMap(text => [
    { role: "assistant", text }, { role: "user", text: "Не знаю" }])];
const fixture = () => structuredClone(shortTaskCases[0].plan);
describe("Question cap produces a review card, never a clarification refusal", () => {
  beforeEach(() => { vi.stubEnv("OPENAI_API_KEY", "unit-not-secret"); mock.create.mockReset(); });
  it("keeps unanswered essentials unknown after three questions without inventing ownerSkip", () => {
    const p = fixture(), prep = p.taskFrame!.preparation!;
    prep.recipientFirstQuestions![1] = { question: "Unknown condition?", status: "asked", evidence: "", ownerQuestion: "Условие?" };
    prep.essentialFacts = [{ label: "Condition", state: "owner_unknown", evidence: "", question: "Условие?" }];
    expect(taskGap(p, history(), "", true)).toBeUndefined();
    const result = proposedPlan(p);
    expect(result.status).toBe("proposed");
    expect(result.plan.unknowns.join(" ")).toContain("Condition");
    expect(result.plan.unknowns.join(" ")).toContain("Unknown condition?");
    expect(prep.proceedWithout).toBeNull();
    expect(prep.recipientFirstQuestions![1].status).toBe("asked");
  });
  it("treats a reasoned notNeeded question as non-blocking, not a known fact", () => {
    const p = fixture(), q = p.taskFrame!.preparation!.recipientFirstQuestions![1];
    q.status = "notNeeded"; q.evidence = "The recipient can answer this goal without that detail.";
    expect(taskGap(p, history().slice(0, 1), "", true)).toBeUndefined();
    const card = proposedPlan(p).plan;
    expect(card.ownerFacts.join(" ")).toContain("Не требуется для цели");
    q.evidence = "";
    expect(taskGap(p, history().slice(0, 1), "", true)).toBe("essentials");
  });
  it("demotes invented known evidence and fabricated waiver instead of granting permission", () => {
    const p = fixture(), prep = p.taskFrame!.preparation!;
    prep.recipientFirstQuestions![0].evidence = "Invented fact";
    prep.recipientFirstQuestions![1].status = "ownerSkip";
    prep.recipientFirstQuestions![1].evidence = "Звони так";
    prep.proceedWithout = "Звони так";
    p.ownerFacts.push("Invented fact");
    const safe = reviewIntakeAtLimit(p, history());
    expect(safe.ownerFacts).not.toContain("Invented fact");
    expect(safe.taskFrame!.preparation!.recipientFirstQuestions![0].status).toBe("asked");
    expect(safe.taskFrame!.preparation!.recipientFirstQuestions![1].status).toBe("asked");
    expect(safe.taskFrame!.preparation!.proceedWithout).toBeNull();
    expect(taskGap(safe, history(), "", true)).toBeUndefined();
  });
  it("repairs a paraphrased source pointer and tolerates repeated unanswered questions at the cap", () => {
    const p = fixture(), prep = p.taskFrame!.preparation!;
    prep.taskEvidence = "Model paraphrase, not an owner quote";
    prep.recipientFirstQuestions = Array.from({ length: 3 }, () => ({
      question: "Same missing detail?", status: "asked" as const, evidence: "", ownerQuestion: "Повтор?" }));
    p.taskFrame!.openingApproval = { kind: "accepted_suggestion", evidence: "Never actually approved" };
    const opening = p.secretaryOpening!.firstPhrase;
    const safe = reviewIntakeAtLimit(p, history());
    expect(safe.taskFrame!.preparation!.taskEvidence).toBe(history()[0].text.slice(0, 500));
    expect(safe.taskFrame!.openingApproval.kind).toBe("card_review");
    expect(safe.secretaryOpening!.firstPhrase).toBe(opening);
    expect(safe.unknowns.join(" ")).toContain("Первая фраза");
    expect(taskGap(safe, history(), "", true)).toBeUndefined();
    expect(taskGap(safe, history().slice(0, 1), "", true)).toBe("opening");
  });
  it.each([true, false])("forces a card and one confirmation even with refusal/no prose: %s", async refusal => {
    const p = fixture();
    p.taskFrame!.preparation!.recipientFirstQuestions![1] =
      { question: "Unknown detail?", status: "asked", evidence: "", ownerQuestion: "Another?" };
    mock.create.mockReturnValue({ withResponse: async () => ({ data: (async function* () {
      if (refusal) yield { type: "response.output_text.delta", delta: "Лимит исчерпан, не подготовлю карточку." };
      yield { type: "response.output_item.done", item: { type: "function_call", name: "propose_call_plan",
        call_id: "unit-card", arguments: JSON.stringify(p) } };
      yield { type: "response.completed", response: { output: [] } };
    })() }) });
    const events = [];
    for await (const e of new ResponsesChatProvider({ available: () => false } as any)
      .generate(history().map(m => ({ ...m, status: "complete" })) as Message[], [], new AbortController().signal, undefined, undefined, true, { language: "ru" }))
      events.push(e);
    expect(mock.create.mock.calls[0][0].tool_choice).toEqual({ type: "function", name: "propose_call_plan" });
    expect(events.some(e => e.action?.status === "proposed")).toBe(true);
    const text = events.map(e => e.text ?? "").join("");
    expect(text).toContain("Неизвестно:");
    expect(text).toContain("Звонить так?");
    expect(text.endsWith("Звонить так?")).toBe(true);
    expect(text).not.toContain("не подготовлю");
    expect(intakeQuestionBudget(history())?.asked).toBe(3);
    expect(reviewCardText(["Unanswered"], "en")).toContain("Call as shown?");
  });
});
