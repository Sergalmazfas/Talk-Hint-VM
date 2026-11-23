import { afterEach, describe, expect, it, vi } from "vitest";
import { productSnapshot, productAnswerFailures } from "./productSnapshot";
import { configuredProduct, fixtureAnswer, fixtureAt, fixtureSources } from "./productCycle.fixtures";
import { compactInput, compactFailures, compactSchema } from "./secretaryCompact";
import { compactMailLines } from "../../shared/secretaryCompactReview";
import { normalizeCompactLetter, numberedTranscript, conditionalAnswerContexts, repeatsCurrentStandard } from "./secretaryEvidenceRules";
import { secretaryEvidence } from "./secretaryReview";
import { initialState } from "./domain";
import { deploymentStandard } from "./deployPacket";

afterEach(() => vi.unstubAllGlobals());
const evidence = () => secretaryEvidence("Ask about the case", [
  { speaker: "guest", text: "McDonald's." },
  { speaker: "secretary", text: "Is the case there?" },
  { speaker: "guest", text: "Yes, we have the case." },
  { speaker: "secretary", text: "Thanks." },
], "free-fixture");
const letter = () => ({ version: 3,
  learned: Array.from({ length: 3 }, () => ({ text: "Кейс есть.", turn: 2, quote: "Yes, we have the case." })),
  broken: { text: "Не проверено: дата визита.", turn: -1, quote: "" },
  improvement: null as null | { id: string; text: string; turn: number; quote: string },
  planFact: [{ expectation: "Узнать про кейс", fact: "Кейс есть.", status: "не проверено",
    turn: 2, quote: "Yes, we have the case." }],
});

describe("v16(a): Maria content checks ignore case, not provenance", () => {
  const sample = () => {
    const { m } = configuredProduct();
    const p = m.state.deploymentCycle!.product!;
    p.sources = fixtureSources();
    const snapshot = productSnapshot(p, fixtureAt);
    return { snapshot, answer: fixtureAnswer(snapshot) };
  };
  it("accepts lowercase owner goal and uppercase standard/hypothesis/no-data", () => {
    const { snapshot, answer } = sample();
    answer.course = answer.course.toLowerCase();
    answer.currentSecretaryStandard = answer.currentSecretaryStandard.toUpperCase();
    answer.hypothesis = answer.hypothesis.toUpperCase();
    answer.ownerAnswer = answer.ownerAnswer.replace(snapshot.goal!.text, snapshot.goal!.text.toLowerCase());
    answer.competitors = "НЕТ ДАННЫХ"; answer.costs = "Нет Данных";
    expect(productAnswerFailures(answer, snapshot)).toEqual([]);
  });
  it("still rejects changed meaning, hash and sources", () => {
    const { snapshot, answer } = sample();
    answer.course = "Другой продукт"; answer.snapshotHash = "wrong";
    answer.sourceIds.push("invented");
    expect(productAnswerFailures(answer, snapshot)).toEqual(expect.arrayContaining([
      "OWNER_COURSE_CHANGED", "STALE_PRODUCT_SNAPSHOT", "SOURCE_INVENTED_OR_MISSING",
    ]));
  });
});

describe("v16(b): ID normalization without rewriting raw", () => {
  it("accepts lowercase ID without schema/quality failure, renders uppercase", () => {
    const raw = letter();
    raw.improvement = { id: "visit-date", text: "Проверить дату", turn: 2, quote: "Yes, we have the case." };
    expect(compactFailures("summary", raw, evidence())).toEqual([]);
    const normalized = normalizeCompactLetter(raw);
    expect(normalized.improvement.id).toBe("VISIT-DATE");
    expect(compactSchema("summary").parse(raw).improvement.id).toBe("VISIT-DATE");
    expect(compactMailLines({ letter: raw, confirmed: true })[4]).toContain("VISIT-DATE");
    expect(raw.improvement.id).toBe("visit-date");
  });
  it("keeps invalid punctuation invalid, does not repair meaning", () => {
    const raw = letter();
    raw.improvement = { id: "oops/<script>", text: "Правка", turn: 2, quote: "Yes, we have the case." };
    expect(compactSchema("summary").safeParse(raw).success).toBe(false);
  });
});

