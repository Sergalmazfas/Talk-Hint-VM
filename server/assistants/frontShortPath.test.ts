import { describe, expect, it } from "vitest";
import { proposedPlan } from "../chat/plans";
import { FRONT_TOOLS, ASSISTANT_FRONT_INSTRUCTIONS } from "./front";

describe("Step 1 short call intake path", () => {
  it("exposes propose_call_plan and direct assistant dispatch_case on front", () => {
    const names = FRONT_TOOLS.map(t => t.name);
    expect(names).toContain("propose_call_plan");
    expect(names).toContain("dispatch_case");
    const dispatch = FRONT_TOOLS.find(t => t.name === "dispatch_case") as any;
    expect(dispatch.parameters.properties.assistant.enum).toEqual(["tables", "documents", "maps", "memory", "web"]);
    expect(ASSISTANT_FRONT_INSTRUCTIONS).toContain("propose_call_plan");
    expect(ASSISTANT_FRONT_INSTRUCTIONS).toContain("ownerAnswerFacts");
  });

  it("allows Hint card without targetPhone and preserves confirmed ownerAnswerFacts", () => {
    const history = [
      { role: "user", text: "Подготовь Hint звонок в Mint, нет мобильного интернета, мой номер 954-218-7485, телефон iPhone." },
    ];
    const action = proposedPlan({
      goal: "Restore mobile data on Mint Mobile",
      ownerFacts: ["Мой номер 954-218-7485", "Телефон iPhone"],
      ownerAnswerFacts: [
        { kind: "phone", value: "954-218-7485", sourceQuote: "мой номер 954-218-7485", disclosure: "on_request" },
        { kind: "device", value: "iPhone", sourceQuote: "телефон iPhone", disclosure: "on_request" },
      ],
      sayAsk: ["My mobile data stopped working on my iPhone."],
      expectedQuestions: [],
      unknowns: ["Что уже пробовал — чем грозит: поддержка может начать с базовых шагов"],
      disclosurePolicy: { allowed: ["Phone number", "Device model"], forbidden: ["PIN", "Passwords"] },
      language: "en",
      executor: "hint",
      intakeOrigin: "app_chat",
    }, history);
    expect(action.plan.executor).toBe("hint");
    expect(action.plan.targetPhone).toBeUndefined();
    expect(action.plan.ownerAnswerFacts).toHaveLength(2);
    expect(action.plan.ownerAnswerFacts?.[0]).toMatchObject({ kind: "phone", value: "954-218-7485" });
    expect(action.plan.ownerAnswerFacts?.[1]).toMatchObject({ kind: "device", value: "iPhone" });
  });

  it("still blocks Secretary card without US targetPhone", () => {
    expect(() => proposedPlan({
      goal: "Book a massage",
      ownerFacts: [],
      sayAsk: ["Hi, I'd like to book a massage."],
      expectedQuestions: [],
      unknowns: [],
      disclosurePolicy: { allowed: [], forbidden: ["Payments"] },
      language: "en",
      executor: "secretary",
    })).toThrow(/SECRETARY_PHONE_REQUIRED/);
  });

  it("ensures Secretary card always has secretaryOpening.firstPhrase", () => {
    const action = proposedPlan({
      goal: "Ask about Michelin truck tires price and availability",
      ownerFacts: ["Адресат: Love's Tire Shop"],
      sayAsk: ["Hi, do you have Michelin truck tires in stock?"],
      expectedQuestions: [],
      unknowns: ["Размер шины — чем грозит: не смогут назвать точную цену"],
      disclosurePolicy: { allowed: ["Truck tire inquiry"], forbidden: ["Payments"] },
      language: "en",
      executor: "secretary",
      targetPhone: "+13055550199",
    });
    expect(action.plan.secretaryOpening?.firstPhrase).toBe("Hi, do you have Michelin truck tires in stock?");
    expect(action.plan.sayAsk[0]).toBe("Hi, do you have Michelin truck tires in stock?");
  });
});
