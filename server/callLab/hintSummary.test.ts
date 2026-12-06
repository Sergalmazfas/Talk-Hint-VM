import { describe, expect, it } from "vitest";
import { hintCallFacts, renderHintSummary, summarizeHintCall } from "./hintSummary";
import { authorizedHintSource } from "./source";
import { renderProcessLetter, completeLabReport } from "./processReport";

const sid = "CA" + "1".repeat(32);
function fixture() {
  return { call_sid: sid, user_id: "owner", environment: "production", lab_mode: "hint",
    started_at: "2026-12-06T01:00:00Z", ended_at: "2026-12-06T01:02:00Z", to_number: "PRIVATE_RECIPIENT",
    transcript: "Guest: The price is one hundred dollars. Owner: What is the total cost?",
    metadata: { hintProvider: "liveHint", hintPipeline: "flux-eager-shared", goalText: "PRIVATE_GOAL",
      hintLatency: { entries: [{ utteranceId: 1, outcome: "sent", text: "Wrong old card" }] },
      liveHint: { hintSnapshots: [
        { hintId: "a", utteranceId: 201, sentAt: 100, outcome: "sent", text: "What is the total cost?" },
        { hintId: "b", utteranceId: 202, sentAt: 200, outcome: "sent", text: "When can I arrive?" },
      ], hintUsage: { delivered: 2, entries: [
        { utteranceId: 201, verdict: "full", score: 1, matchedOwnerText: "What is the total cost?" },
        { utteranceId: 202, verdict: "ignored", score: 0 },
      ] } },
      hintDeviceTiming: { measurements: [
        { callSid: sid, contractVersion: 2, provider: "liveHint", hintId: "a", clockId: "phone-clock",
          speechEndMonoMs: 1000, cardVisibleMonoMs: 900, visiblePhase: "first_words" },
        { callSid: sid, contractVersion: 2, provider: "liveHint", hintId: "a", clockId: "phone-clock",
          speechEndMonoMs: 1000, cardVisibleMonoMs: 1300, visiblePhase: "final" },
        { callSid: sid, contractVersion: 2, provider: "liveHint", hintId: "b", clockId: "phone-clock",
          speechEndMonoMs: 2000, cardVisibleMonoMs: 2400, visiblePhase: "first_words" },
      ] }, hintVoiceCosts: { x: { microUsd: 10_000, estimated: true } } },
  };
}
const report = (call = fixture()): any => ({ mode: "hint", call_id: sid, environment: "production",
  qa_status: "QA: расхождения не устранены", hint_call_facts: hintCallFacts(call),
  letter: { proposals_ru: ["Сократить повтор вопроса.", "Добавить отметку экрана.", "Не брать третье."] } });

