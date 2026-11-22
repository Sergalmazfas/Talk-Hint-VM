import { describe, expect, it } from "vitest";
import { purposeFirstAudit } from "./purposeFirstAudit";

const instruction = "Owner-approved call plan.\n" + JSON.stringify({
  goal: "Find a lost case", ownerFacts: [], sayAsk: ["Hi, I'm calling about a lost case."],
  expectedQuestions: [], unknowns: [], disclosurePolicy: { allowed: [], forbidden: [] },
  language: "en", executor: "secretary", targetPhone: "+19185550123",
  secretaryOpening: { firstPhrase: "Hi, I'm calling about a lost case.",
    recipient: "Store", address: null, phoneSource: null },
});
describe("Purpose-first report evidence", () => {
  it("distinguishes text from sound, unknown from zero, and never invents hangup cause", () => {
    const a = purposeFirstAudit(instruction, [{ speaker: "secretary", text: "Hi, I'm calling about a lost case." }]);
    expect(a.exactTextMatch).toBe(true); expect(a.audiblePlaybackVerified).toBeNull();
    expect(a.ending).toEqual({ providerReason: null, initiator: null, durationMs: null, causeOfHangup: null });
    expect(a.improvement).toBeNull();
  });
  it("records a provider hangup and one evidenced suggestion, not automatic acceptance", () => {
    const a = purposeFirstAudit(instruction, [
      { speaker: "guest", text: "How can I help?" },
      { speaker: "secretary", text: "Got it. Hi, I'm calling about a lost case." },
    ], { reason: "user_hangup", durationMs: 5677 });
    expect(a.extraBeforePurpose).toBe(true); expect(a.exactTextMatch).toBe(false);
    expect(a.ending.initiator).toBe("other_party"); expect(a.ending.causeOfHangup).toBeNull();
    expect(a.improvement?.ownerDecision).toBe("pending");
    expect(a.improvement?.evidence.actual).toContain("Got it.");
  });
  it("does not mark an absent first turn or a historical plan as a success", () => {
    expect(purposeFirstAudit(instruction, []).exactTextMatch).toBeNull();
    expect(purposeFirstAudit("legacy task", []).expectedFirstPhrase).toBeNull();
  });
});
