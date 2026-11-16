import { describe, it, expect } from "vitest";
import { recordedLessons, lessonFromReview } from "./lessons";
import { knowledgePage } from "./page";
describe("Knowledge: saved review facts, no model/mail/action", () => {
  it("has all five sections and keeps unknown causes/commits honest", () => {
    expect(new Set(recordedLessons.map(l => l.section)).size).toBe(5);
    expect(recordedLessons.every(l => l.status === "proposed")).toBe(true);
    expect(recordedLessons.find(l => l.id === "dtmf-evidence-states")?.cause).toBeNull();
    expect(recordedLessons.find(l => l.id === "strict-intake-origin")?.commit).toBeNull();
  });
  it.each(["katya", "hint"] as const)("records a %s review before any fix without inventing root cause or QA acceptance", section => {
    const r = lessonFromReview(section, { call_sid: "test-call" },
      { team_review: { confirmed: false }, email_header: ["Постановка: пропуск (не подтверждено проверкой)"] });
    expect(r).toMatchObject({ case: "test-call", cause: null, corrected: null, commit: null, status: "proposed" });
    expect(r?.happened).toContain("не подтверждено");
  });
  it("does not manufacture a lesson for an analysis that did not run", () => {
    expect(lessonFromReview("hint", {}, { execution: "analysis_not_completed" })).toBeNull();
  });
  it("escapes stored/untrusted review text in the owner-only page", () => {
    const html = knowledgePage([{ ...recordedLessons[0], cause: null, happened: "<script>alert(1)</script>" }]);
    expect(html).not.toContain("<script>");
    expect(html).toContain("&lt;script&gt;");
    expect(html).toContain("не установлено");
  });
});
