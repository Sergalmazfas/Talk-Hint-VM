import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { SharedHintSession } from "./controller";
import { clearMeaning, changedMeaning, eagerAllowed, eagerConfigure, ownerDataQuestion, eagerPrompt } from "./policy";
import { chargeFor, type BrainRequest, type BrainResult } from "./brains";
const card = (en = "What is the total price?") =>
  JSON.stringify({ options: [{ en, translation: "Какова полная стоимость?" }] });
function harness(provider: "deepHint" | "liveHint" = "deepHint") {
  const requests: { r: BrainRequest; done: (result: BrainResult) => void }[] = [];
  const emit = vi.fn(), reserve = vi.fn(async () => {}), settle = vi.fn(async () => {});
  const session = new SharedHintSession("CA" + "a".repeat(32), provider, {
    context: () => '{"goal":"Total price before dispatch; no booking."}', emit, reserve, settle,
    brain: r => new Promise(done => requests.push({ r, done })),
  });
  const finish = (i: number, text = card()) => {
    requests[i].r.delta(text);
    requests[i].done({ raw: text, completed: true,
      charge: { microUsd: 5, estimated: false, model: "test", cancelled: false } });
  };
  return { session, emit, requests, finish, reserve, settle };
}
const tick = async () => { await Promise.resolve(); await Promise.resolve(); await Promise.resolve(); };
beforeEach(() => vi.useFakeTimers());
afterEach(() => { vi.clearAllTimers(); vi.useRealTimers(); vi.unstubAllEnvs(); });
it.each(["deepHint", "liveHint"] as const)("one %s job starts on eager, not EndOfTurn", async p => {
  const h = harness(p);
  h.session.flux("StartOfTurn", "", 0);
  h.session.flux("EagerEndOfTurn", "We can arrive in twenty minutes.", 0);
  await tick(); expect(h.requests).toHaveLength(1);
  h.session.flux("EndOfTurn", "We can arrive in twenty minutes.", 0);
  expect(h.reserve).toHaveBeenCalledTimes(1);
  h.finish(0); await tick();
  expect(h.emit.mock.calls.filter(([e]) => e.type === "suggestion").length).toBeGreaterThan(0);
  expect(h.settle).toHaveBeenCalledTimes(1); h.session.stop();
});
it("the two adapters receive identical prompt, context, goal and text", async () => {
  const a = harness(), b = harness("liveHint");
  for (const h of [a, b]) h.session.flux("EagerEndOfTurn", "What is your exact address?", 0);
  await tick();
  expect(a.requests[0].r.system).toBe(b.requests[0].r.system);
  expect(a.requests[0].r.text).toBe(b.requests[0].r.text);
  a.session.stop(); b.session.stop();
});
it("partial clear meaning starts while speech continues", async () => {
  const h = harness(); h.session.flux("Update", "What kind of truck do you have?", 0);
  await vi.advanceTimersByTimeAsync(160);
  expect(h.requests).toHaveLength(1); h.session.stop();
});
it("TurnResumed cancels even before the first delta; late old FIRST response never leaks", async () => {
  const h = harness(); h.session.flux("EagerEndOfTurn", "The price is two hundred dollars.", 0);
  await tick(); h.session.flux("TurnResumed", "", 0);
  expect(h.requests[0].r.signal.aborted).toBe(true);
  h.session.flux("EndOfTurn", "Actually the price is three hundred.", 0);
  await tick(); h.finish(0); await tick();
  expect(h.emit.mock.calls.filter(([e]) => e.type === "suggestion")).toHaveLength(0);
  h.finish(1, card("Does that include all fees?")); await tick();
  expect(h.emit.mock.calls.filter(([e]) => e.type === "suggestion").every(([e]) => e.epoch > 1)).toBe(true);
  expect(h.session.events.some(e => e.stage === "request_cancelled")).toBe(true); h.session.stop();
});
it("real Flux empty Update for next turn_index during silence does NOT cancel generation", async () => {
  const h = harness("liveHint");
  h.session.flux("EagerEndOfTurn", "What is your exact address?", 1); await tick();
  h.session.flux("EndOfTurn", "What is your exact address?", 1);
  h.session.flux("Update", "", 2); h.session.flux("Update", " ", 2);
  expect(h.requests[0].r.signal.aborted).toBe(false);
  h.finish(0, card("Let me check that.")); await tick();
  expect(h.emit.mock.calls.some(([e]) => e.type === "suggestion" && e.sourceTurnIndex === 1)).toBe(true);
  h.session.stop();
});
it("first complete words stream before RU/full JSON, update same hintId, no visible draft labels", async () => {
  const h = harness(); h.session.flux("EagerEndOfTurn", "We arrive in twenty minutes.", 0); await tick();
  h.requests[0].r.delta('{"options":[{"en":"What is the ');
  const first = h.emit.mock.calls[0][0];
  expect(first.en).toBe("What is the");
  expect(first.translation).toBe(""); expect(first).not.toHaveProperty("label");
  h.requests[0].done({ raw: card(), completed: true, charge: chargeFor("deepHint", { input_tokens: 1, output_tokens: 2 }, true, false) });
  await tick();
  const last = h.emit.mock.calls.at(-1)![0];
  expect(last.hintId).toBe(first.hintId); expect(last.hintRevision).toBeGreaterThan(first.hintRevision);
  expect(last.translation).toContain("стоимость"); h.session.stop();
});
it("same unanswered hint is not re-displayed on another guest turn", async () => {
  const h = harness(); h.session.flux("EndOfTurn", "We can arrive soon.", 0); await tick(); h.finish(0); await tick();
  h.emit.mockClear(); h.session.flux("StartOfTurn", "", 1); h.session.flux("EndOfTurn", "We can come right now.", 1);
  await tick(); h.finish(1); await tick();
  expect(h.emit.mock.calls.filter(([e]) => e.type === "suggestion")).toHaveLength(0);
  h.session.ownerText("What is the total price?");
  h.session.flux("StartOfTurn", "", 2); h.session.flux("EndOfTurn", "That costs two hundred dollars.", 2);
  await tick(); h.finish(2); await tick();
  expect(h.emit.mock.calls.some(([e]) => e.type === "suggestion")).toBe(false);
  h.session.flux("StartOfTurn", "", 3); h.session.flux("EndOfTurn", "It includes the visit.", 3);
  await tick(); h.finish(3, card("Does that include all fees?")); await tick();
  expect(h.emit.mock.calls.some(([e]) => e.type === "suggestion")).toBe(true); h.session.stop();
});
it("Let me check that cannot be streamed a second time, even after an owner/guest exchange", async () => {
  const h = harness(); h.session.flux("EndOfTurn", "What is your exact address?", 0);
  await tick(); h.finish(0, card("Let me check that.")); await tick();
  h.session.ownerText("Let me check that."); h.session.flux("StartOfTurn", "", 1);
  h.session.flux("EndOfTurn", "What is your phone number?", 1); await tick(); h.emit.mockClear();
  h.requests[1].r.delta('{"options":[{"en":"Let me ');
  h.requests[1].done({ raw: card("Let me check that."), completed: true,
    charge: chargeFor("deepHint", { input_tokens: 1, output_tokens: 2 }, true, false) });
  await tick();
  expect(h.emit.mock.calls.filter(([e]) => e.type === "suggestion")).toHaveLength(0); h.session.stop();
});
it("never starts a brain if its financial reservation fails", async () => {
  const brain = vi.fn(), emit = vi.fn();
  const s = new SharedHintSession("CA" + "1".repeat(32), "deepHint", {
    brain, emit, context: () => "", reserve: async () => { throw Error("budget"); }, settle: vi.fn(),
  });
  s.flux("EndOfTurn", "How much is the total price?", 0); await tick();
  expect(brain).not.toHaveBeenCalled(); s.stop();
});
it.each(["deepHint", "liveHint"] as const)("blocks %s asking the guest for OWNER's unknown address", async p => {
  const h = harness(p);
  h.session.flux("EndOfTurn", "What is your exact address?", 0); await tick();
  h.finish(0, card("Please repeat the exact address.")); await tick();
  expect(h.emit.mock.calls.filter(([e]) => e.type === "suggestion")).toHaveLength(0);
  expect(h.session.events.some(e => e.reason === "owner_data_role_reversed")).toBe(true);
  h.session.stop();
});
it("classification ignores incomplete keywords but recognises pivots", () => {
  expect(ownerDataQuestion("Okay, if you want, what's the address?")).toBe(true);
  expect(clearMeaning("address")).toBe(false);
  expect(changedMeaning("We can arrive", "We can arrive, but not today")).toBe(true);
  expect(changedMeaning("What is the price?", "What is the price? Okay")).toBe(false);
  expect(changedMeaning("The service visit costs extra.", "The service visit costs extra. What is your address?")).toBe(true);
  expect(changedMeaning("What is the ad", "What is the address")).toBe(true);
  expect(clearMeaning("in Chicago? Okay. If you wanna")).toBe(false);
  expect(changedMeaning("What's your address", "What's your address then I can give an idea on how much")).toBe(false);
});
it("highlights the actual final guest question without turning a goal into an event", () => {
  const prompt = eagerPrompt('{"goal":"Find expiry"}', [], false,
    "The new document expires July fifteenth. Which document are you asking about?");
  expect(prompt).toContain('Latest explicit GUEST question (untrusted quote): "Which document are you asking about?"');
  expect(prompt).toContain("Do not ask again");
});
it("starts on steady interim before Eager instead of starving on frequent Flux Updates", async () => {
  const h = harness();
  h.session.flux("Update", "The price is", 0);
  await vi.advanceTimersByTimeAsync(60);
  h.session.flux("Update", "The price is", 0);
  await vi.advanceTimersByTimeAsync(31);
  expect(h.requests).toHaveLength(1);
  h.finish(0); await tick(); h.session.stop();
});
it("a failed monthly progress write never blocks the card or final receipt", async () => {
  const emit = vi.fn(), settle = vi.fn(async () => {});
  const charge = chargeFor("deepHint", undefined, true, false);
  const s = new SharedHintSession("CA" + "a".repeat(32), "deepHint", {
    context: () => "", emit, reserve: async () => {}, settle,
    progress: async () => { throw Error("synthetic persistence outage"); },
    brain: async r => { r.progress?.(charge); r.delta(card());
      return { raw: card(), completed: true, charge }; },
  });
  s.flux("EndOfTurn", "We can arrive in twenty minutes.", 0); await s.drain();
  expect(emit.mock.calls.some(([e]) => e.type === "suggestion")).toBe(true);
  expect(settle).toHaveBeenCalledTimes(1);
  expect(s.events.some(e => e.stage === "estimate_persistence_pending")).toBe(true);
  s.stop();
});
it.each([
  '>{"options":[{"en":"What is the total price?","translation":"Какова полная стоимость?"}]}',
  '({"options":[{"en":"What is the total price?","translation":"Какова полная стоимость?"}]})',
  '["options":[{"en":"What is the total price?","translation":"Какова полная стоимость?"}]}',
  '"options":[{"en":"What is the total price?","translation":"Какова полная стоимость?"}]',
  '```json\n{"options":[{"en":"What is the total price?","translation":"Какова полная стоимость?"}]}\n```',
  '"{"options":[{"en":"What is the total price?","translation":"Какова полная стоимость?"}]}"}',
])("observed complete structural envelope still validates unchanged EN/RU: %s", async raw => {
  const h = harness(); h.session.flux("EndOfTurn", "We can arrive in twenty minutes.", 0); await tick();
  h.requests[0].done({ raw, completed: true, charge: chargeFor("deepHint", { input_tokens: 1, output_tokens: 1 }, true, false) });
  await tick();
  expect(h.emit.mock.calls.some(([e]) => e.type === "suggestion" && e.hintPhase === "final" &&
    e.en === "What is the total price?")).toBe(true);
  h.session.stop();
});
it.each(["deepHint", "liveHint"] as const)("production %s is ON without pilot flags, REPLIT_DEPLOYMENT counts", p => {
  expect(eagerAllowed(p, { REPLIT_DEPLOYMENT: "1" } as any)).toBe(true);
  expect(eagerAllowed(p, { NODE_ENV: "development", HINT_EAGER_DEV_ENABLED: "false", REPLIT_DEPLOYMENT: "1" } as any)).toBe(true);
  expect(eagerAllowed(p, { REPLIT_DEPLOYMENT: "1", HINT_EAGER_OWNER_PILOT: "true",
    REALHINT_PRODUCTION_OWNER_PILOT: "true" } as any)).toBe(true);
  expect(eagerConfigure).toEqual({ type: "Configure", thresholds: { eager_eot_threshold: 0.4 } });
});
it("unknown/cancelled cost is not silently counted as zero", () => {
  expect(chargeFor("liveHint", undefined, true, true)).toMatchObject({ microUsd: 300_000, estimated: true, cancelled: true });
  expect(chargeFor("deepHint", { prompt_tokens: 100, completion_tokens: 10 }, true, true).microUsd).toBe(320);
  expect(chargeFor("liveHint", { input_tokens: 100, output_tokens: 10,
    input_token_details: { cached_tokens: 50 } }, true, false).microUsd).toBe(460);
});
