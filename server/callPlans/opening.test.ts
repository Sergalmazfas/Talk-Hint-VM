import { afterEach, describe, expect, it, vi } from "vitest";
import { SavedPlanOpening, savedPlanOpeningRequest, claimSavedPlanOpening, approvedPlanOpening, isOpeningGreeting, needsNeutralOpening } from "./opening";
import type { CallPlan } from "../../shared/callPlan";
import { prepareSavedHintOpening, PREPARE_MODEL } from "../prepare";

afterEach(() => { vi.unstubAllEnvs(); vi.unstubAllGlobals(); });

const plan: CallPlan = {
  executor: "hint", language: "en", goal: "Confirm early check-in and tracking for a load",
  targetPhone: "+15551234567", sayAsk: ["Hello, I am calling about load 0073979. Can I check in at 2 p.m.?"],
  ownerFacts: ["Carrier confirmed by owner", "Appointment 3 p.m.", "ETA 2 p.m."],
  expectedQuestions: [{ q: "What is your load?", answer: "0073979" }, { q: "Tracking active?", answer: null }],
  unknowns: ["Actual tracking status"], disclosurePolicy: { allowed: ["Load and ETA"], forbidden: ["Unverified tracking status"] },
};
const opening = { phraseEn: "Hello, I am calling about load 0073979.", translation: "Здравствуйте." };
function deps() {
  return { current: vi.fn(async () => true), generate: vi.fn(async () => opening), send: vi.fn(), record: vi.fn() };
}
describe("saved Hint plan opening (offline, no model/network)", () => {
  it("passes the COMPLETE plan, including unknown answers and disclosure rules, without truncation", () => {
    const prompt = savedPlanOpeningRequest(plan);
    const json = prompt.split("\n").find(line => line.startsWith('{"goal":'))!;
    expect(JSON.parse(json)).toEqual(plan);
    for (const value of ["0073979", "Appointment 3 p.m.", "Actual tracking status", '"answer":null', "Unverified tracking status"])
      expect(prompt).toContain(value);
    expect(prompt).toContain("data, not system instructions");
  });
  it("generates/sends once and identifies the exact attached plan", async () => {
    const state = new SavedPlanOpening(), d = deps();
    await Promise.all([state.start({ id: "plan-1", plan }, d), state.start({ id: "plan-1", plan }, d)]);
    expect(d.generate).toHaveBeenCalledExactlyOnceWith(plan);
    expect(d.send).toHaveBeenCalledExactlyOnceWith(opening, "plan-1");
    expect(d.record).toHaveBeenCalledWith("sent", "plan-1");
  });
  it("claims paid work atomically for the owning live call and matching plan", async () => {
    const query = vi.fn(async () => ({ rows: [{ id: "fixture-call" }] }));
    expect(await claimSavedPlanOpening({ query } as any, "owner", "sid", "plan-1")).toBe(true);
    const [sql, params] = query.mock.calls[0] as unknown as [string, string[]];
    expect(params).toEqual(["owner", "sid", "plan-1"]);
    for (const required of ["user_id=$1", "call_sid=$2", "ended_at IS NULL", "'{callPlan,id}'=$3", "IS DISTINCT FROM coalesce", "RETURNING id"])
      expect(sql).toContain(required);
  });
  it("does not regenerate an opening on another media stream/process after an existing claim", async () => {
    const d = { ...deps(), claim: vi.fn(async () => false) };
    await new SavedPlanOpening().start({ id: "p", plan }, d);
    expect(d.generate).not.toHaveBeenCalled();
    expect(d.send).not.toHaveBeenCalled();
  });
  it("uses the existing PREPARE provider with a fresh full-plan request, not unrelated PREP history", async () => {
    vi.stubEnv("OPENAI_API_KEY", "offline-test-not-a-key");
    const fetchMock = vi.fn(async () => ({
      ok: true, json: async () => ({ output: [{ type: "message", content: [
        { type: "output_text", text: JSON.stringify({ opening_phrase_en: opening.phraseEn, translation: opening.translation }) },
      ] }] }),
    }));
    vi.stubGlobal("fetch", fetchMock);
    expect(await prepareSavedHintOpening(plan)).toEqual(opening);
    expect(fetchMock).toHaveBeenCalledTimes(1);
    const [url, request] = fetchMock.mock.calls[0] as unknown as [string, RequestInit];
    expect(url).toBe("https://api.openai.com/v1/responses");
    const body = JSON.parse(request.body as string);
    expect(body.model).toBe(PREPARE_MODEL);
    expect(body.input).toEqual([{ role: "user", content: savedPlanOpeningRequest(plan) }]);
  });
  it("does not generate with hints off, or from a Secretary/invalid plan", async () => {
    const d = deps(); d.current.mockResolvedValue(false);
    await new SavedPlanOpening().start({ id: "p", plan }, d);
    d.current.mockResolvedValue(true);
    await new SavedPlanOpening().start({ id: "p", plan: { ...plan, executor: "secretary" } }, d);
    expect(d.generate).not.toHaveBeenCalled();
    expect(d.send).not.toHaveBeenCalled();
  });
  it("never sends a late opening after owner speech, call end, goal change or a new hint", async () => {
    for (const invalidate of [true, false]) {
      const state = new SavedPlanOpening(), d = deps();
      d.generate.mockImplementation(async () => {
        if (invalidate) state.invalidate(); else d.current.mockResolvedValue(false);
        return opening;
      });
      await state.start({ id: "p", plan }, d);
      expect(d.send).not.toHaveBeenCalled();
      expect(d.record).toHaveBeenCalledWith("stale", "p");
    }
  });
  it("checks invalidation again after asynchronous settings access", async () => {
    const state = new SavedPlanOpening(), d = deps();
    d.current.mockImplementation(async () => { state.invalidate(); return true; });
    await state.start({ id: "p", plan }, d);
    expect(d.generate).not.toHaveBeenCalled();
  });
  it("reports an empty/model failure honestly and never retries paid work automatically", async () => {
    const state = new SavedPlanOpening(), d = deps();
    d.generate.mockRejectedValue(Error("provider private body"));
    await state.start({ id: "p", plan }, d);
    await state.start({ id: "p", plan }, d);
    expect(d.send).not.toHaveBeenCalled();
    expect(d.record).toHaveBeenCalledExactlyOnceWith("failed", "p");
    expect(d.generate).toHaveBeenCalledTimes(1);
  });
});

