import { describe, expect, it } from "vitest";
import { intakeSource, professionCardFromProfile } from "../../shared/taskIntake";
import { standardsFor, teamMailHeader, teamIntakeInput, teamReviewRules } from "../../shared/teamReview";
import { decodeSecretaryOutput, secretaryOutputSchema, secretaryOutputContract, validSecretaryOutput } from "./secretaryOutput";
import { actionReportText } from "../team/actionReports";
import { confirmedIntakeOrigin, signSecretaryConfirmation } from "../secretary/confirmation";

describe("Owner's second replay correction", () => {
  it("uses a saved goal as a plan, with unknown provenance remaining null", () => {
    expect(intakeSource({ goal: "Узнать цену", origin: "unknown" })).toMatchObject({
      plan_found: true, plan: { goal: "Узнать цену" }, entry: null, basis: "saved_goal",
    });
    expect(intakeSource({ goal: "   " }).plan_found).toBe(false);
    expect(intakeSource({ plan: { goal: "план" }, goal: "другая цель" }).basis).toBe("saved_plan");
  });
  it("never infers a profession from tires or unstructured profile text", () => {
    const source = intakeSource({ goal: "купить шины", profile: "я водитель" });
    expect(standardsFor("secretary", source).profession).toBeNull();
    expect(standardsFor("hint", source).general.by_type.purchase).toContain("бюджет");
    const driver = intakeSource({ profile: JSON.stringify({ professionCard: { profession: "driver" } }) });
    expect((standardsFor("hint", driver).profession as any).by_type.tires).toContain("ось");
    expect(professionCardFromProfile({ professionCard: { profession: "massage_therapist" } })?.profession).toBe("massage_therapist");
    expect(teamIntakeInput("hint", source)).toContain("saved_goal");
  });
  it("has a tiny API grammar but retains the full output contract and rejects malformed payloads", () => {
    for (const role of ["author", "review", "summary"]) {
      expect(secretaryOutputSchema(role, true).properties).not.toHaveProperty("payload_json");
      expect(secretaryOutputSchema(role, true).properties).not.toHaveProperty("teamReview");
      expect(secretaryOutputContract(role, true).properties).toHaveProperty("teamReview");
    }
    const inner = { points: [], teamReview: {} };
    expect(JSON.parse(decodeSecretaryOutput(JSON.stringify({ payload_json: JSON.stringify(inner) })))).toEqual(inner);
    expect(validSecretaryOutput("author", JSON.parse(decodeSecretaryOutput('{"payload_json":"broken"}')))).toBe(false);
  });
  it("preserves substance, labels unconfirmed findings and never renders undefined", () => {
    const lines = teamMailHeader({ team_review: { confirmed: false,
      intake: { status: "не по стандарту", missing: ["нет ожидаемого результата"], entry: null, plan_found: true,
        unanswered: [], opening_ready: null, note: "Нет результата",
        duties_done: [1, 2, 3, 4].map(duty => ({ duty, done: true, evidence: "план", note: null })) },
      author: { execution: "Не получили цену", broken_at: "IVR", issues: ["не нажали 1"] } } });
    expect(lines[0]).toContain("нет ожидаемого результата");
    expect(lines[1]).toContain("Не получили цену");
    expect(lines.every(l => l.includes("(не подтверждено проверкой)"))).toBe(true);
    expect(lines[3]).toContain("не нажали 1");
    expect(actionReportText({ role: "SECRETARY", outcome: "unknown", assigned: "", succeeded: [], failed: [], needsOwner: [] } as any)).not.toContain("undefined");
  });
  it("assigns checks to QA, not to the author", () => {
    expect(teamReviewRules).toContain("НЕ проверяют приёмщика");
  });
  it("binds new native intake labels to the signed confirmation, not a user claim", () => {
    const previous = process.env.SESSION_SECRET; process.env.SESSION_SECRET = "test-not-real-secret";
    try {
      const token = signSecretaryConfirmation("owner", "reviewed");
      expect(confirmedIntakeOrigin(token, "owner", "reviewed")).toBe("preparation");
      expect(confirmedIntakeOrigin(token, "other", "reviewed")).toBeNull();
      expect(confirmedIntakeOrigin(token, "owner", "changed")).toBeNull();
    } finally { if (previous === undefined) delete process.env.SESSION_SECRET; else process.env.SESSION_SECRET = previous; }
  });
});
