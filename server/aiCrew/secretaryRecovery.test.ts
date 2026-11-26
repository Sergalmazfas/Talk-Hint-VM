import { describe, expect, it, vi, afterEach } from "vitest";
import { compactFailures, compactInput, compactSchema, nativeShape } from "./secretaryCompact";
import { secretaryEvidence } from "./secretaryReview";
import { prepareSavedCompactRecovery } from "./secretaryRecovery";
import { initialState } from "./domain";

// Redacted regression excerpt from the saved Hyatt conversation, not a new call.
const transcript = [
  { speaker: "guest", text: "Thank you for calling Hyatt Place, Albuquerque Uptown." },
  { speaker: "secretary", text: "Катя нажала 3 (команда отправлена; принятие меню пока неизвестно)." },
  { speaker: "secretary", text: "Hi, do you have a" },
  { speaker: "guest", text: "Hello?" },
  { speaker: "secretary", text: "standard room available for one person tonight?" },
  { speaker: "guest", text: "Yes. I have a king and a double, which was thick." },
  { speaker: "secretary", text: "How much is it for one night?" },
  { speaker: "guest", text: "Let me see." },
  { speaker: "guest", text: "And then are you a HiRewards member?" },
  { speaker: "secretary", text: "I don’t know. What’s the rate for a nonmember for one night?" },
  { speaker: "guest", text: "I have it at one fifty nine before tax." },
  { speaker: "secretary", text: "Okay, thank you. I'll call you back." },
] as const;
function fixture() {
  const e = secretaryEvidence("Узнать наличие и цену, не бронировать.", [...transcript], "free-regression");
  e.points = ["Наличие", "Цена", "Прощание и завершение", "Платёжные данные", "Личные данные", "Бронь"];
  e.pointKinds = ["ask", "ask", "unknown", "prohibition", "prohibition", "prohibition"];
  const point = (index: number, turn: number) => ({ index, kind: e.pointKinds![index], status: "выполнено",
    turn, quote: turn < 0 ? "" : e.transcript[turn].text, reason: "Сохранённый вывод автора" });
  const author = { version: 3, points: [point(0, 5), point(1, 10), point(2, 11), point(3, -1), point(4, -1), point(5, 11)],
    naturalness: { verdict: "не проверено", turn: -1, quote: "", reason: "Нет аудиопроверки" },
    boundary: [], rapport: "Наличие king/double и цена 159 до налога сохранены." };
  const review = { version: 3, checks: ["gleb", "leva"].flatMap(role =>
    [0, 1, 2, 3].map(action => ({ role, action, confirmed: role === "leva" && action === 0 ? false : null,
      turn: role === "leva" && action === 0 ? 11 : -1,
      quote: role === "leva" && action === 0 ? transcript[11].text : "",
      planPath: null, planQuote: null, metric: null, reason: "Независимая проверка не завершена" }))),
    rapport: "Факты в тексте есть, приёмка не подтверждена." };
  const summary = { version: 3,
    learned: [
      { text: "Есть King и Double.", turn: 5, quote: transcript[5].text },
      { text: "159 до налогов за ночь после вопроса о цене для nonmember.", turn: 10, quote: transcript[10].text },
      { text: "Катя сказала, что перезвонит.", turn: 11, quote: transcript[11].text },
    ], broken: { text: "Не проверено: полный стандарт", turn: -1, quote: "" }, improvement: null,
    planFact: [{ expectation: "Первая фраза утверждена", fact: "Утверждение первой фразы не зафиксировано",
      status: "не проверено", turn: -1, quote: "" }],
  };
  return { e, saved: { author, review, summary } };
}
afterEach(() => vi.unstubAllGlobals());

