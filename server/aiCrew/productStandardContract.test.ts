import { describe, expect, it } from "vitest";
import { configuredProduct, fixtureSources, fixtureAnswer, fixtureAt } from "./productCycle.fixtures";
import { productSnapshot, productQuestionInput, productLockedFields, productAnswerSchemaFor,
  productAnswerFailures } from "./productSnapshot";
import { nativeShape } from "../../shared/secretaryCompactReview";

describe("Maria source standard is data, not a generated paraphrase", () => {
  function snapshot() {
    const { m } = configuredProduct(), p = m.state.deploymentCycle!.product!;
    p.sources = fixtureSources(); return productSnapshot(p, fixtureAt);
  }
  it("pins exact standard, goal, hypothesis and snapshot hash in wire and local schema", () => {
    const s = snapshot(), locked = productLockedFields(s), wire = nativeShape(productAnswerSchemaFor(s));
    for (const [key, value] of Object.entries(locked))
      expect(wire.properties[key]).toEqual({ type: "string", enum: [value] });
    expect(productAnswerSchemaFor(s).safeParse(fixtureAnswer(s)).success).toBe(true);
  });
  it("exposes unambiguous input paths instead of mixing passport and accepted standard", () => {
    const s = snapshot(), input = JSON.parse(productQuestionInput(s));
    expect(input.lockedFields.currentSecretaryStandard).toBe(s.currentStandards.secretary!.text);
    expect(input.standardSource.ref).toBe(s.currentStandards.secretary!.ref);
    expect(input.instruction).toContain("дословно скопируй из lockedFields");
  });
  it("absent accepted source stays no-data, never a hypothesis or historical passport claim", () => {
    const s = snapshot(); delete s.currentStandards.secretary;
    const input = JSON.parse(productQuestionInput(s)), answer = fixtureAnswer(s);
    expect(input.standardSource.missing).toBe(true);
    expect(input.lockedFields.currentSecretaryStandard).toBe("нет данных");
    answer.currentSecretaryStandard = s.cards.at(-1)!.hypothesis;
    expect(productAnswerSchemaFor(s).safeParse(answer).success).toBe(false);
    expect(productAnswerFailures(answer, s)).toContain("STANDARD_INVENTED");
  });
  it("reproduces the production substitution of historical passport text when accepted standard is absent", () => {
    const s = snapshot(); delete s.currentStandards.secretary;
    const answer = fixtureAnswer(s);
    answer.currentSecretaryStandard = "Действующий стандарт: approved-first-phrase-v2 / purpose-first. Первую фразу задаёт или подтверждает владелец.";
    expect(productAnswerFailures(answer, s)).toContain("STANDARD_INVENTED");
    const wire = nativeShape(productAnswerSchemaFor(s));
    expect(wire.properties.currentSecretaryStandard.enum).toEqual(["нет данных"]);
    expect(JSON.parse(productQuestionInput(s)).standardSource.rule).toContain("passport");
  });
  it("still rejects fabricated standards, source ids, stale hash and unproved progress", () => {
    const s = snapshot(), answer = fixtureAnswer(s);
    Object.assign(answer, { currentSecretaryStandard: "Все звонки успешны",
      snapshotHash: "fake", sourceIds: ["invented"], progress: "есть прогресс" });
    expect(productAnswerFailures(answer, s)).toEqual(expect.arrayContaining([
      "STANDARD_INVENTED", "STALE_PRODUCT_SNAPSHOT", "SOURCE_INVENTED_OR_MISSING", "PROGRESS_WITHOUT_PROOF",
    ]));
  });
  it("never replaces a failed response or changes historical invalid requests to success", () => {
    const s = snapshot(), answer = fixtureAnswer(s);
    const original = structuredClone(answer);
    answer.currentSecretaryStandard = s.cards.at(-1)!.hypothesis;
    const bad = structuredClone(answer);
    expect(productAnswerFailures(answer, s)).toContain("STANDARD_INVENTED");
    expect(answer).toEqual(bad);
    expect(original.currentSecretaryStandard).not.toBe(answer.currentSecretaryStandard);
  });
  it("retains the question-answer check and explicitly supplies its exact course/tomorrow requirements", () => {
    const s = snapshot(), answer = fixtureAnswer(s);
    answer.ownerAnswer = "Курс изложен своими словами, но точная цитата курса и план на следующий день здесь отсутствуют. Это не полноценный ответ владельцу.";
    expect(productAnswerFailures(answer, s)).toContain("QUESTION_NOT_ANSWERED");
    expect(JSON.parse(productQuestionInput(s)).instruction).toContain('отдельную фразу "Завтра: ..."');
  });
});