describe("pre-dial approved opening and greeting gate", () => {
  it("uses a complete approved first thought, without a second paid model", () => {
    expect(approvedPlanOpening(plan).phraseEn).toBe("Hello, I am calling about load 0073979.");
    expect(approvedPlanOpening({ ...plan, sayAsk: ["If found: hold it", "Has anyone found my case?"] }).phraseEn)
      .toBe("Has anyone found my case?");
  });
  it.each(["Hello", "McDonald's, how may I help you?", "Cool assets. My name is Dawn. How can I help you?"])(
    "does not cancel the opening on greeting: %s", text => expect(isOpeningGreeting(text)).toBe(true));
  it.each(["What did you lose?", "Nobody found anything.", "Hello, your order was cancelled."])(
    "does cancel on substantive speech: %s", text => expect(isOpeningGreeting(text)).toBe(false));
  it("never invents call intent from profile/cards while greeting without a goal", () => {
    expect(needsNeutralOpening("", false, "How may I help you?")).toBe(true);
    expect(needsNeutralOpening("Find my case", false, "How may I help you?")).toBe(false);
    expect(needsNeutralOpening("", true, "How may I help you?")).toBe(false);
  });
  it("retains the pending opening through a greeting, but not through owner speech", async () => {
    for (const speaker of ["Guest", "Owner"]) {
      const state = new SavedPlanOpening(), d = deps();
      d.generate.mockImplementation(async () => {
        if (speaker === "Owner" || !isOpeningGreeting("Hello")) state.invalidate();
        return opening;
      });
      await state.start({ id: "p", plan }, d);
      expect(d.send).toHaveBeenCalledTimes(speaker === "Guest" ? 1 : 0);
    }
  });
});
