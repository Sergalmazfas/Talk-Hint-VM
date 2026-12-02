import { describe, it, expect, vi, afterEach } from "vitest";
import { ConfirmedPlanReplies } from "../confirmedPlanReply";
import { confirmedPlanCases, evaluateConfirmedPlanCases, planReplyFixture } from "../hintPolygon/confirmedPlanFixtures";
import { selectConfirmedPlanReply } from "../hintReplyPolicy";
import { LiveLatencyRecorder, DISABLED_PIPELINE, summarizeHintLatencies } from "../candidatePipeline";
import { readFileSync } from "node:fs";

afterEach(() => { vi.unstubAllGlobals(); vi.useRealTimers(); });

describe("confirmed plan replies: shared live selector, free fixtures", () => {
  it.each(confirmedPlanCases.map(c => [c.id]))("%s", id => {
    vi.stubGlobal("fetch", vi.fn(() => { throw Error("NO_PAID_CALLS_ALLOWED"); }));
    const row = evaluateConfirmedPlanCases().find(r => r.id === id)!;
    expect(row.passed, JSON.stringify(row)).toBe(true);
    expect(row.providerCalled).toBe(false);
    expect(fetch).not.toHaveBeenCalled();
    if (row.en) {
      expect(row.en).not.toContain("?");
      expect(row.selectionMs).toBeGreaterThanOrEqual(0);
      expect(row.planHash).toMatch(/^[a-f0-9]{64}$/);
    } else expect(row.answerReadyMs).toBeNull();
  });

  it("uses a detached snapshot and cannot leak answers between same-user calls", () => {
    const f = planReplyFixture();
    const replies = ConfirmedPlanReplies.bind(f.snapshot, f.binding, f.now)!;
    f.plan.expectedQuestions[0].answer = "Tampered.";
    expect(replies.select(f.input)?.en).toBe("Amara.");
    expect(replies.select({ ...f.input, callSid: "another-call" })).toBeNull();
    expect(replies.select({ ...f.input, owner: "another-owner" })).toBeNull();
    expect(ConfirmedPlanReplies.bind(f.snapshot, { ...f.binding, callSid: "another-call" }, f.now)).toBeNull();
  });

  it("refuses missing snapshot, invalid clock, wrong hash and legacy metadata", () => {
    const f = planReplyFixture();
    for (const s of [null, {}, { ...f.snapshot, expiresAt: undefined }, { ...f.snapshot, ownerUserId: undefined }])
      expect(ConfirmedPlanReplies.bind(s, f.binding, f.now)).toBeNull();
    expect(ConfirmedPlanReplies.bind(f.snapshot, f.binding, NaN)).toBeNull();
    expect(ConfirmedPlanReplies.bind(f.snapshot, f.binding, f.now)!.select({ ...f.input, now: NaN })).toBeNull();
  });

  it("preserves current serving guards: off, carryover and physical state use Brain", () => {
    const f = planReplyFixture();
    const replies = ConfirmedPlanReplies.bind(f.snapshot, f.binding, f.now)!;
    const gate = { wantSuggestion: true, carried: false, ownerOnly: false };
    expect(selectConfirmedPlanReply(replies, f.input, gate)?.en).toBe("Amara.");
    for (const blocked of [{ wantSuggestion: false }, { carried: true }, { ownerOnly: true }])
      expect(selectConfirmedPlanReply(replies, f.input, { ...gate, ...blocked })).toBeNull();
    expect(selectConfirmedPlanReply(null, f.input, gate)).toBeNull();
  });

  it.each([
    "Actually, please use Nora instead.",
    "Amara.",
    "Do not disclose my name.",
  ])("refuses a prepared owner correction/answer/restriction arriving during delivery checks: %s", async text => {
    const f = planReplyFixture();
    // Important: the risky phrase is PREPARED, not merely an unexpected turn.
    f.plan.sayAsk.push(text);
    const { planHash } = await import("../callPlans/store");
    f.snapshot.hash = planHash(f.plan);
    const replies = ConfirmedPlanReplies.bind(f.snapshot, f.binding, f.now)!;
    expect(replies.select(f.input)?.en).toBe("Amara.");
    // Models the event-loop boundary while fresh settings/mode are fetched.
    await Promise.resolve();
    f.input.history.push({ speaker: "Owner", text });
    expect(replies.select(f.input)).toBeNull();
  });

  it("records real readiness before server send, never equates it with speech end or device render", () => {
    vi.useFakeTimers();
    vi.setSystemTime(1000);
    const recorder = new LiveLatencyRecorder();
    recorder.start(1, 1000);
    recorder.trigger(1);
    vi.setSystemTime(1003);
    recorder.ready(1, "confirmed_call_plan");
    vi.setSystemTime(1017);
    recorder.sent(1, "Amara.");
    const metadata = recorder.toMetadata(DISABLED_PIPELINE) as any;
    const row = metadata.hintLatency.entries[0];
    expect(row).toMatchObject({ source: "confirmed_call_plan", sttFinalAt: 1000, readyAt: 1003, sentAt: 1017 });
    expect(row.deliveredAt).toBeUndefined();
    expect(metadata.hintLatency.summary).toMatchObject({ brainP50Ms: null, confirmedPlanP50Ms: 3 });
    expect(summarizeHintLatencies([row, {
      utteranceId: 2, source: "gpt", outcome: "sent", sttFinalAt: 2000,
      triggerAt: 2010, readyAt: 2910, sentAt: 2920,
    }])).toMatchObject({ brainP50Ms: 900, confirmedPlanP50Ms: 3 });
  });

  it("wires the free selector into BOTH live modes without waiting for a caption or mislabelling it GPT", () => {
    // Structural guard complements selector tests; not a signed-in/PSTN test.
    const source = readFileSync("server/websocket.ts", "utf8");
    expect(source).toContain("useEnglishFirst && wantSuggestion && !libraryHit && !planReply");
    expect(source).toContain("(wantSuggestion && !libraryHit && !planReply)");
    expect(source).toContain("if (useEnglishFirst || planReply) void deliverGuestCaption");
    expect(source).toContain('source: planReply?.source || (libraryHit ? "library" : "gpt")');
    expect(source).toContain('if (planReply) latencyRecorder.ready(utteranceId, planReply.source)');
    expect(source).toContain("!confirmedPlanReplies?.select(planReplyInput())");
  });
});
