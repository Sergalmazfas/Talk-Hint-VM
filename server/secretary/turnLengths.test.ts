import { describe, expect, it } from "vitest";
import { secretaryTurnLengths, secretaryLengthLine } from "../../shared/secretaryTurnLengths";
describe("Katya saved-text length metrics", () => {
  it("counts only real non-empty secretary turns, preserving the full-word comparison", () => {
    const m = secretaryTurnLengths([{ speaker: "guest", text: "Not Katya" },
      { speaker: "secretary", text: "Thank you." }, { speaker: "secretary", text: "Please confirm 123." },
      { speaker: "secretary", text: "" }]);
    expect(m).toMatchObject({ turns: 2, average: 2, maximum: 2, rawAverage: 2.5, rawMaximum: 3 });
    expect(secretaryLengthLine(m)).toContain("средняя 2, макс. 2");
    expect(m.basis).toBe("saved_text_only");
  });
  it("excludes number/code values without truncating actual speech", () => {
    const text = "Please repeat AB123CD and $250 slowly.";
    const m = secretaryTurnLengths([{ speaker: "secretary", text }]);
    expect(m.maximum).toBe(4);
    expect(text).toContain("AB123CD");
    expect(m.rawMaximum).toBeGreaterThan(m.maximum!);
  });
  it("reports unknown, not zero, for no text or a guest-only transcript", () => {
    expect(secretaryTurnLengths(null).average).toBeNull();
    expect(secretaryTurnLengths([{ speaker: "guest", text: "Hi" }]).maximum).toBeNull();
    expect(secretaryLengthLine(undefined)).toContain("не измерено");
  });
});
