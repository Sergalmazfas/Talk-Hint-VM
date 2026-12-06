import { describe, expect, it, vi } from "vitest";
import { LabStore } from "./store";
import { renderProcessLetter } from "./processReport";
import { dueHintDay, renderHintDaily } from "./dailyReport";
import { detectHintIncident } from "./watchdog";

describe("personal owner call mail is never replaced by a digest", () => {
  it.each(["daily", "immediate", "per_call"])("atomically creates outbox even for %s", async action_delivery => {
    const query = vi.fn().mockResolvedValue({ rows: [] });
    const report = { mode: "hint", action_delivery, qa_status: "QA: расхождения не устранены",
      qa_issues: ["Вопрос владельца ошибочно принят за вопрос собеседника"] };
    await new LabStore({ query } as any).finish("fixture", { synthetic: true }, report);
    const [sql, values] = query.mock.calls[0];
    expect(query).toHaveBeenCalledTimes(1);
    expect(sql).toContain("WITH saved AS (UPDATE call_lab_jobs");
    expect(sql).toContain("INSERT INTO call_lab_outbox");
    expect(sql).toContain("ON CONFLICT(key) DO NOTHING");
    expect(sql).toContain("AND status='running'");
    expect(sql).not.toContain("WHERE NOT");
    expect(values).toHaveLength(4);
    expect(JSON.parse(values[2])).toEqual(report);
  });

  it("keeps QA disagreement in the short letter without changing the saved verdict", () => {
    const report = { mode: "hint", qa_status: "QA: расхождения не устранены",
      qa_issues: ["Вопрос Owner принят за Guest.\nЗнаменатель неверен.", "Фрагмент не подтверждён."] };
    const letter = renderProcessLetter(report);
    expect(letter.body).toContain(
      "QA: расхождения не устранены. Вопрос Owner принят за Guest. Знаменатель неверен.; Фрагмент не подтверждён.");
    expect(letter.body.split("\n").length).toBeLessThanOrEqual(10);
    expect(report.qa_status).toBe("QA: расхождения не устранены");
  });

  it.each([
    { mode: "hint", qa_status: "НЕ ПРОВЕРЕНО QA" },
    { mode: "hint", execution: "analysis_not_completed", qa_status: "НЕ ПРОВЕРЕНО QA" },
  ])("honestly reports absent QA diagnostics", report => {
    const body = renderProcessLetter(report).body;
    expect(body).toContain("НЕ ПРОВЕРЕНО QA");
    expect(body).not.toContain("QA: принято");
  });

  it.each([
    { mode: "hint", qa_status: "QA: принято" },
    { mode: "translator", execution: "mode_analysis_not_connected" },
    { mode: "secretary", execution: "mode_analysis_not_connected" },
  ])("does not invent a QA return for accepted or unrelated mode reports", report => {
    expect(renderProcessLetter({ ...report, letter: { subject: "Уведомление" } }).body).not.toContain("QA не подтвердила:");
  });

  it("keeps ordinary failure action reports in the additional morning digest", () => {
    const now = new Date("2026-11-10T16:00:00Z");
    const action_reports = [{ role: "P.LAB", assigned: "Проверить личный звонок",
      outcome: "partial", succeeded: [], failed: ["QA вернула разбор"], needsOwner: [] }];
    const letter = renderHintDaily(dueHintDay(now)!, [{
      report: { action_delivery: "per_call", action_summary_delivery: "daily", action_reports },
    }], { state: "not_checked", checkedAt: null, attemptedAt: null, activeIncidents: 0, notificationProblems: 0 },
    now, true);
    expect(letter.body).toContain("QA вернула разбор");
    expect(letter.body).toContain("РАПОРТЫ БЕЗ СРОЧНОГО РЕШЕНИЯ");
  });

  it("does not send a duplicate QA warning but still enforces the 10-minute missing-mail deadline", () => {
    const now = Date.parse("2026-11-10T18:30:00Z");
    const row: any = { lab_mode: "hint", ended_at: new Date(now - 599999).toISOString(),
      job_key: "fixture", job_status: "report_ready", qa_status: "QA: расхождения не устранены",
      job_updated: new Date(now - 1000).toISOString(), action_delivery: "per_call",
      action_summary_delivery: "daily", mail_status: "prepared" };
    expect(detectHintIncident(row, now)).toBeNull();
    row.ended_at = new Date(now - 600000).toISOString();
    expect(detectHintIncident(row, now)?.code).toBe("HINT_MAIL_10_MIN");
    row.mail_status = "sent_confirmed";
    expect(detectHintIncident(row, now)).toBeNull();
  });
});
