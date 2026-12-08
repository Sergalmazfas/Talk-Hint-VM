import { describe, expect, it } from "vitest";
import { manualSecretaryPlan } from "./manualSecretary";
import { questionnairePlan } from "./questionnaire";
import { proposedPlan } from "../chat/plans";
import { secretaryInstruction, secretaryPlanFromInstruction } from "../../shared/callPlan";
import { signSecretaryConfirmation, verifySecretaryConfirmation } from "../secretary/confirmation";

describe("Night queue fixes (language, signed instruction immutability, empty recipient)", () => {
  it("keeps call language = en for US manual Secretary card with pure English firstPhrase and exact signed instruction", () => {
    const raw = "Позвонить в Love's Tire Shop, спросить Джона. Узнать цену 2 шин Michelin 11R22.5. Ничего не бронировать и не оплачивать.";
    const phone = "+13055550199";
    const plan = manualSecretaryPlan(raw, phone);
    expect(plan.executor).toBe("secretary");
    expect(plan.targetPhone).toBe(phone);
    expect(plan.language).toBe("en");
    // English firstPhrase must contain NO Cyrillic / Russian goal
    expect(plan.secretaryOpening?.firstPhrase).toBeTruthy();
    expect(/[А-Яа-яЁё]/.test(plan.secretaryOpening!.firstPhrase)).toBe(false);
    expect(plan.sayAsk[0]).toBe(plan.secretaryOpening?.firstPhrase);

    // Prepare-card signs the exact structured instruction; verifySecretaryConfirmation matches verbatim
    const instruction = secretaryInstruction(plan);
    const token = signSecretaryConfirmation("owner-1", instruction);
    expect(verifySecretaryConfirmation(token, "owner-1", instruction)).toBe(true);
    const parsed = secretaryPlanFromInstruction(instruction, phone);
    expect(parsed?.secretaryOpening?.firstPhrase).toBe(plan.secretaryOpening?.firstPhrase);
  });

  it("never puts placeholder «Получатель» in recipient; leaves empty + adds unknowns entry", () => {
    const manual = manualSecretaryPlan("Узнать цену замены масла. Ничего не бронировать.", "+13055550199");
    expect(manual.secretaryOpening?.recipient).toBe("");
    expect(manual.unknowns.some(u => /адресат/i.test(u))).toBe(true);

    const proposed = proposedPlan({
      goal: "Ask about oil change price",
      ownerFacts: [],
      sayAsk: ["Hello, I'm calling to ask about oil change pricing."],
      expectedQuestions: [],
      unknowns: [],
      disclosurePolicy: { allowed: [], forbidden: [] },
      language: "ru",
      executor: "secretary",
      targetPhone: "+13055550199",
    }, [{ role: "user", text: "Позвони на +13055550199, узнай цену замены масла" }]);
    expect(proposed.plan.language).toBe("en");
    expect(proposed.plan.secretaryOpening?.recipient).toBe("");
    expect(proposed.plan.unknowns.some(u => /адресат/i.test(u))).toBe(true);
    expect(proposed.plan.ownerFacts.some(f => f.includes("Получатель"))).toBe(false);
  });

  it("forces call language = en for US Hint calls in proposedPlan and defaults Hint questionnaire to en", () => {
    const hintProposed = proposedPlan({
      goal: "Restore mobile data on Mint Mobile",
      ownerFacts: ["Phone: 954-218-7485"],
      sayAsk: ["Hi, my mobile data stopped working on Mint Mobile."],
      expectedQuestions: [],
      unknowns: [],
      disclosurePolicy: { allowed: [], forbidden: [] },
      language: "ru",
      executor: "hint",
    }, [{ role: "user", text: "У меня пропал интернет Mint Mobile, мой номер 954-218-7485" }]);
    expect(hintProposed.plan.language).toBe("en");

    const qPlan = questionnairePlan({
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
    expect(qPlan.executor).toBe("hint");
    expect(qPlan.language).toBe("en");
    expect(qPlan.sayAsk[0]).toBe("Hi, my name is Sergey. I'm calling to check my blood test results.");
    expect(qPlan.unknowns.length).toBeGreaterThan(0);
    expect(qPlan.ownerAnswerFacts?.some(f => f.kind === "phone" && f.value === "954-218-7485")).toBe(true);
    expect(qPlan.ownerAnswerFacts?.some(f => f.kind === "name" && f.value === "Сергей")).toBe(true);
    expect(qPlan.ownerAnswerFacts?.some(f => f.kind === "device" && f.value === "iPhone 15 Pro")).toBe(true);
  });
});