describe("v16(c): Leva citations use explicit full-transcript turn numbers", () => {
  it("sends mixed-speaker numbering and never renumbers the source", () => {
    const e = evidence(), original = structuredClone(e.transcript);
    const input = JSON.parse(compactInput(initialState(), { status: "author", evidence: e, characters: {} } as any, "free"));
    expect(input.evidence.transcript).toEqual(original.map((row, turn) => ({ ...row, turn })));
    expect(input.instruction).toContain("НЕ номер реплики только Кати");
    expect(numberedTranscript(e)[3].turn).toBe(3);
    expect(e.transcript).toEqual(original);
  });
  it("catches a one-turn shift and a secretary-only turn index", () => {
    const e = evidence(); e.points = ["Ask whether the case is there"]; e.pointKinds = ["ask"];
    const author = { version: 3, points: [{ index: 0, kind: "ask", status: "выполнено",
      turn: 2, quote: e.transcript[2].text, reason: "Прямой ответ" }],
      naturalness: { verdict: "не проверено", turn: -1, quote: "", reason: "Нет звука" }, boundary: [], rapport: "Проверено" };
    expect(compactFailures("author", author, e)).toEqual([]);
    for (const shifted of [1, 3]) {
      author.points[0].turn = shifted;
      expect(compactFailures("author", author, e)).toContain("POINT_CITATION:0");
    }
  });
});

describe("v16(d): Seva must propose something genuinely new or nothing", () => {
  const assigned = () => {
    const e = evidence();
    e.deploymentAssignment = { id: "fixture", hash: "a".repeat(64), createdAt: fixtureAt,
      change: structuredClone(deploymentStandard) };
    e.currentReviewCard = { key: "682@2", criteria: [{ id: "visit-date", text: "День при времени визита" }] };
    return e;
  };
  it("rejects a repeated criterion ID and the observed day-of-visit paraphrase", () => {
    const e = assigned(), raw = letter();
    for (const p of [
      { id: "visit-date", text: "Спрашивать день визита перед звонком." },
      { id: "NEW-NAME", text: "Уточнять день визита." },
      { id: "WORD-LIMIT", text: "Каждая реплика до 8 учитываемых слов, одна мысль; день и рамка в плане; краткий доказательный разбор." },
    ]) {
      raw.improvement = { ...p, turn: 2, quote: e.transcript[2].text };
      expect(compactFailures("summary", raw, e)).toContain("IMPROVEMENT_REPEATS_CURRENT_STANDARD");
    }
  });
  it("does not confuse a new timezone check with the existing date requirement", () => {
    const e = assigned();
    expect(repeatsCurrentStandard({ id: "TIMEZONE-SOURCE", text: "Проверять часовой пояс места по источнику." }, e)).toBe(false);
    expect(compactFailures("summary", letter(), e)).toEqual([]);
    expect(compactMailLines({ letter: letter(), confirmed: true })[4]).toBe("Одно улучшение: нового нет");
  });
  it("passes actual criteria to Seva and explicitly permits null", () => {
    const input = JSON.parse(compactInput(initialState(), { status: "summary", evidence: assigned(), characters: {} } as any, "free"));
    expect(input.evidence.currentReviewCard.criteria[0].id).toBe("visit-date");
    expect(input.instruction).toContain("improvement=null");
  });
});

describe("v16(e): conditional Yes is not proof the case was found", () => {
  const conditionalEvidence = () => secretaryEvidence("Case", [
    { speaker: "secretary", text: "If someone left the case, can you hold it?" },
    { speaker: "guest", text: "Yes." },
  ], "free-fixture");
  const conditionalLetter = () => {
    const raw = letter();
    raw.learned = Array.from({ length: 3 }, () => ({ text: "Кейс на месте.", turn: 1, quote: "Yes." }));
    raw.planFact[0] = { expectation: "Найти кейс", fact: "Кейс найден.", status: "не проверено", turn: 1, quote: "Yes." };
    return raw;
  };
  it("rejects unconditional facts and plan-fact based on conditional Yes", () => {
    expect(compactFailures("summary", conditionalLetter(), conditionalEvidence())).toContain("CONDITIONAL_ANSWER_LOST");
  });
  it("retains the exact source condition and accepts explicitly conditional reporting", () => {
    const e = conditionalEvidence(), raw = conditionalLetter();
    for (const row of raw.learned) row.text = "Если кейс оставили, его могут сохранить.";
    raw.planFact[0].fact = "Если кейс оставили, его сохранят; наличие не подтверждено.";
    expect(compactFailures("summary", raw, e)).toEqual([]);
    expect(conditionalAnswerContexts(e)).toEqual([expect.objectContaining({
      turn: 1, questionTurn: 0, questionQuote: e.transcript[0].text, quote: "Yes.",
    })]);
  });
  it("does not borrow an old condition across a new direct question", () => {
    const e = conditionalEvidence();
    e.transcript.push({ speaker: "secretary", text: "Did you find the case?" }, { speaker: "guest", text: "Yes." });
    expect(conditionalAnswerContexts(e).map(c => c.turn)).toEqual([1]);
  });
  it("all corrections execute without any paid transport", () => {
    const fetch = vi.fn(() => { throw Error("NETWORK_NOT_ALLOWED"); }); vi.stubGlobal("fetch", fetch);
    compactFailures("summary", conditionalLetter(), conditionalEvidence());
    compactSchema("summary").parse(letter());
    expect(fetch).not.toHaveBeenCalled();
  });
});
