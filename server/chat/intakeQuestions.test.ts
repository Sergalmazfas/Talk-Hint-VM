import { describe, expect, it } from "vitest";
import { boundedIntakeText, intakeQuestionBudget } from "./intakeQuestions";
describe("Per-assignment clarification budget", () => {
  const start = { role: "user", text: "Попроси Катю узнать условия." };
  const three = ["Первый?", "Второй?", "Третий?"].map(text => ({ role: "assistant", text }));
  it("counts the current assignment, not just the latest owner turn", () => {
    expect(intakeQuestionBudget([start, ...three, { role: "user", text: "Ответ на третий." }]))
      .toEqual({ asked: 3, remaining: 0 });
  });
  it("resets for a new explicit assignment and leaves general chat alone", () => {
    expect(intakeQuestionBudget([start, ...three, { role: "user", text: "Новое поручение: узнай наличие." }]))
      .toEqual({ asked: 0, remaining: 3 });
    expect(intakeQuestionBudget(three)).toBeNull();
    expect(intakeQuestionBudget([start, { role: "assistant", text: "Готово", action: { status: "proposed" } }])).toBeNull();
  });
  it("suppresses a fourth question without truncating speech or hiding a ready card", () => {
    for (const lang of ["ru", "en", "es"]) {
      expect(boundedIntakeText("A fourth question?", 0, lang)).not.toContain("?");
      expect(boundedIntakeText("A fourth question?", 0, lang, true)).not.toContain("?");
    }
    expect(boundedIntakeText("One question?", 1, "en")).toBe("One question?");
    expect(boundedIntakeText("A supported statement.", 0, "en")).toBe("A supported statement.");
  });
});
