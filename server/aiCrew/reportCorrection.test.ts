import { describe, expect, it, vi } from "vitest";
import { correctionFixture } from "./reportCorrection.fixtures";
import { ReportCorrectionService, correctionLetter } from "./reportCorrection";
import { compactFailures, compactIntakeValidator } from "./secretaryCompact";
import { correctionCandidate } from "./correctionCandidate";
import { productHash } from "./productHash";
import { correctedProductRow } from "./correctionProjection";

describe("Free chain recovery and independent acceptance", () => {
  it("prepares all four roles, retaining original unaccepted intake and QA", async () => {
    const f = correctionFixture(), before = structuredClone(f.e), r = await f.prepare();
    expect(f.draft.validation).toEqual({ intake: [], author: [], review: [], summary: [] });
    expect(r.status).toBe("draft"); expect(r.validation).toEqual([]);
    expect(r.candidate.intake).not.toBeNull(); expect(f.e).toEqual(before);
    expect(f.e.teamIntake?.output).toBeNull();
    expect(r.candidate.review.checks.every(c => c.confirmed === null)).toBe(true);
    expect(f.draft.costMicroUsd).toBe(0);
  });
  it("does not recover invented Gleb input or invented opening approval", () => {
    const f = correctionFixture();
    (f.e.teamIntake!.primary as any).plan_found = false;
    expect(correctionCandidate(f.e, f.saved).validation.intake).toEqual(["GLEB_CANDIDATE_INVALID"]);
    expect(compactIntakeValidator(f.e.intakeSource).safeParse({
      ...(f.draft.candidate.intake as any), opening_ready: true,
    }).success).toBe(false);
  });
  it("normalizes the actual absent openingApproval alias in both Gleb and null QA without inventing approval", () => {
    const f = correctionFixture();
    Object.assign(f.saved.review.checks[0], { planPath: "intakeSource.plan.openingApproval", planQuote: "" });
    const draft = correctionCandidate(f.e, f.saved);
    expect(draft.validation.review).toEqual([]);
    expect((draft.candidate.review as any).checks[0]).toMatchObject({
      planPath: "source.plan.taskFrame.openingApproval", confirmed: null,
    });
    (f.e.intakeSource!.plan as any).openingApproval = "present at actual path";
    const changed = correctionCandidate(f.e, f.saved);
    expect(changed.validation.review).toContain("QA_PLAN_SOURCE:gleb:1");
  });
  it("rejects self acceptance and another unassigned admin/user", async () => {
    const f = correctionFixture(), r = await f.prepare();
    for (const actor of ["owner", "another-admin", "ordinary-user"])
      await expect(f.service.review(actor, f.reviewOf(r))).rejects.toThrow("INDEPENDENT_REVIEWER_REQUIRED");
    expect((await f.service.status()).status).toBe("draft");
  });
  it("rejects stale candidate/evidence/original hashes", async () => {
    const f = correctionFixture(), r = await f.prepare();
    for (const field of ["candidateHash", "evidenceHash", "originalHash"])
      await expect(f.service.review("independent-fixture-reviewer", {
        ...f.reviewOf(r), [field]: "f".repeat(64),
      })).rejects.toThrow("CORRECTION_REVIEW_STALE");
  });
  it("rejects false/null independent QA and missing resolution of old negative/unknown", async () => {
    const f = correctionFixture(), r = await f.prepare();
    for (const confirmed of [false, null]) {
      const review = f.reviewOf(r); review.qa.checks[0].confirmed = confirmed as any;
      await expect(f.service.review("independent-fixture-reviewer", review)).rejects.toThrow("INDEPENDENT_QA_NOT_CONFIRMED");
    }
    await expect(f.service.review("independent-fixture-reviewer", {
      ...f.reviewOf(r), resolutions: [],
    })).rejects.toThrow("PREVIOUS_QA_UNRESOLVED");
  });
  it("rejects shifted/invented sources and unsupported positive planFact", async () => {
    const f = correctionFixture(), r = await f.prepare(), review = f.reviewOf(r);
    review.qa.checks[0].turn = 4;
    await expect(f.service.review("independent-fixture-reviewer", review)).rejects.toThrow("QA_SOURCE");
    const c = structuredClone(f.draft.candidate);
    (c.summary as any).planFact[0].status = "сработало";
    expect(compactFailures("summary", c.summary, f.e)).toContain("PLAN_FACT_SUCCESS_WITHOUT_CITATION");
  });
  it("a real word-count metric cannot cover a fabricated source", () => {
    const f = correctionFixture(), qa = structuredClone(f.draft.candidate.review) as any;
    Object.assign(qa.checks[0], { confirmed: true, metric: {
      turn: f.e.speechAudit!.longest!.turn, words: f.e.speechAudit!.longest!.words,
    }, planPath: "source.plan.goal", planQuote: "invented plan text" });
    expect(compactFailures("review", qa, f.e)).toContain("QA_PLAN_SOURCE:gleb:1");
    Object.assign(qa.checks[0], { planPath: null, planQuote: null, turn: 4, quote: f.e.transcript[5].text });
    expect(compactFailures("review", qa, f.e)).toContain("QA_TRANSCRIPT_SOURCE:gleb:1");
  });
  it("does not count the DTMF log as speech or shift mixed transcript citations", () => {
    const f = correctionFixture();
    expect(f.e.speechAudit!.controlTurns).toEqual([1]);
    expect(f.e.speechAudit!.firstPhrase.turn).toBe(2);
    expect(f.e.speechAudit!.turns.some(t => t.turn === 1)).toBe(false);
    expect(f.e.transcript[1].text).toContain("Катя нажала 3");
    expect(f.e.speechAudit!.longest).toMatchObject({ turn: 9, words: 12 });
  });
  it("does not prove absence of booking from a goodbye alone", async () => {
    const f = correctionFixture();
    (f.draft.candidate as any).scopeNotes[0].turns = [11];
    const r = await f.prepare();
    expect(r.validation).toContain("SCOPE_NOTE_NEEDS_FULL_TRANSCRIPT");
    await expect(f.service.review("independent-fixture-reviewer", f.reviewOf(r)))
      .rejects.toThrow("SCOPE_NOTE_NEEDS_FULL_TRANSCRIPT");
  });
  it("preserves actual false verdicts while keeping accepted independent assessment separate", async () => {
    const f = correctionFixture();
    const c: any = f.draft.candidate;
    Object.assign(c.review.checks[0], { confirmed: false,
      planPath: "source.plan.taskFrame", planQuote: "" });
    const r = await f.prepare();
    await f.service.review("independent-fixture-reviewer", f.reviewOf(r));
    const accepted = await f.service.status();
    expect(accepted.candidate.review.checks[0].confirmed).toBe(false);
    expect(accepted.review?.output.qa.checks[0].confirmed).toBe(true);
    expect(accepted.original).toEqual(r.original);
    expect(accepted.status).toBe("accepted"); // simulated reviewer only
  });
  it("blocks changing evidence/candidate after review; draft revisions retain history", async () => {
    const f = correctionFixture(), first = await f.prepare();
    (f.draft.candidate.summary as any).learned[0].text += " Уточнение в черновике.";
    const second = await f.prepare();
    expect(second.revisions?.[0].hash).toBe(first.candidateHash);
    await f.service.review("independent-fixture-reviewer", f.reviewOf(second));
    (f.draft.candidate.summary as any).learned[0].text += " Ещё.";
    await expect(f.prepare()).rejects.toThrow("CORRECTION_ALREADY_EXISTS");
  });
  it("Maria sees only independently accepted corrections, with original negative report preserved", async () => {
    const f = correctionFixture(), r = await f.prepare();
    const row = { key: f.scope.reportKey, user_id: "owner", call_sid: r.callSid,
      lab_mode: "secretary", report: r.original };
    expect(correctedProductRow(row, f.state, "owner", "development")).toBe(row);
    await f.service.review("independent-fixture-reviewer", f.reviewOf(r));
    const projected = correctedProductRow(row, f.state, "owner", "development");
    expect(projected.report.qa_status).toBe("QA: принято");
    expect((row.report as any).qa_status).toBe("QA: расхождения не устранены");
    expect(projected.report.report_correction.source).toContain(f.scope.reportKey);
    expect(correctedProductRow(row, f.state, "owner", "production")).toBe(row);
    expect(correctedProductRow({ ...row, call_sid: "different-call" }, f.state, "owner", "development")).toHaveProperty("call_sid", "different-call");
    const changed = { ...row, report: { ...row.report as any, changed: true } };
    expect(correctedProductRow(changed, f.state, "owner", "development")).toBe(changed);
  });
});

