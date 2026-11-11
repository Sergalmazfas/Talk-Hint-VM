import { describe, expect, it, vi } from "vitest";
import { finishSecretaryRun, openingValidationFailures, type SecretaryReview } from "./secretaryReview";

function review(): SecretaryReview {
  return {
    ownerId: "test-owner", callRef: "test-call", evidenceHash: "test-hash", characters: {}, status: "author",
    evidence: { version: 1, points: [], codeVersion: "test", limitations: [], openingReviewRequired: true,
      transcript: [{ speaker: "guest", text: "Thanks for calling. How can I help you?" }],
      openingTiming: { firstSpeaker: "guest", recordingTurns: [0], spokeOverRecording: false,
        openingClassification: { answeredBy: "ai_operator" } } as any },
  };
}
function answer() {
  return { opening: { firstSpeaker: "guest", reason: "Direct offer of help.", answeredBy: "ai_operator",
    katyaDecision: "listened", quote: "How can I help you?", turn: 0, spokeOverRecording: false } };
}
describe("Secretary opening validation diagnostics", () => {
  it("accepts an evidenced AI operator despite the recording word-clock marker", () => {
    expect(openingValidationFailures(answer(), review())).toEqual([]);
  });
  it("does not weaken speaker, quote or overlap guards for an AI operator", () => {
    const a = answer();
    a.opening.firstSpeaker = "secretary"; a.opening.reason = "";
    a.opening.quote = "invented"; a.opening.katyaDecision = "invalid"; a.opening.spokeOverRecording = true;
    expect(openingValidationFailures(a, review())).toEqual([
      "OPENING_FIRST_SPEAKER_MISMATCH", "OPENING_REASON_MISSING", "OPENING_DECISION_INVALID",
      "OPENING_CITATION_INVALID", "OPENING_OVERLAP_MISMATCH",
    ]);
  });
  it("keeps explicit IVR/recording categories and rejects an unsupported human label", () => {
    const p = review(); p.evidence.openingTiming!.openingClassification = undefined;
    for (const answeredBy of ["recording_ivr", "recording", "ivr", "ai_operator"]) {
      expect(openingValidationFailures({ opening: { ...answer().opening, answeredBy } }, p)).toEqual([]);
    }
    expect(openingValidationFailures({ opening: { ...answer().opening, answeredBy: "human" } }, p))
      .toContain("OPENING_RECORDING_CATEGORY_INVALID");
  });
  it("keeps the explicit AI classification guard and skips unrequired/summary openings", () => {
    expect(openingValidationFailures({ opening: { ...answer().opening, answeredBy: "recording" } }, review()))
      .toContain("OPENING_AI_OPERATOR_MISMATCH");
    const p = review(); p.status = "summary";
    expect(openingValidationFailures(null, p)).toEqual([]);
    p.status = "author"; p.evidence.openingReviewRequired = false;
    expect(openingValidationFailures(null, p)).toEqual([]);
  });
  it("records every failed opening and independent author guard, even with invalid schema", () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    try {
      const p = review(); p.outputVersion = 2;
      const task: any = { id: "test", secretaryReview: p, steps: [] };
      const state: any = { runs: [], journal: [], documents: [], tasks: [task], agents: [] };
      task.steps = [{ id: "test-step", holder: "secretary-lab-engineer" }];
      finishSecretaryRun(state, task, "saved-document", "null", "2026-11-11T00:00:00Z");
      expect(warn).toHaveBeenCalledTimes(1);
      const codes = warn.mock.calls[0][1].reasons;
      expect(codes).toEqual(p.validationFailures!.author);
      expect(codes).toEqual(expect.arrayContaining([
        "OUTPUT_SCHEMA_INVALID", "DIALOGUE_INVALID", "POINT_CITATIONS_INVALID", "POINT_STATUS_INVALID",
        "OPENING_MISSING", "OPENING_FIRST_SPEAKER_MISMATCH", "OPENING_REASON_MISSING",
        "OPENING_RECORDING_CATEGORY_INVALID", "OPENING_DECISION_INVALID", "OPENING_AI_OPERATOR_MISMATCH",
        "OPENING_OVERLAP_MISMATCH",
      ]));
      expect(JSON.stringify(warn.mock.calls)).not.toContain("How can I help you?");
    } finally { warn.mockRestore(); }
  });
});
