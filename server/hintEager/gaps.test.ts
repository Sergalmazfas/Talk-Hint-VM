import { expect, it } from "vitest";
import { parseHintCard, validHintEnglish } from "../liveHint/policy";
import { SharedHintSession } from "./controller";
import { eagerPrompt, legacyEagerPrompt, ownerDataQuestion, unansweredGuestBoundary } from "./policy";
import type { Brain } from "./brains";

it.each(["My ZIP code is [your ZIP].", "It started [when?].",
  "I [opened it / haven't yet].", "It's [working / not working].",
  "It's 202-555-0147."])("accepts a complete six-word-or-shorter reply: %s", en => {
  expect(parseHintCard(JSON.stringify({ options: [{ en, translation: "Ответ владельца." }] })).options[0].en).toBe(en);
});
it.each(["My ZIP is [", "My ZIP is []", "My ZIP is [[ZIP]]", "My ZIP is [ZIP",
  "My ZIP is ZIP]", "My ZIP is {ZIP}", "I need [more than six words here].",
  "Мой номер [phone]", "My PIN is [PIN].", "It's [your password].",
  "Use [verification code]."])("rejects malformed/overlong/credential gap: %s", en => {
  expect(validHintEnglish(en)).toBe(false);
});
it("shared and fallback prompts require gaps for unknown, facts for known, never guest-owned owner data", () => {
  for (const prompt of [eagerPrompt("", [], false, "What is your ZIP code?"),
    legacyEagerPrompt("", [], false, "What is your ZIP code?")]) {
    expect(prompt).toContain("My ZIP code is [your ZIP]");
    expect(prompt).toContain("BEFORE this guest turn");
    expect(prompt.toLowerCase()).toContain("passwords");
  }
  expect(ownerDataQuestion("What is your ZIP code?")).toBe(true);
});
it.each(["deepHint", "liveHint"] as const)("streams %s only complete gaps; question inside gap isn't role reversal", async provider => {
  const emitted: any[] = [];
  const brain: Brain = async request => {
    request.delta('{"options":[{"en":"My ZIP code is [your');
    expect(emitted.filter(e => e.type === "suggestion").some(e => e.en.includes("["))).toBe(false);
    request.delta(' ZIP?].","translation":"Мой почтовый индекс: [ваш индекс]."}]}');
    return { raw: '{"options":[{"en":"My ZIP code is [your ZIP?].","translation":"Мой почтовый индекс: [ваш индекс]."}]}',
      completed: true, charge: { microUsd: 1, model: "test", estimated: false, cancelled: false } };
  };
  const session = new SharedHintSession("CA" + "a".repeat(32), provider, {
    context: () => "{}", brain, emit: e => emitted.push(e),
    reserve: async () => {}, settle: async () => {},
  });
  session.flux("EndOfTurn", "What is your ZIP code?", 0);
  await session.drain();
  expect(emitted.some(e => e.type === "suggestion" && e.hintPhase === "final" &&
    e.en === "My ZIP code is [your ZIP?].")).toBe(true);
  session.stop(); await session.drain();
});
it("marks unanswered guest fragments without promoting the old owner yes or guest confirmation", () => {
  const context = JSON.stringify({ conversation: [
    { speaker: "Owner", text: "Yes, calls work." },
    { speaker: "Guest", text: "Is the app not loading?" },
    { speaker: "Guest", text: "Or is there an error?" },
  ] });
  expect(unansweredGuestBoundary(context)).toContain("2 consecutive GUEST");
  expect(eagerPrompt(context, [], false)).toContain("NO owner answer between them");
  expect(unansweredGuestBoundary(JSON.stringify({ conversation: [
    { speaker: "Guest", text: "Open Connections." }, { speaker: "Owner", text: "I opened it." },
  ] }))).toBe("");
  expect(unansweredGuestBoundary("not JSON")).toBe("");
});
