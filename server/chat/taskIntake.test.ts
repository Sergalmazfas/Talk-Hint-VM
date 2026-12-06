import { afterEach, describe, expect, it, vi } from "vitest";
import { shortTaskCases } from "./taskIntake.fixtures";
import { bundledTaskQuestion, overlongTaskAnswer, conciseTaskIntakeEnabled, taskGap } from "./taskIntake";
import { proposedPlan, nativePlanBackend } from "./plans";
import { planHash } from "../callPlans/store";
import { secretaryInstruction, callPlanSchema } from "../../shared/callPlan";
import { taskFrameSchema, TASK_FRAME_OPENAPI } from "../../shared/taskFrame";
import { spokenAssignment } from "../secretary/purposeFirst";
import { SecretaryConversationEngine } from "../secretary/conversationEngine";
import { mapsHoursConflict, PlacesEvidenceCache, type MapsHours } from "./placeHours";
import { protectCorrection } from "./planValidation";
import { CONCISE_CHAT_INSTRUCTIONS, conciseIntakeInstructions } from "./taskInstructions";
import { readFileSync } from "node:fs";
import { secretarySpeechWords } from "../../shared/secretarySpeech";

afterEach(() => vi.unstubAllEnvs());
const clone = () => structuredClone(shortTaskCases[0].plan);
const evidence = () => [{ role: "user", text: shortTaskCases[0].user }];
describe("Concise Secretary intake: task, not profession", () => {
  it.each(shortTaskCases)("validates $id, displays existing fact rows and signs the whole task", async c => {
    expect(taskGap(c.plan, [{ role: "user", text: c.user }])).toBeUndefined();
    const a = proposedPlan(c.plan);
    expect(a.plan.ownerFacts.some(s => s.startsWith("Рамка:"))).toBe(true);
    expect(a.plan.ownerFacts.some(s => s.startsWith("Отчёт:"))).toBe(true);
    expect(a.plan.sayAsk[0]).toBe(c.plan.secretaryOpening!.firstPhrase);
    const changed = structuredClone(a.plan); changed.taskFrame!.reportBack.push("Another field");
    expect(planHash(changed)).not.toBe(a.planHash);
    // Native review passes server-owned full instruction, not iOS's re-encoded subset.
    const review = await nativePlanBackend.reviewSecretary("fixture-owner", a.plan);
    expect(review.instruction).toBe(secretaryInstruction(a.plan));
    expect(review.instruction).toContain(JSON.stringify(a.plan.taskFrame));
    expect(review.phoneNumber).toBe(c.plan.targetPhone);
    expect(spokenAssignment(review.instruction)).toContain("Existing prohibitions win.");
    expect(spokenAssignment(review.instruction)).toContain(c.plan.disclosurePolicy.forbidden[0]);
  });
  it("requires dates/timezone and doesn't accept hidden time under none", () => {
    const p = clone(); p.taskFrame!.visit.dates = [];
    expect(taskGap(p, evidence())).toBe("date");
    p.taskFrame!.visit.dates = ["2026-11-23"]; p.taskFrame!.visit.timeZone = null;
    expect(taskGap(p, evidence())).toBe("zone");
    p.taskFrame!.visit.kind = "none"; p.taskFrame!.ownerBoundary.timeWindows = [];
    p.sayAsk[1] = "Can he collect it at 4 a.m.?";
    expect(taskGap(p, evidence())).toBe("date");
    expect(taskFrameSchema.safeParse({ ...p.taskFrame, visit: { ...p.taskFrame!.visit, dates: ["2026-02-30"] } }).success).toBe(false);
  });
  it("does not invent boundary, accept assistant permission or turn report-only into agreement", () => {
    const p = clone(); p.taskFrame!.ownerBoundary.evidence = "Unsaid permission";
    expect(taskGap(p, evidence())).toBe("boundary");
    expect(taskGap(p, [...evidence(), { role: "assistant", text: "Unsaid permission" }])).toBe("boundary");
    p.taskFrame!.ownerBoundary.mode = "report_only"; p.taskFrame!.ownerBoundary.evidence =
      shortTaskCases[0].plan.taskFrame!.ownerBoundary.evidence;
    expect(taskGap(p, evidence())).toBeUndefined();
    expect(spokenAssignment(secretaryInstruction(p))).toContain("report_only NEVER permits agreement");
  });
  it("does not approve unsuggested yes or silently rewrite a long approved phrase", () => {
    const p = clone(); p.taskFrame!.openingApproval = { kind: "accepted_suggestion", evidence: "Да" };
    expect(taskGap(p, [...evidence(), { role: "user", text: "Да" }])).toBe("opening");
    expect(taskGap(p, [{ role: "assistant", text: p.secretaryOpening!.firstPhrase }, ...evidence(),
      { role: "user", text: "Да" }])).toBeUndefined();
    p.secretaryOpening!.firstPhrase = "One two three four five six seven eight nine ten eleven twelve thirteen fourteen fifteen sixteen seventeen eighteen.";
    p.taskFrame!.openingApproval = { kind: "owner_phrase", evidence: shortTaskCases[0].user };
    expect(taskGap(p, evidence())).toBe("long");
    p.taskFrame!.openingApproval.kind = "long_explicit";
    expect(taskGap(p, evidence())).toBe("long");
    expect(proposedPlan(p).plan.sayAsk[0]).toBe(p.secretaryOpening!.firstPhrase);
    p.secretaryOpening!.firstPhrase = "Hi, is it there? Who has it?";
    expect(taskGap(p, evidence())).toBe("long"); // even two short questions need new approval
  });
  it("counts each AirPods turn, excluding values, but not capitalized ordinary words", () => {
    const turns = ["Hi, is the AirPods case for Sergey there?", "Can he pick it up at 4?",
      "What time do you open?", "Okay, he'll come at 6. Thanks!"];
    expect(turns.map(t => secretarySpeechWords(t))).toEqual([6, 6, 5, 5]);
    expect(secretarySpeechWords("Can Sergey pick it up around 4 a.m.?", turns[0])).toBe(5);
    expect(secretarySpeechWords("Здравствуйте, двойное списание по счёту 48213")).toBe(5);
    expect(secretarySpeechWords("Please confirm $250 for Sergey at 901 Givens Rd, Mount Vernon, IN 47620."))
      .toBe(4);
    expect(secretarySpeechWords("Please send it to owner@example.test")).toBe(4);
    expect(secretarySpeechWords("Please Check Whether The Case Is Still There Today")).toBe(9);
  });
  it("checks all later sayAsk items, retaining unspoken limits in the signed frame", () => {
    const p = clone();
    expect(bundledTaskQuestion(p)).toBe(-1);
    p.sayAsk.push("Please check whether the case is still there right now.");
    expect(bundledTaskQuestion(p)).toBe(-1); // Length alone is now advisory.
    p.sayAsk[p.sayAsk.length - 1] = "No payment, he can wait until 8.";
    expect(bundledTaskQuestion(p)).toBe(p.sayAsk.length - 1);
    const projected = spokenAssignment(secretaryInstruction(p));
    expect(projected).toContain("NEVER read the boundary");
    expect(projected).toContain("details ONLY if asked");
    expect(projected).toContain("by digits/letters");
    expect(projected).toContain('"to":"08:00"');
    p.expectedQuestions = [{ q: "Who?", answer: "Please provide the full description and all other missing details right now." }];
    expect(overlongTaskAnswer(p)).toBe(-1);
    p.expectedQuestions[0].answer = null;
    expect(overlongTaskAnswer(p)).toBe(-1);
  });
  it("format repair cannot remove prohibitions or expand a frame", () => {
    const p = clone(), bad = clone(); bad.taskFrame!.ownerBoundary.allowed.push("Anything");
    expect(() => protectCorrection(JSON.stringify(p), bad)).toThrow();
    bad.taskFrame = p.taskFrame; bad.disclosurePolicy.forbidden = [];
    expect(() => protectCorrection(JSON.stringify(p), bad)).toThrow();
  });
  it("keeps old cards, external proposals and Hint without a frame valid", () => {
    const p = clone(); delete p.taskFrame;
    expect(callPlanSchema.safeParse(p).success).toBe(true);
    expect(proposedPlan(p).status).toBe("proposed"); // gate only runs in new chat generation
    expect(taskGap({ ...p, executor: "hint" }, [])).toBeUndefined();
    vi.stubEnv("CHAT_CONCISE_TASK_INTAKE_ENABLED", "false");
    expect(conciseTaskIntakeEnabled()).toBe(false);
  });
  it("keeps native hash-only confirmation; no Swift edit is required", () => {
    const swift = readFileSync("ios/TalkHint/Chat/ChatAPI.swift", "utf8");
    const method = swift.slice(swift.indexOf("func confirmChatPlan("), swift.indexOf("func uploadChatAttachment("));
    expect(method).toContain("planHash");
    expect(method).not.toContain("JSONEncoder().encode(plan)");
  });
  it("bounds the universal block without exporting another hidden full catalogue", () => {
    expect(CONCISE_CHAT_INSTRUCTIONS.length + conciseIntakeInstructions().length).toBeLessThanOrEqual(8000);
    expect(CONCISE_CHAT_INSTRUCTIONS).toContain("не более трёх");
    expect(CONCISE_CHAT_INSTRUCTIONS).toContain("aim around 8 words");
    expect(CONCISE_CHAT_INSTRUCTIONS).toContain("Outside: only inquire/report");
    expect(conciseIntakeInstructions()).not.toContain("medical records");
  });
  it("the existing telephone engine uses the exact short opening and silently skips voicemail", async () => {
    const c = shortTaskCases[0], requests: any[] = [];
    const stream = async function* (request: any) { requests.push(request); yield { type: "text" as const, text: "What time do you open?" };
      yield { type: "complete" as const, output: [], tools: [] }; };
    const e = new SecretaryConversationEngine("other-owner", secretaryInstruction(c.plan), stream, true,
      undefined, [], undefined, undefined, "C", true, true);
    const out: string[] = [];
    await e.respond([{ role: "user", content: "How may I help you?" }], new AbortController().signal, x => out.push(x));
    expect(out).toEqual([c.plan.secretaryOpening!.firstPhrase]); expect(requests).toHaveLength(0);
    const vm = await e.respond([{ role: "user", content: shortTaskCases[2].replies[0] }],
      new AbortController().signal, x => out.push(x), false, true);
    expect(vm).toMatchObject({ farewell: "" }); expect(out).toHaveLength(1);
    expect(e.instructions).toContain("04:00"); expect(e.instructions).toContain("08:00");
    expect(e.instructions).toContain("No payment or reward.");
  });
});

