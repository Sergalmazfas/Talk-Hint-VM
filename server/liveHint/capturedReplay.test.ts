import { readFileSync } from "node:fs";
import { expect, it } from "vitest";
import { parseHintCard } from "./policy";

// Captured PAID API responses, synthetic inputs. No network, fixture fabrication
// or model generation here. The report distinguishes before/after and phone=null.
const evidence = JSON.parse(readFileSync("docs/livehint-diagnosis-data.json", "utf8"));
it.each(evidence.baseline)("spoken native baseline $fixture is NOT a bilingual card", (row: any) => {
  expect(row.rawOldPaidResponseAvailable).toBe(false);
  expect(row.audioChunks).toBeGreaterThan(0);
  expect(() => parseHintCard(row.rawText)).toThrow();
});
it.each(evidence.comparison.filter((r: any) => r.variant === "realtime-text"))
  ("raw text envelope $fixture normalizes without changing EN/RU content", (row: any) => {
    expect(() => JSON.parse(row.rawText)).toThrow();
    expect(parseHintCard(row.rawText)).toEqual(row.cardAfterFinalNormalizer);
    expect(row.actualCardsInOriginalComparison).toBe(0);
    expect(row.replayPacketEndToReadyMs).toBeGreaterThan(0);
  });
it.each(evidence.final)("final paid card $fixture matches its original text-only response", (row: any) => {
  expect(parseHintCard(row.rawText).options[0]).toEqual({ en: row.en, translation: row.translation });
  expect(row.actualUiFrame.type).toBe("suggestion");
  expect(row.model).toBe("gpt-realtime-2.1");
  expect(row.words).toBeLessThanOrEqual(6);
  expect(row.phoneLatencyMs).toBeNull();
});
it("does not disguise the two role errors in initial comparison as accepted quality", () => {
  expect(evidence.comparison.filter((r: any) => r.qualityAtComparison === "wrong_owner_guest_role")
    .map((r: any) => r.fixture)).toEqual([1, 8]);
});
it("A/B used identical prompts per fixture, not different model instructions", () => {
  for (let fixture = 1; fixture <= 9; fixture++) {
    const a = evidence.comparison.find((r: any) => r.fixture === fixture && r.variant === "live-transcript");
    const b = evidence.comparison.find((r: any) => r.fixture === fixture && r.variant === "realtime-text");
    expect(a.promptHash).toHaveLength(64);
    expect(a.promptHash).toBe(b.promptHash);
  }
});
it("uncertain year is absent, and unknown owner address is checked rather than invented", () => {
  expect(evidence.final.find((r: any) => r.fixture === 4).en).not.toMatch(/2026/);
  for (const i of [1, 8]) expect(evidence.final.find((r: any) => r.fixture === i).en).toMatch(/check/i);
});
