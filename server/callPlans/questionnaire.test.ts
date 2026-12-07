import { afterEach, describe, expect, it, vi } from "vitest";
import { questionnairePlan } from "./questionnaire";
import { callPlanContext } from "../../shared/callPlan";
import { prepareMessage, prepareOpeningPhrase, clearPrepareState } from "../prepare";

afterEach(() => { vi.unstubAllGlobals(); vi.unstubAllEnvs(); });
const input = {
  goal: "Восстановить интернет у Mint",
  history: [{ role: "user", content: "Mint, вот номер +12025550147, интернет не работает." },
    { role: "assistant", content: JSON.stringify({ reply: "Какой трак и что согласовали?" }) },
    { role: "user", content: "Трак Freightliner Cascadia 2021. Адрес 1818 Park. $75, пятница 10:30, оплата наличными." }],
  opening: { phraseEn: "My mobile internet is not working.", translation: "Не работает интернет." },
};
describe("questionnaire → existing Hint plan", () => {
  it("preserves questions, phone, address, truck and price/time/payment verbatim into Brain context", () => {
    const plan = questionnairePlan(input);
    expect(plan.targetPhone).toBe("+12025550147");
    const context = callPlanContext(plan);
    for (const s of ["Mint", "+12025550147", "1818 Park", "Freightliner Cascadia 2021", "$75", "10:30", "наличными",
      "Какой трак и что согласовали?"]) expect(context).toContain(s);
  });
  it("uses the explicit dial target; does not choose between several unrelated phone numbers", () => {
    const multiple = { ...input, history: [{ role: "user", content: "+12025550147 и +12025550148" }] };
    expect(questionnairePlan(multiple).targetPhone).toBeUndefined();
    expect(questionnairePlan(multiple, "+12025550149").targetPhone).toBe("+12025550149");
    expect(() => questionnairePlan(input, "not a phone")).toThrow();
  });
  it("keeps all long answers, or fails explicitly rather than silently dropping tail facts", () => {
    const long = { ...input, history: [{ role: "user", content: "word ".repeat(160) + " tail-fact" }] };
    expect(questionnairePlan(long).ownerFacts.join("")).toContain("tail-fact");
    expect(() => questionnairePlan({ ...input, history: [{ role: "user", content: "a".repeat(11000) }] })).toThrow();
  });
  it("persists before clearing, replays the same saved plan without a second save, and leaves Secretary alone", async () => {
    vi.stubEnv("OPENAI_API_KEY", "unit-test-not-a-credential");
    const data = (text: string) => ({ ok: true, json: async () => ({ output: [{ type: "message",
      content: [{ type: "output_text", text }] }] }) });
    vi.stubGlobal("fetch", vi.fn()
      .mockResolvedValueOnce(data(JSON.stringify({ reply: "Какой адрес?", proposed_goal: "" })))
      .mockResolvedValueOnce(data(JSON.stringify({ opening_phrase_en: input.opening.phraseEn, translation: "" }))));
    const user = "questionnaire-hook-" + Date.now();
    try {
      await prepareMessage(user, input.history[0].content);
      const persist = vi.fn(async (p: any) => {
        expect(questionnairePlan(p).ownerFacts.join("")).toContain("+12025550147");
        return { id: "saved-plan", planHash: "hash", targetPhone: "+12025550147" };
      });
      const a = await prepareOpeningPhrase(user, input.goal, "confirm-1", "hint", undefined, persist);
      const b = await prepareOpeningPhrase(user, input.goal, "confirm-1", "hint", undefined, persist);
      expect(a).toEqual(b); expect(a.hintPlan?.id).toBe("saved-plan"); expect(persist).toHaveBeenCalledOnce();
      const noSecretary = vi.fn();
      await prepareOpeningPhrase(user + ":secretary", "Other", undefined, "secretary", undefined, noSecretary);
      expect(noSecretary).not.toHaveBeenCalled();
    } finally { clearPrepareState(user); clearPrepareState(user + ":secretary"); }
  });
  it("does not clear answers if plan persistence fails; retry can save the original facts", async () => {
    vi.stubEnv("OPENAI_API_KEY", "unit-test-not-a-credential");
    const data = (value: any) => ({ ok: true, json: async () => ({ output: [{ type: "message",
      content: [{ type: "output_text", text: JSON.stringify(value) }] }] }) });
    vi.stubGlobal("fetch", vi.fn().mockResolvedValueOnce(data({ reply: "Уточню.", proposed_goal: "" }))
      .mockResolvedValue(data({ opening_phrase_en: "I need help with mobile internet.", translation: "" })));
    const user = "questionnaire-retry-" + Date.now();
    try {
      await prepareMessage(user, "Mint +12025550147: интернет не работает.");
      await expect(prepareOpeningPhrase(user, input.goal, "retry", "hint", undefined,
        async () => { throw Error("DB unavailable"); })).rejects.toThrow("DB unavailable");
      const persist = vi.fn(async (p: any) => {
        expect(questionnairePlan(p).ownerFacts.join("")).toContain("интернет не работает");
        return { id: "saved-retry", planHash: "hash" };
      });
      expect((await prepareOpeningPhrase(user, input.goal, "retry", "hint", undefined, persist)).hintPlan?.id)
        .toBe("saved-retry");
    } finally { clearPrepareState(user); }
  });
});
