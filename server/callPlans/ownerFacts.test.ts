import { readFileSync } from "node:fs";
import { describe, expect, it, vi, afterEach } from "vitest";
import { confirmedHintOwnerFacts, HINT_OWNER_DISCLOSURE_RULES } from "../../shared/hintOwnerFacts";
import { callPlanContext, callPlanSchema, secretaryInstruction } from "../../shared/callPlan";
import { questionnairePlan } from "./questionnaire";
import { eagerPrompt, legacyEagerPrompt } from "../hintEager/policy";
import { buildLiveSystemPrompt } from "../../shared/prompts";
import { prepareOpeningPhrase, getPrepareHistory, clearPrepareState } from "../prepare";

const phone = { kind: "phone", value: "202-555-0147",
  sourceQuote: "Мой номер 202-555-0147.", disclosure: "on_request" };
const input = { goal: "Restore mobile data",
  history: [{ role: "user", content: phone.sourceQuote }],
  opening: { phraseEn: "My mobile data stopped working.", translation: "Не работает интернет." },
  ownerAnswerFacts: [phone] };

afterEach(() => { vi.unstubAllGlobals(); vi.unstubAllEnvs(); });
describe("owner facts → permitted ready-to-say Hint answers", () => {
  it("separates exact owner phone from destination and historical privacy prose", () => {
    const plan = questionnairePlan(input, "+12025550148");
    expect(plan.ownerAnswerFacts).toEqual([phone]);
    expect(plan.targetPhone).toBe("+12025550148");
    expect(plan.disclosurePolicy.allowed.join()).toContain("phone");
    const context = callPlanContext({ ...plan, disclosurePolicy: {
      allowed: [], forbidden: ["personal account details from saved data"] } });
    for (const text of [phone.value, "on_request", "No additional permission",
      "Passwords", "financial account", "historical data", "ready-to-say",
      "no calls", "UNKNOWN"]) expect(context).toContain(text);
    const quoted = questionnairePlan({ ...input, history: [...input.history,
      { role: "assistant", content: "Did you move recently?" },
      { role: "user", content: "Вы спрашивали, переехал ли я. Я ещё не ответил." }] });
    expect(quoted.ownerFacts.join()).toContain("Did you move recently");
    expect(callPlanContext(quoted)).not.toContain("Did you move recently");
    expect(callPlanContext(quoted)).toContain(phone.value);
  });
  it.each(["phone", "name", "address", "device", "truck", "detail"])("preserves %s verbatim with exact owner evidence", kind => {
    const value = { phone: "202-555-0147", name: "Alex Rivera", address: "1818 Park Avenue",
      device: "Samsung S25", truck: "Freightliner Cascadia", detail: "$75" }[kind]!;
    const sourceQuote = `Confirmed: ${value}`;
    expect(confirmedHintOwnerFacts([{ kind, value, sourceQuote, disclosure: "on_request" }], [sourceQuote]))
      .toEqual([{ kind, value, sourceQuote, disclosure: "on_request" }]);
  });
  it("rejects an assistant-only guess, an invented value, missing permission and secret quotes", () => {
    const bad = [phone, { ...phone, value: "202-555-9999" },
      { ...phone, disclosure: "always" },
      { kind: "detail", value: "9172", sourceQuote: "My PIN is 9172", disclosure: "on_request" }];
    expect(confirmedHintOwnerFacts(bad, ["My PIN is 9172"])).toEqual([]);
    expect(confirmedHintOwnerFacts(undefined, [phone.sourceQuote])).toEqual([]);
    for (const sourceQuote of ["Мой ПИН 9172", "Пароль secret", "Номер карты 4111111111111111",
      "Номер счёта 123456789012", "Код подтверждения 9172"]) {
      expect(confirmedHintOwnerFacts([{ kind: "detail", value: sourceQuote.split(" ").at(-1),
        sourceQuote, disclosure: "on_request" }], [sourceQuote])).toEqual([]);
    }
  });
  it("keeps old plans compatible and Secretary's instructions unchanged", () => {
    const { ownerAnswerFacts, ...old } = questionnairePlan(input);
    const parsed = callPlanSchema.parse(old);
    expect(parsed.ownerAnswerFacts).toBeUndefined();
    const secretary = { ...old, executor: "secretary" as const, targetPhone: "+12025550148" };
    expect(callPlanContext(secretary)).not.toContain(HINT_OWNER_DISCLOSURE_RULES);
    expect(secretaryInstruction(secretary)).not.toContain(HINT_OWNER_DISCLOSURE_RULES);
  });
  it("covers both brains and legacy Hint, not only prepared plans", () => {
    for (const prompt of [eagerPrompt("", [], false), legacyEagerPrompt("", [], false),
      buildLiveSystemPrompt({ goal: "" })]) {
      expect(prompt).toContain(HINT_OWNER_DISCLOSURE_RULES);
    }
    const stream = readFileSync("server/websocket.ts", "utf8");
    expect(stream).toContain("ownerContext, plan: preparedPlanContext, conversation:");
    expect(stream).toContain("settingsAndPlanReady.then");
    expect(eagerPrompt("", [], false)).toContain("not digits alone");
  });
  it("extracts in the existing opening request, persists validated evidence before clearing", async () => {
    vi.stubEnv("OPENAI_API_KEY", "unit-test-not-a-credential");
    const user = "owner-facts-unit";
    getPrepareHistory(user).push(...input.history as any);
    const fetchMock = vi.fn().mockResolvedValue({ ok: true, json: async () => ({
      output: [{ type: "message", content: [{ type: "output_text", text: JSON.stringify({
        opening_phrase_en: input.opening.phraseEn, translation: "",
        ownerAnswerFacts: [phone, { ...phone, value: "202-555-9999" }],
      }) }] }],
    }) });
    vi.stubGlobal("fetch", fetchMock);
    const persist = vi.fn(async (p: any) => {
      expect(questionnairePlan(p).ownerAnswerFacts).toEqual([phone]);
      expect(getPrepareHistory(user)).toHaveLength(1);
      return { id: "saved", planHash: "test" };
    });
    try {
      await prepareOpeningPhrase(user, input.goal, undefined, "hint", undefined, persist);
      expect(fetchMock).toHaveBeenCalledOnce();
      expect(JSON.parse(fetchMock.mock.calls[0][1].body).instructions).toContain("ownerAnswerFacts");
      expect(getPrepareHistory(user)).toEqual([]);
    } finally { clearPrepareState(user); }
  });
});
