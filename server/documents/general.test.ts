import { describe, expect, it } from "vitest";
import { generalDefinition, documentSummary } from "./general";
import { validateExtraction } from "./recognition";

describe("universal document fallback, archive text and uncertainty", () => {
  it.each(["identity", "cargo", "general"] as const)("accepts %s without a profession or hardcoded document type", category => {
    const definition = generalDefinition({ typeId: null, confidence: .5, reason: "", typeName: "Новый тип", category });
    expect(definition.category).toBe(category);
    expect(definition.professionTemplateId).toBe("");
    expect(definition.fields.every(f => !f.callDisclosure)).toBe(true);
    expect(definition.fields.map(f => f.id)).toEqual(expect.arrayContaining(["parties", "amounts", "penalties", "obligations", "other"]));
  });
  it("never prints an unconfirmed key number as a confirmed archive heading", () => {
    const definition = generalDefinition({ typeId: null, confidence: .95, reason: "", category: "cargo", typeName: "BOL" });
    const result = validateExtraction(definition, { fields: { number: {
      value: "MAYBE-42", confidence: .8, page: 1, evidence: "MAYBE-42", warning: "Неясен номер",
    } } }, 1);
    const summary = documentSummary(definition, result, true);
    expect(summary.split("\n")[0]).toBe("Сохранил: BOL");
    expect(summary).toContain("Проверь: Ключевой номер: MAYBE-42");
    expect(documentSummary(definition, result, false)).toContain("ещё не сохранена");
  });
});
