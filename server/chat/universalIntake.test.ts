import { describe, expect, it } from "vitest";
import { UNIVERSAL_KATYA_INTAKE, KATYA_SPEECH_GUIDANCE } from "./universalIntake";
import { CONCISE_CHAT_INSTRUCTIONS, conciseIntakeInstructions } from "./taskInstructions";
import { PROMPT } from "./hintfox/policy";
import { shortTaskCases } from "./taskIntake.fixtures";
import { taskGap, taskGapQuestion, taskQuestionIssue } from "./taskIntake";
import { proposedPlan } from "./plans";
import { PURPOSE_FIRST_CORE, spokenAssignment } from "../secretary/purposeFirst";
import { secretaryInstruction } from "../../shared/callPlan";

const fixture = () => {
  const p = structuredClone(shortTaskCases[0].plan);
  p.taskFrame!.ownerBoundary = { mode: "report_only", allowed: [], reportOnly: [],
    evidence: "No separate boundary was requested.", timeWindows: [] };
  return p;
};
const turns = () => [{ role: "user", text: shortTaskCases[0].user }];
describe("Approved universal task intake, offline", () => {
  it("shares behaviour without importing a profession/item checklist", () => {
    expect(CONCISE_CHAT_INSTRUCTIONS).toContain(UNIVERSAL_KATYA_INTAKE);
    expect(PROMPT).not.toContain(UNIVERSAL_KATYA_INTAKE);
    expect(PROMPT).not.toContain(KATYA_SPEECH_GUIDANCE);
    expect(PROMPT).toContain("Do not delegate");
    expect(PROMPT).toContain("NO tools");
    expect(UNIVERSAL_KATYA_INTAKE).toContain("ОДИН РАЗ");
    expect(UNIVERSAL_KATYA_INTAKE).toContain("где её найти");
    expect(UNIVERSAL_KATYA_INTAKE).toContain("не более трёх");
    expect(UNIVERSAL_KATYA_INTAKE + conciseIntakeInstructions()).not.toMatch(/шина|генератор|стоматолог|диван|массажн/i);
    expect(PURPOSE_FIRST_CORE).toContain(KATYA_SPEECH_GUIDANCE);
  });
  it("doesn't require a separate boundary interview for report-only", () => {
    expect(taskGap(fixture(), turns(), "", true)).toBeUndefined();
    const p = fixture(); p.taskFrame!.ownerBoundary.mode = "within_limits";
    p.taskFrame!.ownerBoundary.allowed = ["Choose any option"];
    expect(taskGap(p, turns(), "", true)).toBe("boundary");
  });
  it("blocks a new card without a readiness assessment, not old/external cards", () => {
    const p = fixture(); delete p.taskFrame!.preparation;
    expect(taskGap(p, turns(), "", true)).toBe("essentials");
    expect(taskGap(p, turns())).toBeUndefined();
  });
  it("blocks a missing essential; accepts only an explicit current-task waiver and presents it", () => {
    const p = fixture(), prep = p.taskFrame!.preparation!;
    prep.essentialFacts = [{ label: "Required specification", state: "owner_unknown",
      evidence: "", question: "Какую характеристику нужно уточнить?" }];
    expect(taskGap(p, turns(), "", true)).toBe("essentials");
    expect(taskGapQuestion("essentials", "ru", p)).toBe(prep.essentialFacts[0].question);
    prep.proceedWithout = "Звони так";
    expect(taskGap(p, [{ role: "user", text: "Звони так" }, ...turns()], "", true)).toBe("essentials");
    expect(taskGap(p, [...turns(), { role: "user", text: "Звони так" }], "", true)).toBeUndefined();
    const action = proposedPlan(p);
    expect(action.plan.unknowns).toContain("Required specification: owner_unknown");
    expect(action.plan.ownerFacts.join("\n")).toContain("Звони так");
    expect(action.status).toBe("proposed");
    prep.proceedWithout = "Не звони так";
    expect(taskGap(p, [...turns(), { role: "user", text: "Не звони так" }], "", true)).toBe("essentials");
  });
  it("doesn't ground known facts in an assistant invention; permits supplied saved facts", () => {
    const p = fixture(), prep = p.taskFrame!.preparation!;
    prep.essentialFacts = [{ label: "Power", evidence: "5 kW", state: "known", question: "" }];
    expect(taskGap(p, [...turns(), { role: "assistant", text: "5 kW" }], "", true)).toBe("essentials");
    expect(taskGap(p, turns(), "Saved profile: 5 kW", true)).toBeUndefined();
    prep.proceedWithout = "Звони так"; prep.essentialFacts[0].evidence = "10 kW";
    expect(taskGap(p, [...turns(), { role: "user", text: "Звони так" }], "Saved profile: 5 kW", true))
      .toBe("essentials");
  });
  it("preserves a long opening after one shortening offer and explicit keep-original answer", () => {
    const p = fixture();
    p.secretaryOpening!.firstPhrase = "Please check whether the original item is still available for pickup today.";
    expect(taskGap(p, turns(), "", true)).toBe("long");
    p.taskFrame!.openingApproval = { kind: "long_explicit", evidence: "Нет, оставь исходную фразу" };
    const history = [...turns(), { role: "assistant", text: "Предлагаю короче: Is it available?" },
      { role: "user", text: "Нет, оставь исходную фразу" }];
    expect(taskGap(p, history, "", true)).toBeUndefined();
    expect(proposedPlan(p).plan.sayAsk[0]).toBe(p.secretaryOpening!.firstPhrase);
    expect(spokenAssignment(secretaryInstruction(p))).toContain("slowly by digits/letters");
    p.sayAsk = ["This is a complete courteous single thought with more than eight ordinary words."];
    expect(taskQuestionIssue(p)).toBeUndefined();
    p.sayAsk = ["Where? When?"]; expect(taskQuestionIssue(p)?.reason).toBe("multiple_questions");
  });
  it("never turns a source-matching failure into a request to repeat already-known facts", () => {
    const p = fixture();
    p.taskFrame!.preparation!.essentialFacts = [{ label: "Known data", state: "known", evidence: "Not in source", question: "" }];
    expect(taskGapQuestion("essentials", "ru", p)).not.toContain("?");
    const history = [...turns(), ...["Первый?", "Второй?", "Третий?"].map(text => ({ role: "assistant", text }))];
    expect(taskGapQuestion("opening", "ru", p, history)).not.toContain("?");
    expect(taskGapQuestion("opening", "ru", p, history)).toContain("Неизвестное укажу в карточке");
  });
  it("waits after the single shortening offer instead of offering another one", () => {
    const p = fixture();
    p.taskFrame!.openingApproval.evidence = "Моя первая фраза";
    const history = [{ role: "user", text: "Моя первая фраза" },
      { role: "assistant", text: "Предлагаю короче: Please confirm this." }];
    const text = taskGapQuestion("long", "ru", p, history);
    expect(text).toContain("Жду ответа");
    expect(text).not.toContain("?");
    expect(text).toContain("Новое сокращение не предлагаю");
  });
});
