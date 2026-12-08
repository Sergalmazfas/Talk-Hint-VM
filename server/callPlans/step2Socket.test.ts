import { describe, expect, it } from "vitest";
import { manualSecretaryPlan, normalizeManualSecretaryInstruction } from "./manualSecretary";
import { questionnairePlan } from "./questionnaire";
import { secretaryPlanFromInstruction } from "../../shared/callPlan";

describe("Step 2: Secretary screen & Hint questionnaire -> unified socket", () => {
  it("turns manual Secretary screen input into a structured Katya card with firstPhrase, recipient, boundaries and unknowns", () => {
    const raw = "Позвонить в Love's Tire Shop, спросить Джона. Узнать цену 2 шин Michelin 11R22.5. Ничего не бронировать и не оплачивать.";
    const phone = "+13055550199";
    const plan = manualSecretaryPlan(raw, phone);
    expect(plan.executor).toBe("secretary");
    expect(plan.targetPhone).toBe(phone);
    expect(plan.secretaryOpening?.firstPhrase).toBeTruthy();
    expect(plan.sayAsk[0]).toBe(plan.secretaryOpening?.firstPhrase);
    expect(plan.ownerFacts.some(f => f.includes("Love's Tire Shop"))).toBe(true);
    expect(plan.ownerFacts.some(f => f.includes("Джона"))).toBe(true);
    expect(plan.disclosurePolicy.forbidden.length).toBeGreaterThan(0);
    expect(plan.unknowns.length).toBeGreaterThan(0);
    expect(plan.unknowns[0]).toContain("чем грозит");

    // Passes through the unified secretaryInstruction socket and round-trips cleanly
    const instruction = normalizeManualSecretaryInstruction(raw, phone);
    expect(instruction.startsWith("Owner-approved call plan.")).toBe(true);
    const parsed = secretaryPlanFromInstruction(instruction, phone);
    expect(parsed?.secretaryOpening?.firstPhrase).toBe(plan.secretaryOpening?.firstPhrase);
  });

  it("sets Hint questionnaire language from conversation (not hardcoded en), fills unknowns and ownerAnswerFacts", () => {
    const plan = questionnairePlan({
      goal: "Позвонить врачу и узнать результаты анализа крови",
      history: [
        { role: "assistant", content: JSON.stringify({ reply: "Кому звоним и какие ваши данные могут спросить?" }) },
        { role: "user", content: "Звоню в клинику, меня зовут Сергей, мой номер 954-218-7485, телефон iPhone 15 Pro." },
      ],
      opening: {
        phraseEn: "Hi, my name is Sergey. I'm calling to check my blood test results.",
        translation: "Здравствуйте, меня зовут Сергей. Звоню узнать результаты анализа крови.",
      },
    });
    expect(plan.executor).toBe("hint");
    expect(plan.language).toBe("ru");
    expect(plan.unknowns.length).toBeGreaterThan(0);
    expect(plan.unknowns[0]).toContain("чем грозит");
    expect(plan.ownerAnswerFacts?.some(f => f.kind === "phone" && f.value === "954-218-7485")).toBe(true);
    expect(plan.ownerAnswerFacts?.some(f => f.kind === "name" && f.value === "Сергей")).toBe(true);
    expect(plan.ownerAnswerFacts?.some(f => f.kind === "device" && f.value === "iPhone 15 Pro")).toBe(true);
  });
});
