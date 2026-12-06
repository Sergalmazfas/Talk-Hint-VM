import { expect, it } from "vitest";
import { hintUsageSnapshots } from "./usage";
import { computeHintUsage } from "../hintUsage";

it("counts one card instead of five revisions and does not attribute use before full EN", () => {
  const events = [
    { stage: "card_sent", attemptId: "a", utteranceId: 1, at: 10, text: "What is" },
    { stage: "card_sent", attemptId: "a", utteranceId: 1, at: 20, text: "What is the" },
    { stage: "card_sent", attemptId: "a", utteranceId: 1, at: 30, text: "What is the total price?", englishComplete: true },
    { stage: "card_sent", attemptId: "a", utteranceId: 1, at: 35, text: "What is the total price?", englishComplete: true, phase: "final" },
    { stage: "card_sent", attemptId: "b", utteranceId: 1, at: 50, text: "Let me" },
  ];
  const snapshots = hintUsageSnapshots(events);
  expect(snapshots).toHaveLength(2);
  expect(snapshots[0]).toMatchObject({ hintId: "a", englishComplete: true });
  expect(computeHintUsage(snapshots, [{ ts: 15, text: "What is the total price?" }]))
    .toMatchObject({ delivered: 2, usedFull: 0, unknown: 1 });
  expect(computeHintUsage(snapshots, [{ ts: 32, text: "What is the total price?" }]).usedFull).toBe(1);
});
