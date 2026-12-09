import { describe, expect, it } from "vitest";
import { SharedHintSession } from "./controller";
import { katHintCard } from "./card";
import { chargeFor } from "./accounting";
import { katHintPrompt, models } from "./policy";
import type { Brain } from "./brains";

describe("KatHint integration in SharedHintSession", () => {
  it("parses KatHint single and dual (main + alt) cards up to 20 words and rejects secrets/overlong", () => {
    const single = katHintCard(JSON.stringify({
      en: "It's mobile data, not the Mint app. Internet doesn't work on my Samsung S25, but calls do.",
      translation: "Проблема с мобильным интернетом, а не с приложением Mint.",
      alt: null,
    }));
    expect(single.options).toHaveLength(1);
    expect(single.options[0].en).toContain("Samsung S25");

    const dual = katHintCard(JSON.stringify({
      en: "Yes, please walk me through changing the network mode on my Samsung S25.",
      translation: "Да, проведите по шагам смены режима сети.",
      alt: {
        en: "Could you check my line from your side first before changing phone settings?",
        translation: "Можете сначала проверить линию с вашей стороны?",
      },
    }));
    expect(dual.options).toHaveLength(2);

    // >20 words rejected
    expect(() => katHintCard(JSON.stringify({
      en: Array(21).fill("word").join(" "),
      translation: "Слишком длинная фраза.",
      alt: null,
    }))).toThrow();

    // secret gap rejected
    expect(() => katHintCard(JSON.stringify({
      en: "My code is [activation code].",
      translation: "Мой код [код активации].",
      alt: null,
    }))).toThrow();
  });

  it("delivers KatHint card with full conversation & corridor and settles voiceMonthly charge", async () => {
    const frames: any[] = [];
    const settled: any[] = [];
    let capturedSystem = "";
    const fakeKatBrain: Brain = async r => {
      capturedSystem = r.system;
      const raw = JSON.stringify({
        en: "It's mobile data, not the Mint app. Calls work, only internet is down.",
        translation: "Это мобильный интернет, а не приложение Mint. Звонки работают.",
        alt: {
          en: "Can you check my mobile data line first?",
          translation: "Можете сначала проверить линию мобильного интернета?",
        },
      });
      r.delta(raw);
      return { raw, completed: true, charge: chargeFor("katHint", { input_tokens: 1200, output_tokens: 80 }, true, false) };
    };

    const longHistory = Array.from({ length: 30 }, (_, i) => ({
      speaker: i % 2 === 0 ? "Guest" : "Owner",
      text: `Turn ${i + 1} content`,
    }));
    const session = new SharedHintSession("CA" + "a".repeat(32), "katHint", {
      context: () => JSON.stringify({
        goal: "Restore mobile data on Samsung S25",
        ownerContext: "Owner phone: 954-218-7485",
        plan: { goal: "Restore mobile data", taskFrame: { ownerBoundary: { mode: "within_corridor" } } },
        conversation: longHistory,
      }),
      emit: f => frames.push(f),
      reserve: async () => {},
      settle: async (_id, c) => { settled.push(c); },
      brain: fakeKatBrain,
    });

    session.flux("EndOfTurn", "Are you seeing an error in the Mint app?", 1);
    await session.drain();

    // Full conversation preserved (Turn 1 is present, not sliced to -24)
    expect(capturedSystem).toContain("Turn 1 content");
    expect(capturedSystem).toContain("Turn 30 content");
    expect(capturedSystem).toContain("within_corridor");

    const finalFrame = frames.filter(f => f.type === "suggestion" && f.hintPhase === "final").at(-1);
    expect(finalFrame).toBeTruthy();
    expect(finalFrame.provider).toBe("katHint");
    expect(finalFrame.model).toBe(models.katHint);
    expect(finalFrame.hintType).toBe("choice");
    expect(finalFrame.options).toHaveLength(2);
    expect(settled[0].model).toBe("gpt-6-sol");
    expect(settled[0].microUsd).toBeGreaterThan(0);
  });

  it("falls back to DeepHint when KatHint fails", async () => {
    const frames: any[] = [];
    const failingKatBrain: Brain = async () => ({
      raw: "",
      completed: false,
      error: "KATHINT_HTTP_503",
      charge: chargeFor("katHint", undefined, true, false),
    });
    const okDeepBrain: Brain = async r => {
      const raw = JSON.stringify({ options: [{ en: "My mobile data isn't working.", translation: "Мобильный интернет не работает." }] });
      r.delta(raw);
      return { raw, completed: true, charge: chargeFor("deepHint", { input_tokens: 500, output_tokens: 30 }, true, false) };
    };

    const session = new SharedHintSession("CA" + "b".repeat(32), "katHint", {
      context: () => JSON.stringify({ goal: "Restore mobile data", conversation: [{ speaker: "Guest", text: "How can I help?" }] }),
      emit: f => frames.push(f),
      reserve: async () => {},
      settle: async () => {},
      brain: failingKatBrain,
      fallbackBrain: okDeepBrain,
    });

    session.flux("EndOfTurn", "How can I help you today?", 1);
    await session.drain();

    expect(session.events.some(e => e.stage === "fallback_started" && e.provider === "deepHint")).toBe(true);
    const finalFrame = frames.filter(f => f.type === "suggestion" && f.hintPhase === "final").at(-1);
    expect(finalFrame).toBeTruthy();
    expect(finalFrame.provider).toBe("deepHint");
    expect(finalFrame.model).toBe(models.deepHint);
    expect(finalFrame.en).toBe("My mobile data isn't working.");
  });

  it("katHintPrompt keeps full conversation without truncating to 24 turns", () => {
    const conv = Array.from({ length: 30 }, (_, i) => ({ speaker: "Guest", text: `Line ${i + 1}` }));
    const p = katHintPrompt(JSON.stringify({ goal: "Test", conversation: conv }), [], false, "Line 30");
    expect(p).toContain("Guest: Line 1");
    expect(p).toContain("Guest: Line 30");
  });
});
