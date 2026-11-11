import { describe, expect, it, vi } from "vitest";
import { createHash } from "node:crypto";
import type { Pool } from "pg";
import { detectHintIncident, hintWatchdogTick, renderWatchdogNotice, watchdogPolicy } from "./watchdog";

const now = Date.parse("2026-10-27T10:00:00Z");
const ago = (ms: number) => new Date(now - ms).toISOString();
const healthy = {
  call_sid: "private-fixture", ended_at: ago(300_000), closed_at: ago(300_000),
  job_key: "job-fixture", job_status: "report_ready", job_created: ago(290_000), job_updated: ago(250_000),
  execution: "crewai", qa_status: "QA: принято", mail_status: "sent_confirmed", mail_updated: ago(240_000),
};
describe("Hint on-call checks (no AI, no external mail)", () => {
  it.each(["none", "sent_confirmed", "unknown", "needs_review"])(
    "the 10-minute duty uses persisted delivery state and never blindly sends twice: %s", async delivery => {
      const at = new Date().toISOString();
      const callRef = createHash("sha256").update(healthy.call_sid).digest("hex");
      const state: Record<string, any> = delivery === "none" ? {} : {
        prior: { callRef, delivery, code: "QUEUE_DELAY", detectedAt: at, lastSeenAt: at },
      };
      const control = { enabled: true, activated_at: at, watchdog: state };
      const row = { ...healthy, ended_at: new Date(Date.now() - 600001).toISOString(),
        lab_mode: "hint", action_delivery: "daily", qa_status: "QA: расхождения не устранены", mail_status: null };
      const query = vi.fn(async (sql: string) => {
        if (sql.includes("pg_try_advisory_lock")) return { rows: [{ ok: true }] };
        if (sql.includes("SELECT * FROM call_lab_controls")) return { rows: [control] };
        if (sql.includes("FROM (")) return { rows: [row] };
        if (sql.includes("UPDATE call_lab_controls")) return { rows: [{ key: "k" }] };
        if (sql.includes("SELECT enabled")) return { rows: [{ enabled: true }] };
        return { rows: [] };
      });
      const client = { query, release: vi.fn() };
      const pool = { connect: async () => client } as unknown as Pool;
      const mail = { sendNotice: vi.fn(async (_control: unknown, _messageId: string, _subject: string,
        _body: string, _guard?: () => Promise<boolean>) => "mail-id"), sent: vi.fn(async () => "mail-id") };
      await hintWatchdogTick(pool, () => ({ allowed: true, owner: "fixture", environment: "development" }), mail);
      await hintWatchdogTick(pool, () => ({ allowed: true, owner: "fixture", environment: "development" }), mail);
      expect(mail.sendNotice).toHaveBeenCalledTimes(delivery === "none" ? 1 : 0);
      if (delivery === "none") {
        expect(mail.sendNotice.mock.calls[0][2]).toContain("HINT_MAIL_10_MIN");
        expect(Object.values(state).some(e => e.delivery === "sent_confirmed")).toBe(true);
      }
      expect(query.mock.calls.some(([sql]) => /INSERT|DELETE|call_lab_jobs SET/.test(sql))).toBe(false);
    });
  it.each([
    { job_key: null, job_status: null },
    { job_status: "running" },
    { job_status: "failed" },
    { job_status: "report_ready", qa_status: "QA: расхождения не устранены", action_delivery: "daily" },
  ])("alerts after 10 minutes without Hint mail, including a daily-routed QA return: %s", patch => {
    const row = { ...healthy, ...patch, lab_mode: "hint", mail_status: null,
      ended_at: ago(watchdogPolicy.hintMailDeadlineMs) };
    expect(detectHintIncident(row, now)?.code).toBe("HINT_MAIL_10_MIN");
    const text = renderWatchdogNotice(detectHintIncident(row, now)!, "opaque", ago(0), "development");
    expect(text.body).not.toContain("QA: принято");
  });
  it("keeps invalid/future end times safe and applies the approved Secretary mail deadline", () => {
    expect(detectHintIncident({ ...healthy, lab_mode: "hint", ended_at: ago(599999),
      mail_status: null, action_delivery: "daily" }, now)).toBeNull();
    expect(detectHintIncident({ ...healthy, lab_mode: "hint", ended_at: ago(600000) }, now)).toBeNull();
    expect(detectHintIncident({ ...healthy, lab_mode: "hint", ended_at: "invalid",
      mail_status: null, action_delivery: "daily" }, now)).toBeNull();
    expect(detectHintIncident({ ...healthy, lab_mode: "secretary", ended_at: ago(600000),
      mail_status: null, action_delivery: "daily" }, now)?.code).toBe("SECRETARY_MAIL_10_MIN");
  });
  it("does not invent a missing event before its technical grace period", () => {
    expect(detectHintIncident({ ...healthy, ended_at: null, closed_at: ago(500) }, now)).toBeNull();
    expect(detectHintIncident({ ...healthy, job_key: null, ended_at: ago(500) }, now)).toBeNull();
    expect(detectHintIncident({ ...healthy, ended_at: null, closed_at: null }, now)).toBeNull();
    expect(detectHintIncident({ ...healthy, job_key: null, ended_at: "invalid" }, now)).toBeNull();
  });
  it.each([
    [{ ended_at: null }, "CALL_END_MISSING"],
    [{ job_key: null }, "JOB_MISSING"],
    [{ job_status: "failed" }, "ANALYSIS_FAILED"],
    [{ job_status: "pending", mail_status: null }, "QUEUE_DELAY"],
    [{ job_status: "running", job_updated: ago(watchdogPolicy.analysisMs + 1) }, "ANALYSIS_DELAY"],
    [{ execution: "analysis_not_completed" }, "ANALYSIS_UNAVAILABLE"],
    [{ qa_status: "НЕ ПРОВЕРЕНО QA" }, "QA_UNACCEPTED"],
    [{ qa_status: "QA: возврат" }, "QA_UNACCEPTED"],
    [{ mail_status: null }, "OUTBOX_MISSING"],
    [{ mail_status: "unknown" }, "MAIL_UNCONFIRMED"],
    [{ mail_status: "needs_review" }, "MAIL_UNCONFIRMED"],
    [{ mail_status: "prepared" }, "MAIL_DELAY"],
    [{ mail_status: "sending" }, "MAIL_DELAY"],
  ])("detects a saved failure or delayed transition: %s", (patch, code) => {
    expect(detectHintIncident({ ...healthy, ...patch }, now)?.code).toBe(code);
  });
  it("does not call a fresh running job or acknowledged mail a failure", () => {
    expect(detectHintIncident(healthy, now)).toBeNull();
    expect(detectHintIncident({ ...healthy, job_status: "running", job_updated: ago(1000) }, now)).toBeNull();
    expect(detectHintIncident({ ...healthy, mail_status: "gmail_accepted", mail_updated: ago(1000) }, now)).toBeNull();
  });
  it("reports observed facts and an opaque reference, not transcript/false QA", () => {
    const issue = detectHintIncident({ ...healthy, job_key: null }, now)!;
    const text = renderWatchdogNotice(issue, "abcdef123456", ago(0), "development");
    expect(text.subject).toContain("JOB_MISSING");
    expect(text.body).toContain("Последний подтверждённый шаг");
    expect(text.body).toContain("Задание лаборатории");
    expect(text.body).toContain("не приёмка владельцем");
    expect(text.body).not.toContain(healthy.call_sid);
  });
});
