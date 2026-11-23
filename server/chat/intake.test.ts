import { describe, it, expect, vi } from "vitest";
// Preserve legacy catalogue/rollback contract; compact instructions have their own taskIntake tests.
import { legacyChatIntakeInstructions as chatIntakeInstructions, chatProfessionData, intakeWarnings, intakeAssessmentSchema, type IntakeAssessment } from "./intake";
import { destinationStandards, actionFields, commonIntakeFields } from "../../shared/intakeCatalog";
import { standardsFor } from "../../shared/teamReview";
import { proposedPlan } from "./plans";
import { professionCardFromProfile } from "../../shared/taskIntake";
import { ChatRepository } from "./repository";
const plan = (executor = "hint") => proposedPlan({ goal: "Узнать условия", executor, language: "en",
  ownerFacts: [], sayAsk: ["Каковы условия?"], expectedQuestions: [], unknowns: [],
  disclosurePolicy: { allowed: [], forbidden: ["Не платить"] }, targetPhone: "+12025550123", voicemail: "skip" }).plan;
describe("Shared pre-call intake, no network/models", () => {
  it("uses the exact same catalogue for chat and both QA teams", () => {
    expect(standardsFor("secretary", {}).destinations).toBe(destinationStandards);
    expect(standardsFor("hint", {}).destinations).toBe(destinationStandards);
    expect(chatIntakeInstructions()).toContain(JSON.stringify(destinationStandards));
    expect(chatIntakeInstructions(true)).toContain("Voice uses this same intake standard");
  });
  it("adds a new catalogue type without editing prompt logic", () => {
    destinationStandards.test_new = { name: "Test", fields: ["deadline"], personal: false, note: "Test" };
    try { expect(chatIntakeInstructions()).toContain('"test_new"'); }
    finally { delete destinationStandards.test_new; }
  });
  it("profession is explicit, owner-specific, and never inferred from free text", () => {
    expect(professionCardFromProfile("driver, need tires")).toBeNull();
    expect(chatIntakeInstructions()).toContain("null — no explicit profile card");
    const card = professionCardFromProfile(JSON.stringify({ professionCard: { profession: "driver" } }));
    expect(chatProfessionData(card)).toContain('"ось"');
    expect(chatProfessionData(card)).toContain('"profession":"driver"');
    expect(chatIntakeInstructions()).not.toContain('"profession":"driver"');
    const a: IntakeAssessment = { action: "ask", destination: "tires", requiresIdentity: false, answers: [] };
    expect(intakeWarnings(plan(), a, [], card).some(w => w.field === "profession:ось")).toBe(true);
    expect(intakeWarnings(plan(), a, []).some(w => w.field.startsWith("profession:"))).toBe(false);
  });
  it("loads only the authenticated owner's structured profession card", async () => {
    const pool = { query: vi.fn().mockResolvedValue({ rows: [{ user_context: JSON.stringify({
      professionCard: { profession: "driver" }, privateUnrelated: "never pass full profile",
    }) }] }) };
    const card = await new ChatRepository(pool as any).professionCard("owner-a");
    expect(pool.query).toHaveBeenCalledWith("SELECT user_context FROM users WHERE id=$1", ["owner-a"]);
    expect(card).toEqual({ profession: "driver" });
    expect(JSON.stringify(card)).not.toContain("privateUnrelated");
  });
  it("a date alone cannot close lease duration, even if the model labels it known", () => {
    const a: IntakeAssessment = { action: "ask", destination: "housing", requiresIdentity: false,
      answers: [{ field: "leaseDuration", state: "known", evidence: "декабрь 2026 и январь 2027" }] };
    expect(intakeWarnings(plan(), a, [a.answers[0].evidence])).toContainEqual(expect.objectContaining({ field: "leaseDuration", reason: "ambiguous" }));
    a.answers[0].evidence = "На 12 месяцев";
    expect(intakeWarnings(plan(), a, ["На 12 месяцев"]).some(w => w.field === "leaseDuration")).toBe(false);
  });
  it("cannot treat assistant guesses, duplicate answers or fabricated unknowns as owner evidence", () => {
    const a: IntakeAssessment = { action: "ask", destination: "housing", requiresIdentity: false,
      answers: [{ field: "leaseDuration", state: "known", evidence: "На 12 месяцев" }] };
    expect(intakeWarnings(plan(), a, ["Декабрь"]).some(w => w.field === "leaseDuration")).toBe(true);
    a.answers[0] = { field: "leaseDuration", state: "owner_unknown", evidence: "Да" };
    expect(intakeWarnings(plan(), a, ["Да"]).find(w => w.field === "leaseDuration")?.reason).toBe("missing");
    a.answers[0].evidence = "Не знаю срок";
    expect(intakeWarnings(plan(), a, ["Не знаю срок"]).find(w => w.field === "leaseDuration")?.reason).toBe("owner_unknown");
    a.answers.push(a.answers[0]);
    expect(intakeWarnings(plan(), a, ["Не знаю срок"]).some(w => w.field === "leaseDuration")).toBe(true);
  });
  it("checks structure without turning an advisory into a call blocker", () => {
    expect(intakeAssessmentSchema.safeParse({ action: "ask", destination: "bank", requiresIdentity: true, answers: [] }).success).toBe(true);
    const p = plan("secretary");
    expect(intakeWarnings(p, { action: "ask", destination: "bank", requiresIdentity: true, answers: [] }, []))
      .toContainEqual(expect.objectContaining({ field: "executor_identity" }));
    expect(p.executor).toBe("secretary"); // Warning is not hidden authorization or a rerouted call.
    expect(p.sayAsk).toEqual(["Каковы условия?"]);
  });
  it("contains privacy, one-question, ambiguity, language-once and executor rules", () => {
    const s = chatIntakeInstructions();
    for (const clause of ["ONE thing per question", "ONE short specific follow-up", "Ask call language once",
      "not a lease length", "NEVER request passwords", "never relay/store a code", "Choose executor yourself",
      "requiresIdentity"]) {
      expect(s).toContain(clause);
    }
  });
  // Contract fixtures, NOT outputs claimed to come from a real model. Real prompt quality needs an authorized model run.
  it.each([
    ["Chase: Grace Freight → Culture B", "bank", "hint", ["Сумма перевода?", "Какая дата перевода?", "ACH, wire, Zelle или чек?"]],
    ["Статус USCIS", "government", "hint", ["Когда подали заявление?", "Номер дела под рукой?", "На каком языке звоните?"]],
    ["Запись к врачу", "medical", "hint", ["Для кого запись?", "Какая причина обращения?", "Какие даты удобны?"]],
    ["Пробил колесо", "tires", "secretary", ["На каком транспорте?", "Какое колесо/ось?", "Где вы сейчас?"]],
    ["1818 Park, квартира 700", "housing", "secretary", ["На какой срок аренда?", "Какой бюджет?", "Какое решение для автоответчика?"]],
  ])("expected intake contract: %s", (_name, destination, executor, questions) => {
    const a: IntakeAssessment = { action: "ask", destination, requiresIdentity: executor === "hint", answers: [] };
    const p = plan(executor);
    const warnings = intakeWarnings(p, a, []);
    for (const field of destinationStandards[destination].fields) expect(warnings.map(w => w.field)).toContain(field);
    expect(questions).toHaveLength(3);
    for (const q of questions) expect(q.match(/\?/g)).toHaveLength(1);
    expect(a.requiresIdentity).toBe(destinationStandards[destination].personal);
    expect(commonIntakeFields).toContain("language");
    expect(actionFields.ask).toContain("questions");
  });
});