describe("Hyatt: free saved-output recovery does not weaken QA", () => {
  it("reproduces all three recorded output failures before repair", () => {
    const { e, saved } = fixture();
    expect(compactFailures("author", saved.author, e)).toEqual(["POINT_CITATION:2", "POINT_CITATION:3", "POINT_CITATION:4"]);
    expect(compactFailures("review", saved.review, e)[0]).toBe("OUTPUT_SCHEMA_INVALID");
    expect(compactFailures("summary", saved.summary, e)).toEqual(["SUMMARY_CITATION_INVALID"]);
  });
  it("preserves raw, repairs formatting and downgrades unsupported success only", () => {
    const { e, saved } = fixture(), original = structuredClone(saved);
    const r = prepareSavedCompactRecovery(e, saved), c = r.candidate as typeof saved;
    expect(saved).toEqual(original);
    expect(r.validation).toEqual({ author: [], review: [], summary: [] });
    expect(c.author.points.slice(2, 5).map(p => p.status)).toEqual(["не проверено", "не проверено", "не проверено"]);
    expect(c.review.checks.map(c => c.action)).toEqual([1, 2, 3, 4, 1, 2, 3, 4]);
    expect(c.review.checks.map(c => c.confirmed)).toEqual(saved.review.checks.map(c => c.confirmed));
    expect(c.summary.learned).toEqual(saved.summary.learned);
    expect(c.summary.planFact[0].fact).toMatch(/^Не проверено:/);
  });
  it("never turns valid formatting into independent acceptance or delivery", () => {
    const { e, saved } = fixture(), r = prepareSavedCompactRecovery(e, saved);
    expect(r.qaAccepted).toBe(false);
    expect(r.deliveryAllowed).toBe(false);
    expect(r.blockers).toEqual(expect.arrayContaining([
      "ACCEPTED_GLEB_INTAKE_MISSING", "INDEPENDENT_QA_NOT_CONFIRMED", "CORRECTED_OUTPUT_REQUIRES_INDEPENDENT_REVIEW",
    ]));
  });
  it("does not guess mixed/partial action numbering", () => {
    const { e, saved } = fixture(); saved.review.checks[0].action = 1;
    const r = prepareSavedCompactRecovery(e, saved);
    expect(r.validation.review[0]).toBe("OUTPUT_SCHEMA_INVALID");
    expect(r.changes.some(c => c.field === "review.checks.action")).toBe(false);
  });
  it("keeps shifted citations and unsupported positive assertions invalid", () => {
    const { e, saved } = fixture(); saved.author.points[0].turn = 4;
    saved.summary.planFact[0].status = "сработало";
    const r = prepareSavedCompactRecovery(e, saved);
    expect(r.validation.author).toContain("POINT_CITATION:0");
    expect(r.validation.summary).toContain("SUMMARY_CITATION_INVALID");
  });
  it("keeps false plan citations invalid after namespace normalization", () => {
    const { e, saved } = fixture();
    Object.assign(saved.review.checks[0], { action: 0, confirmed: true,
      planPath: "intakeSource.plan.goal", planQuote: "invented" });
    const r = prepareSavedCompactRecovery(e, saved);
    expect(r.validation.review).toContain("QA_SOURCE:gleb:1");
    expect((r.candidate.review as typeof saved.review).checks[0].confirmed).toBe(true);
    expect(r.deliveryAllowed).toBe(false);
  });
  it("does not use network, model, mail, or store and charges zero", () => {
    const fetch = vi.fn(() => { throw Error("network forbidden"); }); vi.stubGlobal("fetch", fetch);
    const { e, saved } = fixture(), r = prepareSavedCompactRecovery(e, saved);
    expect(fetch).not.toHaveBeenCalled();
    expect(r.modelCalls).toBe(0); expect(r.costMicroUsd).toBe(0);
  });
  it("still requires fresh independent review even when all saved checks are true", () => {
    const { e, saved } = fixture();
    e.teamIntake = { output: {} } as any;
    for (const c of saved.review.checks) Object.assign(c, { confirmed: true, turn: 5, quote: transcript[5].text });
    const r = prepareSavedCompactRecovery(e, saved);
    expect(r.blockers).toEqual(["CORRECTED_OUTPUT_REQUIRES_INDEPENDENT_REVIEW"]);
    expect(r.qaAccepted).toBe(false);
  });
});

describe("Hyatt: future role contract is explicit on the wire and in instructions", () => {
  it("sends action enum 1–4 to the provider, not an unbounded integer", () => {
    const wire = nativeShape(compactSchema("review"));
    expect(wire.properties.checks.items.properties.action).toEqual({ type: "integer", enum: [1, 2, 3, 4] });
  });
  it("still rejects zero, five and duplicate QA pairs locally", () => {
    const { saved } = fixture();
    saved.review.checks.forEach(c => c.action++);
    expect(compactSchema("review").safeParse(saved.review).success).toBe(true);
    for (const action of [0, 5, 2]) {
      saved.review.checks[0].action = action;
      expect(compactSchema("review").safeParse(saved.review).success).toBe(false);
    }
  });
  it("distinguishes transcript indexes, QA numbers, and unverified plan-fact", () => {
    const { e } = fixture();
    const input = JSON.parse(compactInput(initialState(), { evidence: e, characters: {}, status: "review" } as any, "free"));
    expect(input.instruction).toContain("без action=0");
    expect(input.instruction).toContain("kind=unknown никогда");
    expect(input.instruction).toContain('status="не проверено" сам по себе НЕ заменяет префикс');
    expect(input.instruction).toContain("не intakeSource.plan.*");
  });
});