describe("Correction outbox: explicit version, durable at-most-once, no model", () => {
  it("requires independent QA and exact owner version before any send", async () => {
    const f = correctionFixture(), r = await f.prepare(), send = vi.fn();
    const t = { send, confirm: vi.fn() };
    await expect(f.service.deliver("owner", r.candidateHash, t)).rejects.toThrow("CORRECTION_QA_REQUIRED");
    await expect(f.service.deliver("other", r.candidateHash, t)).rejects.toThrow("CORRECTION_OWNER_REQUIRED");
    await f.service.review("independent-fixture-reviewer", f.reviewOf(r));
    await expect(f.service.deliver("owner", "f".repeat(64), t)).rejects.toThrow("VERSION_NOT_APPROVED");
    expect(send).not.toHaveBeenCalled();
  });
  it("full saved-data cycle sends once under concurrent requests, with stable receipt on restart", async () => {
    const f = correctionFixture(), r = await f.prepare();
    await f.service.review("independent-fixture-reviewer", f.reviewOf(r));
    const t = { send: vi.fn(async () => "fixture_gmail_id"), confirm: vi.fn(async () => true) };
    await Promise.all([f.service.deliver("owner", r.candidateHash, t),
      f.service.deliver("owner", r.candidateHash, t)]);
    const restarted = new ReportCorrectionService(f.store, f.scope);
    const sent = await restarted.deliver("owner", r.candidateHash, t);
    expect(t.send).toHaveBeenCalledTimes(1); expect(sent.status).toBe("sent_confirmed");
    expect(sent.delivery?.gmailId).toBe("fixture_gmail_id");
    expect(sent.delivery?.confirmedAt).toBeTruthy();
    expect(correctionLetter(sent).body).toContain("$159");
    expect(correctionLetter(sent).body).toContain("Реплика 10");
    expect(correctionLetter(sent).body).toContain("King");
    expect(correctionLetter(sent).body).toContain("бронирование не оформлялось");
    expect(correctionLetter(sent).body).toContain("Предшествующая реплика 9");
    expect(f.state.budget).toEqual({});
  });
  it("timeout/unknown never retries or releases financial locks", async () => {
    const f = correctionFixture(), r = await f.prepare();
    await f.service.review("independent-fixture-reviewer", f.reviewOf(r));
    const t = { send: vi.fn(async () => { throw Error("timeout after possible delivery"); }),
      confirm: vi.fn(async () => false) };
    const before = structuredClone(f.state.budget);
    expect((await f.service.deliver("owner", r.candidateHash, t)).status).toBe("unknown");
    await f.service.deliver("owner", r.candidateHash, t); await f.service.reconcile(t.confirm);
    expect(t.send).toHaveBeenCalledTimes(1); expect(t.confirm).not.toHaveBeenCalled();
    expect(f.state.budget).toEqual(before);
  });
  it("reconciles saved Gmail acknowledgement without another send", async () => {
    const f = correctionFixture(), r = await f.prepare();
    await f.service.review("independent-fixture-reviewer", f.reviewOf(r));
    const t = { send: vi.fn(async () => "gmail_saved"), confirm: vi.fn(async () => false) };
    await f.service.deliver("owner", r.candidateHash, t);
    expect((await f.service.reconcile(async (_, id) => id === "gmail_saved")).status).toBe("sent_confirmed");
    expect(t.send).toHaveBeenCalledTimes(1);
  });
  it("does not send on a mutated candidate or leak another owner/environment", async () => {
    const f = correctionFixture(), r = await f.prepare();
    const other = new ReportCorrectionService(f.store, { ...f.scope, ownerId: "other" });
    await expect(other.status()).rejects.toThrow("CORRECTION_NOT_FOUND");
    await f.service.review("independent-fixture-reviewer", f.reviewOf(r));
    const key = Object.keys(f.state.reportCorrections!)[0];
    f.state.reportCorrections![key].candidateHash = productHash("mutation");
    const send = vi.fn();
    await expect(f.service.deliver("owner", r.candidateHash, { send, confirm: vi.fn() }))
      .rejects.toThrow("CONTENT_CHANGED");
    expect(send).not.toHaveBeenCalled();
  });
});
