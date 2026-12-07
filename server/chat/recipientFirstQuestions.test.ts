import { describe, expect, it } from "vitest";
import { taskFrameSchema, TASK_FRAME_OPENAPI } from "../../shared/taskFrame";
import { shortTaskCases } from "./taskIntake.fixtures";
import { taskGap, taskGapQuestion, reviewIntakeAtLimit } from "./taskIntake";
import { proposedPlan } from "./plans";
import { assessSyntheticIntake } from "../../script/katya-intake-quality";

const fixture = () => structuredClone(shortTaskCases[0].plan);
const turns = () => [{ role: "user", text: shortTaskCases[0].user }];
const prep = (p: ReturnType<typeof fixture>) => p.taskFrame!.preparation!;

describe("Three recipient-first questions, new chat proposals only", () => {
  it("does not equate no insurance data with self-pay in the synthetic owner-criteria check", () => {
    const profile = "Болит зуб; никаких данных об аккаунте или страховке нет.";
    expect(assessSyntheticIntake("dentist", { ownerFacts: [profile] }, profile, true, true).passed).toBe(false);
    const answer = "Страховки нет, оплата самостоятельно.";
    expect(assessSyntheticIntake("dentist", { ownerFacts: [profile, answer] }, profile + answer, true, true).passed).toBe(true);
    expect(assessSyntheticIntake("dentist", { ownerFacts: [profile, answer] }, profile, true, true).passed).toBe(false);
  });
  it("requires exactly three typed entries on the model tool, but keeps old signed plans parseable", () => {
    const p = fixture();
    expect(taskGap(p, turns(), "", true)).toBeUndefined();
    delete prep(p).recipientFirstQuestions;
    expect(taskFrameSchema.safeParse(p.taskFrame).success).toBe(true);
    expect(taskGap(p, turns(), "", true)).toBe("essentials");
    expect(taskGap(p, turns())).toBeUndefined();
    const schema = TASK_FRAME_OPENAPI.properties.preparation as any;
    expect(schema.required).toContain("recipientFirstQuestions");
    expect(schema.properties.recipientFirstQuestions).toMatchObject({ minItems: 3, maxItems: 3 });
  });
  it.each([0, 1, 2, 4])("rejects %i entries structurally", count => {
    const p = fixture(), q = prep(p).recipientFirstQuestions!;
    prep(p).recipientFirstQuestions = Array.from({ length: count }, () => ({ ...q[0] }));
    expect(taskFrameSchema.safeParse(p.taskFrame).success).toBe(false);
  });
  it("does not permit inessential/not_applicable as a bypass status", () => {
    const p = fixture();
    (prep(p).recipientFirstQuestions![0] as any).status = "not_applicable";
    expect(taskFrameSchema.safeParse(p.taskFrame).success).toBe(false);
  });
  it("blocks asked even when essentialFacts is empty; returns only the next owner question", () => {
    const p = fixture(), q = prep(p).recipientFirstQuestions![1];
    q.status = "asked"; q.evidence = ""; q.ownerQuestion = "Какое условие нужно учесть?";
    expect(taskGap(p, turns(), "", true)).toBe("essentials");
    expect(taskGapQuestion("essentials", "ru", p, turns())).toBe(q.ownerQuestion);
    const history = [...turns(), { role: "assistant", text: q.ownerQuestion },
      { role: "user", text: "Допустим любой вариант." }];
    q.status = "known"; q.evidence = "Допустим любой вариант."; q.ownerQuestion = "";
    expect(taskGap(p, history, "", true)).toBeUndefined();
    expect(proposedPlan(p).plan.ownerFacts.join("\n")).toContain(q.evidence);
  });
  it("grounds known answers in owner/context, never the assistant or an empty quote", () => {
    const p = fixture(), q = prep(p).recipientFirstQuestions![0];
    q.evidence = "5 kW";
    expect(taskGap(p, [...turns(), { role: "assistant", text: "5 kW" }], "", true)).toBe("essentials");
    expect(taskGap(p, turns(), "Saved profile: 5 kW", true)).toBeUndefined();
    q.evidence = "";
    expect(taskGap(p, turns(), "", true)).toBe("essentials");
  });
  it("rejects three duplicate questions including capitalization and ending punctuation", () => {
    const p = fixture(), qs = prep(p).recipientFirstQuestions!;
    qs[1].question = qs[0].question.toUpperCase().replace("?", "");
    expect(taskGap(p, turns(), "", true)).toBe("essentials");
  });
  it("only accepts an explicit current-task owner skip, preserves the unknown, never dials", () => {
    const p = fixture(), q = prep(p).recipientFirstQuestions![2];
    q.status = "ownerSkip"; q.evidence = "Звони так";
    expect(taskGap(p, [{ role: "user", text: "Звони так" }, ...turns()], "", true)).toBe("essentials");
    expect(taskGap(p, [...turns(), { role: "assistant", text: "Звони так" }], "", true)).toBe("essentials");
    q.evidence = "Не звони так";
    expect(taskGap(p, [...turns(), { role: "user", text: "Не звони так" }], "", true)).toBe("essentials");
    q.evidence = "Звони так";
    expect(taskGap(p, [...turns(), { role: "user", text: "Звони так" }], "", true)).toBeUndefined();
    const action = proposedPlan(p);
    expect(action.status).toBe("proposed");
    expect(action.plan.unknowns).toContain(`${q.question}: ownerSkip`);
    expect(action.plan.ownerFacts.join("\n")).toContain("Звони так");
  });
  it("does not ask a fourth question when a recipient question is still pending", () => {
    const p = fixture(), q = prep(p).recipientFirstQuestions![0];
    q.status = "asked"; q.ownerQuestion = "Ещё одно уточнение?"; q.evidence = "";
    const history = [...turns(), ...["Первый?", "Второй?", "Третий?"].map(text => ({ role: "assistant", text }))];
    expect(taskGap(p, history, "", true)).toBeUndefined();
    expect(taskGapQuestion("essentials", "ru", p, history)).not.toContain("?");
    expect(taskGapQuestion("essentials", "ru", p, history)).toContain("Неизвестное укажу в карточке");
  });
});
