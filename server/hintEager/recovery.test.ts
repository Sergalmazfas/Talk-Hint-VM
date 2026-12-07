import { expect, it, vi } from "vitest";
import { SharedHintSession } from "./controller";
import { sharedCard, cardReason } from "./card";
import { PendingHintQuestion } from "./question";
import { hintUsageSnapshots } from "./usage";
import type { Brain, BrainRequest, BrainResult } from "./brains";

const sid = "CA" + "a".repeat(32);
const card = (en = "My data stopped working.") =>
  JSON.stringify({ options: [{ en, translation: "Мобильный интернет не работает." }] });
const long = card("My mobile data stopped working yesterday morning.");
const charge = { microUsd: 17, estimated: false, model: "fixture", cancelled: false };
function fixture(provider: "deepHint" | "liveHint", brain: Brain, fallbackBrain?: Brain) {
  const emit = vi.fn(), settle = vi.fn(async () => {}), diagnostic = vi.fn(async (_r: any) => {});
  const s = new SharedHintSession(sid, provider, {
    brain, fallbackBrain, context: () => '{"goal":"Restore mobile data","conversation":[]}',
    reserve: vi.fn(async () => {}), settle, diagnostic, emit,
  });
  return { s, emit, settle, diagnostic };
}
it.each(["deepHint", "liveHint"] as const)("%s repairs exactly once with same prompt/goal and separate charged request", async p => {
  const requests: BrainRequest[] = [];
  const f = fixture(p, async r => {
    requests.push(r); const raw = requests.length === 1 ? long : card();
    r.delta(raw); return { raw, charge, completed: true };
  });
  f.s.flux("EndOfTurn", "How can I help?", 0); await f.s.drain(); f.s.stop();
  expect(requests).toHaveLength(2);
  expect(requests[1].system).toContain("REPAIR ONE REJECTED OUTPUT");
  expect(requests[1].system).toContain("en_words:options.0.en");
  expect(requests[1].text).toBe(requests[0].text);
  expect(f.diagnostic).toHaveBeenCalledWith(expect.objectContaining({ rawResponse: long, repair: false }));
  expect(f.settle).toHaveBeenCalledTimes(2);
  expect(new Set(f.settle.mock.calls.map((c: any) => c[0])).size).toBe(2);
  expect(f.emit.mock.calls.some(([e]) => e.hintPhase === "final" && e.en === "My data stopped working.")).toBe(true);
  expect(f.emit.mock.calls.some(([e]) => e.type === "hint_provider_error")).toBe(false);
});
it("invalid primary and invalid repair retain the previous final slot without duplicate usage or old-epoch rollback", async () => {
  let n = 0;
  const f = fixture("deepHint", async r => {
    const raw = ++n === 1 ? card("Thank you.") : n === 2 ? long : "not JSON";
    if (n === 2) {
      const split = raw.indexOf("yesterday");
      r.delta(raw.slice(0, split)); r.delta(raw.slice(split));
    } else r.delta(raw);
    return { raw, charge, completed: true };
  });
  f.s.flux("EndOfTurn", "Thanks for calling.", 0); await f.s.drain();
  f.s.ownerText("Hello.");
  f.s.flux("EndOfTurn", "How can I help?", 1); await f.s.drain();
  const frames = f.emit.mock.calls.map(([e]) => e).filter(e => e.type === "suggestion");
  expect(n).toBe(3); // first valid turn + precisely TWO attempts on next turn
  expect(frames.at(-1)).toMatchObject({ en: "Thank you.", hintPhase: "final" });
  expect(f.diagnostic).toHaveBeenCalledTimes(2);
  expect(f.s.events.some(e => e.stage === "card_restored")).toBe(true);
  expect(f.emit.mock.calls.filter(([e]) => e.type === "hint_provider_error")).toHaveLength(1);
  expect(f.emit.mock.calls.find(([e]) => e.type === "hint_provider_error")![0]).toMatchObject({ recoverable: true });
  const byId = new Map<string, number>();
  for (const e of frames) {
    expect(e.hintRevision).toBeGreaterThan(byId.get(e.hintId) ?? 0);
    byId.set(e.hintId, e.hintRevision);
  }
  expect(hintUsageSnapshots(f.s.events)).toHaveLength(1);
  expect(JSON.stringify(f.emit.mock.calls)).not.toContain("rawResponse");
  f.s.stop();
});
it("repair reuses the current slot, not its already-retired predecessor, and scores the repaired text once", async () => {
  let n = 0;
  const f = fixture("deepHint", async r => {
    const raw = ++n === 1 ? '{"options":[{"en":"My data stopped working.","translation":""}]}' : card();
    r.delta(raw); return { raw, charge, completed: true };
  });
  f.s.flux("EndOfTurn", "How can I help?", 0); await f.s.drain(); f.s.stop();
  const frames = f.emit.mock.calls.map(([e]) => e).filter(e => e.type === "suggestion");
  expect(new Set(frames.map(e => e.hintId)).size).toBe(1);
  expect(frames.at(-1).hintPhase).toBe("final");
  expect(hintUsageSnapshots(f.s.events)).toHaveLength(1);
  expect(hintUsageSnapshots(f.s.events)[0].phase).toBe("final");
});
it("RealHint network fallback uses the SAME strict parser and DeepHint charge/model, never the legacy card path", async () => {
  const fallback = vi.fn(async (r: BrainRequest) => {
    r.delta(card()); return { raw: card(), charge: { ...charge, model: "gpt-5.6-terra" }, completed: true };
  });
  const f = fixture("liveHint", async () => ({ raw: "", charge, completed: false, error: "fixture network" }), fallback);
  f.s.flux("EndOfTurn", "How can I help?", 0); await f.s.drain(); f.s.stop();
  expect(fallback).toHaveBeenCalledTimes(1);
  expect(f.emit.mock.calls.find(([e]) => e.hintPhase === "final")![0]).toMatchObject({
    provider: "deepHint", model: "gpt-5.6-terra", en: "My data stopped working.",
  });
  expect(f.settle).toHaveBeenCalledTimes(2);
});
it("an invalid fallback cannot escape six words/two options or cause a third paid request", async () => {
  const fallback = vi.fn(async () => ({ raw: long, charge, completed: true }));
  const f = fixture("liveHint", async () => ({ raw: "", charge, completed: false }), fallback);
  f.s.flux("EndOfTurn", "How can I help?", 0); await f.s.drain(); f.s.stop();
  expect(fallback).toHaveBeenCalledTimes(1);
  expect(f.emit.mock.calls.filter(([e]) => e.type === "suggestion")).toHaveLength(0);
  expect(f.settle).toHaveBeenCalledTimes(2);
});
it("a cancelled repair settles but cannot leak its late card", async () => {
  const requests: { r: BrainRequest; done: (r: BrainResult) => void }[] = [];
  const f = fixture("deepHint", r => new Promise(done => requests.push({ r, done })));
  f.s.flux("EndOfTurn", "How can I help?", 0);
  await vi.waitFor(() => expect(requests).toHaveLength(1));
  requests[0].done({ raw: long, charge, completed: true });
  await vi.waitFor(() => expect(requests).toHaveLength(2));
  f.s.flux("TurnResumed", "", 0);
  requests[1].done({ raw: card(), charge, completed: true });
  await f.s.drain(); f.s.stop();
  expect(f.emit.mock.calls.filter(([e]) => e.type === "suggestion")).toHaveLength(0);
  expect(f.settle).toHaveBeenCalledTimes(2);
});
it("diagnostic persistence failure never blocks the repaired card", async () => {
  let n = 0;
  const f = fixture("deepHint", async () => ({ raw: ++n === 1 ? long : card(), charge, completed: true }));
  f.diagnostic.mockImplementation(async () => { throw Error("fixture storage outage"); });
  f.s.flux("EndOfTurn", "How can I help?", 0); await f.s.drain(); f.s.stop();
  expect(f.emit.mock.calls.some(([e]) => e.hintPhase === "final")).toBe(true);
  expect(f.s.events.some(e => e.stage === "diagnostic_persistence_pending")).toBe(true);
});
it.each([
  ['{"options":[', "json_format"],
  [JSON.stringify({ options: Array(3).fill({ en: "Hello.", translation: "Здравствуйте." }) }), "options_count:options"],
  [long, "en_words:options.0.en"],
  ['{"options":[{"en":"Hello.","translation":"Hello."}]}', "translation_schema:options.0.translation"],
])("classifies a rejection without exposing its contents", (raw, reason) => {
  try { sharedCard(raw); throw Error("EXPECTED_REJECTION"); }
  catch (error) { expect(cardReason(raw, error)).toBe(reason); }
});
it("captures the unclosed number question before cancellation and carries it through a short tail", async () => {
  const requests: { r: BrainRequest; done: (r: BrainResult) => void }[] = [];
  const f = fixture("liveHint", r => new Promise(done => requests.push({ r, done })));
  f.s.flux("EndOfTurn", "Could you tell me your main number?", 0);
  await vi.waitFor(() => expect(requests).toHaveLength(1));
  f.s.flux("StartOfTurn", "", 1);
  f.s.flux("EndOfTurn", "I'll read it back before we continue.", 1);
  await vi.waitFor(() => expect(requests).toHaveLength(2));
  expect(requests[0].r.signal.aborted).toBe(true);
  expect(requests[1].r.text).toContain("Could you tell me your main number?");
  expect(requests[1].r.text).toContain("I'll read it back");
  requests[0].done({ raw: card("A stale reply."), charge, completed: true });
  requests[1].done({ raw: card("My number is [your number]."), charge, completed: true });
  await f.s.drain(); f.s.stop();
  expect(f.emit.mock.calls.some(([e]) => e.en === "A stale reply.")).toBe(false);
  expect(f.emit.mock.calls.some(([e]) => e.en === "My number is [your number].")).toBe(true);
});
it("new explicit questions, pivots, owner speech and expiry supersede pending context", () => {
  const q = new PendingHintQuestion();
  q.apply("What is your phone number?", 0);
  expect(q.apply("where is the pickup?", 100).text).toBe("where is the pickup?");
  expect(q.apply("Actually cancel that.", 200).carried).toBe(false);
  q.apply("What is the price?", 300);
  q.clear(); expect(q.apply("I'll read it back.", 400).carried).toBe(false);
  q.apply("What is the price?", 500);
  expect(q.apply("I'll read it back.", 30_501).carried).toBe(false);
});