describe("Maps schedule evidence, local weekly periods", () => {
  const hours = (): MapsHours => ({ source: "Google Maps", fetchedAt: new Date().toISOString(),
    places: [{ phone: "+19185550123", hours: ["Monday: 6:00 AM – 10:00 PM"],
      periods: [{ open: { day: 1, hour: 6 }, close: { day: 1, hour: 22 } }] }] });
  it("detects 04:00 vs 06:00 but doesn't assert guaranteed closure", () => {
    const h = hours(); h.places[0].phone = "+1 918-555-0123"; // Google's formatted phone is not E.164.
    const conflict = mapsHoursConflict(clone(), h)!;
    expect(conflict.localTime).toBe("04:00"); expect(conflict.warning).toContain("Not a guarantee");
    const p = clone(); p.taskFrame!.visit.localTime = "06:00";
    expect(mapsHoursConflict(p, hours())).toBeUndefined();
  });
  it("handles overnight and Sunday wrap, missing/stale hours and wrong business", () => {
    const h = hours(); h.places[0].periods = [{ open: { day: 0, hour: 22 }, close: { day: 1, hour: 6 } }];
    expect(mapsHoursConflict(clone(), h)).toBeUndefined();
    h.places[0].periods = [{ open: { day: 6, hour: 22 }, close: { day: 1, hour: 6 } }];
    expect(mapsHoursConflict(clone(), h)).toBeUndefined();
    h.places[0].periods = null; expect(mapsHoursConflict(clone(), h)).toBeUndefined();
    h.places[0].periods = hours().places[0].periods; h.fetchedAt = "2000-01-01T00:00:00Z";
    expect(mapsHoursConflict(clone(), h)).toBeUndefined();
    h.fetchedAt = new Date().toISOString(); h.places[0].phone = "+19185550199";
    expect(mapsHoursConflict(clone(), h)).toBeUndefined();
  });
  it("reuses only owner's own conversation evidence, bounded and expiring", () => {
    const cache = new PlacesEvidenceCache(), a = cache.key([{ userId: "A", conversationId: "1" }])!;
    cache.put(a, hours()); expect(cache.get(a)).toBeDefined();
    expect(cache.get(cache.key([{ userId: "B", conversationId: "1" }]))).toBeUndefined();
    expect(cache.get(cache.key([{ userId: "A", conversationId: "2" }]))).toBeUndefined();
    expect(cache.get(a)).toBeDefined();
    const now = Date.now(); const clock = vi.spyOn(Date, "now").mockReturnValue(now + 16 * 60_000);
    expect(cache.get(a)).toBeUndefined(); clock.mockRestore();
  });
});
