import { expect, it } from "vitest";
import { withHintTarget, hintPhone } from "./target";
import { proposedPlan } from "../chat/plans";
import { questionnairePlan } from "./questionnaire";
import { planHash } from "./store";
import type { CallPlan } from "../../shared/callPlan";
const own = "+12025550147", support = "+18005550148";
const plan: CallPlan = { goal: "Restore mobile data", executor: "hint", language: "en",
  ownerFacts: [`Support phone 1-800-555-0148 was given in chat; current validity is unverified.`],
  sayAsk: ["My mobile data stopped working."], expectedQuestions: [], unknowns: [],
  disclosurePolicy: { allowed: [], forbidden: ["No PINs"] } };

it.each([["+1 (800) 555-0148", support], ["1-800-555-0148", support],
  ["800-555-0148", support], ["+442012345678", "+442012345678"],
  ["911", undefined], ["2026-12-07", undefined], ["0123456789", undefined]])(
  "normalizes a supplied phone, not a date/code: %s", (text, expected) => {
    expect(hintPhone(text!)).toBe(expected);
  });
it("puts the recipient phone from current plan evidence into the proposed card BEFORE hashing", () => {
  const result = proposedPlan(plan);
  expect(result.plan.targetPhone).toBe(support);
  expect(result.planHash).toBe(planHash(result.plan));
  expect(result.planHash).not.toBe(planHash(plan));
  expect(plan.targetPhone).toBeUndefined(); // original approved snapshots never rewritten
  expect(result.plan.ownerFacts).toEqual(plan.ownerFacts);
  expect(result.plan.ownerFacts[0]).toContain("unverified");
});
it("never takes the owner's confirmed phone as a destination", () => {
  for (const ownerFacts of [[`My phone number ${own}`], [`Мой номер ${own}`],
    [`Call: my own phone number ${own}`], [`Позвонить: мой собственный номер ${own}`],
    [`Call: owner phone number ${own}`], [`Call: номер моего телефона ${own}`]]) {
    expect(withHintTarget({ ...plan, ownerFacts }).targetPhone).toBeUndefined();
  }
  expect(withHintTarget({ ...plan, ownerFacts: [`Call ${own}`], ownerAnswerFacts: [
    { kind: "phone", value: own, sourceQuote: `Мой номер ${own}`, disclosure: "on_request" },
  ] }).targetPhone).toBeUndefined();
  expect(withHintTarget({ ...plan, ownerFacts: [`Call ${own}`] },
    [{ role: "user", text: `My phone number ${own}` }]).targetPhone).toBeUndefined();
});
it("keeps owner and recipient distinct, even in the same paragraph", () => {
  expect(withHintTarget({ ...plan, ownerFacts: [
    `My phone number ${own}; call ${support}`,
  ] }).targetPhone).toBe(support);
});
it("does not guess between recipients or borrow an unrelated chat phone", () => {
  expect(withHintTarget({ ...plan, ownerFacts: [`Call ${own} or call ${support}`] }).targetPhone).toBeUndefined();
  expect(withHintTarget({ ...plan, ownerFacts: [] }, [
    { role: "assistant", text: `Previous task: support phone ${support}` },
  ]).targetPhone).toBeUndefined();
  for (const ownerFacts of [[`Do not call ${support}`], [`Не звонить ${support}`],
    [`Account number ${support}`], [`PIN ${support}`]]) {
    expect(withHintTarget({ ...plan, ownerFacts }).targetPhone).toBeUndefined();
  }
});
it("leaves an explicit destination and every Secretary plan untouched", () => {
  const explicit = { ...plan, targetPhone: own };
  expect(withHintTarget(explicit)).toBe(explicit);
  const katya = { ...plan, executor: "secretary" as const };
  expect(withHintTarget(katya)).toBe(katya);
});
it("questionnaire uses the typed dial destination, not the supplied account phone", () => {
  const input = { goal: plan.goal, opening: { phraseEn: plan.sayAsk[0], translation: "" },
    history: [{ role: "user", content: `Мой номер ${own}. Интернет не работает.` }] };
  expect(questionnairePlan(input).targetPhone).toBeUndefined();
  expect(questionnairePlan(input, support).targetPhone).toBe(support);
});