describe("short Hint call summary", () => {
  it("uses real speech match, deduplicates screen revisions and keeps negative eager latency", () => {
    const s = summarizeHintCall(report());
    expect([s.total, s.shown, s.used, s.unused, s.percent]).toEqual([2, 2, 1, 1, 50]);
    expect([s.p50, s.p95]).toEqual([-100, 400]);
    expect(s.reasons).toEqual({ late: 0, off_topic: 0, long: 0, wrong_fact: 0, unclear: 1 });
    expect(s.costUsd).toBe(.01);
    expect(s.goal).toBe("неясно");
  });
  it("is at most ten lines even with embedded long reports, rejected QA and injected newlines", () => {
    const r = report();
    r.letter.proposals_ru[0] = "Предложение\n".repeat(100);
    r.email_header = ["SHOULD_NOT_APPEAR"];
    r.preparation = { status: "reviewed", semanticReview: { rows: [{ ownerQuote: "PRIVATE_LONG_REPORT" }] } };
    const mail = renderProcessLetter(r);
    expect(mail.body.split("\n")).toHaveLength(9);
    expect(mail.body).toContain("использовано 1 (50%)");
    expect(mail.body).toContain("QA: расхождения не устранены");
    expect(mail.body).toContain("«прочитал» напрямую не измеряется");
    expect(mail.body).not.toMatch(/SHOULD_NOT_APPEAR|PRIVATE_LONG_REPORT|Не брать третье/);
    expect(mail.body).toContain("p50 -0.10с, p95 0.40с");
  });
  it("never substitutes ACK/brain timing or owner claims for speech-to-screen/use", () => {
    const mail = renderHintSummary({ deterministic: {
      with_recorded_text: 12, sent: 12, acknowledged: 12,
      stt_final_to_ack_ms: { p50: 1100, p95: 2330 }, brain_ms: { p50: 700 } },
      owner_feedback: { usedHints: 12 }, qa_status: "НЕ ПРОВЕРЕНО QA" });
    expect(mail.body).toContain("показано неясно → использовано неясно");
    expect(mail.body).toContain("p50 не измерено, p95 не измерено");
    expect(mail.body).not.toContain("1100");
    expect(mail.body).not.toContain("100%");
  });
  it("treats missing or incomplete speech matches as unknown, not a clean zero-use percentage", () => {
    const c = fixture();
    c.metadata.liveHint.hintUsage.entries[0].matchedOwnerText = "";
    const s = summarizeHintCall(report(c));
    expect(s.percent).toBeNull();
    delete (c.metadata.liveHint as any).hintUsage;
    expect(summarizeHintCall(report(c)).used).toBeNull();
  });
  it("a final-only frame proves display, but never first-words latency", () => {
    const c = fixture();
    c.metadata.hintDeviceTiming.measurements = c.metadata.hintDeviceTiming.measurements.filter(x => x.visiblePhase === "final");
    const s = summarizeHintCall(report(c));
    expect(s.shown).toBe(1);
    expect(s.p50).toBeNull();
  });
  it("rejects other calls/providers, missing clocks and absurd phone timestamps", () => {
    const c = fixture();
    c.metadata.hintDeviceTiming.measurements = [
      { ...c.metadata.hintDeviceTiming.measurements[0], callSid: "wrong" },
      { ...c.metadata.hintDeviceTiming.measurements[0], provider: "deepHint" },
      { ...c.metadata.hintDeviceTiming.measurements[0], clockId: "" },
      { ...c.metadata.hintDeviceTiming.measurements[0], cardVisibleMonoMs: 100_000 },
    ];
    const s = summarizeHintCall(report(c));
    expect(s.shown).toBeNull();
    expect(s.latencySamples).toEqual([]);
  });
  it("accepts a reason only from QA-approved, consented recording review with a per-card timed quote", () => {
    const r = report();
    r.qa_status = "QA: принято";
    r.recording_review = { verification: "team_recording_reviewed", callId: sid,
      recordingReference: "private-recording", participantConsentVerified: true, reviewer: "reviewer",
      rows: [{ hintId: "b", startMs: 1000, endMs: 2000, evidence: "time-aligned recording quote", reason: "late" }] };
    expect(summarizeHintCall(r).reasons.late).toBe(1);
    r.recording_review.participantConsentVerified = false;
    expect(summarizeHintCall(r).reasons.unclear).toBe(1);
    r.recording_review.participantConsentVerified = true;
    r.qa_status = "QA: расхождения не устранены";
    expect(summarizeHintCall(r).reasons.late).toBe(0);
  });
  it("does not infer wrong facts/late cards from transcript findings, low usage or ACK", () => {
    const r = report();
    r.analysis = { findings: [{ category: "ошибочная", event_id: "b", evidence: "some text" }] };
    expect(summarizeHintCall(r).reasons.unclear).toBe(1);
  });
  it("includes a verified goal only for this call with accepted QA", () => {
    const r = report();
    r.qa_status = "QA: принято";
    r.goal_review = { verification: "independently_verified", callId: sid,
      achieved: true, evidence: "The price is one hundred dollars.", summary: "Цена получена" };
    expect(summarizeHintCall(r).goal).toBe("достигнута");
    r.goal_review.achieved = false;
    expect(summarizeHintCall(r).goal).toBe("нет");
    r.goal_review.callId = "another";
    expect(summarizeHintCall(r).goal).toBe("неясно");
  });
  it("adds a direct private link as the tenth line only for an allowed report path", () => {
    const r = { ...report(), private_report_path: "/api/admin/call-lab/reports/" + "a".repeat(64) };
    const mail = renderProcessLetter(r);
    expect(mail.body.split("\n")).toHaveLength(10);
    expect(mail.body.split("\n")[9]).toContain("https://talkhint.app/api/admin/call-lab/reports/");
    expect(renderProcessLetter({ ...r, private_report_path: "https://evil.invalid/\nextra" }).body.split("\n")).toHaveLength(9);
  });
  it("does not count diagnostic analysis cost as live Hint cost or missing usage as free", () => {
    const c = fixture();
    c.metadata.hintVoiceCosts = {} as any;
    const r = report(c);
    r.metrics = { total_cost_usd: 12.34 };
    expect(summarizeHintCall(r).costUsd).toBeNull();
    expect(renderHintSummary(r).body).toContain("Стоимость: неизвестна");
  });
  it("carries actual shared cards into the existing analysis without inventing ACK timestamps", () => {
    const c = fixture();
    const source = authorizedHintSource(c, { enabled: true, owner_id: "owner",
      environment: "production", activated_at: "2026-12-01" }, "production");
    expect(source?.hints.map((h: any) => h.text)).toEqual(["What is the total cost?", "When can I arrive?"]);
    expect(source?.hints.every((h: any) => h.delivered_at === null)).toBe(true);
    const saved = completeLabReport({ ...report(), hint_call_facts: null }, source, "a".repeat(64));
    expect(saved.hint_call_facts.provider).toBe("RealHint");
    expect(saved.mail_form_version).toBe(5);
  });
  it("keeps both fallback paths in the report without pretending separate usage windows are one", () => {
    const c = fixture() as any;
    c.metadata.hintFallback = { provider: "deepHint" };
    c.metadata.hintUiVisibility = { events: [{ kind: "hint", utteranceId: 1 }] };
    const s = summarizeHintCall(report(c));
    expect([s.total, s.shown, s.used]).toEqual([3, 3, null]);
    expect(s.fallback).toBe(true);
    const source = authorizedHintSource(c, { enabled: true, owner_id: "owner",
      environment: "production", activated_at: "2026-12-01" }, "production");
    expect(source?.hints).toHaveLength(3);
    expect(source?.hint_usage).toBeNull();
  });
  it("keeps secretary mail on its independent rendering path", () => {
    const mail = renderProcessLetter({ mode: "secretary", execution: "mode_analysis_not_connected",
      letter: { subject: "Секретарь", body: "Разбор не подключён" } });
    expect(mail.body).not.toContain("Подсказок:");
  });
});
