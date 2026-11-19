import { expect, it } from "vitest";
import { pairUniqueMeasurements } from "../../client/src/lib/agata-voice-live-pairing";
import { uniqueSpeechMeasurements } from "../../client/src/lib/agata-voice-live-pairing";
import type { SignalEvent } from "../../client/src/lib/agata-voice-measurement";
const signal = (kind: "speech_end" | "output_start", atMs: number, epoch = 1, inputDuringOutput = false): SignalEvent =>
  ({ kind, atMs, epoch, samplingUncertaintyMs: 25, ...(kind === "speech_end" ? { inputDuringOutput } : {}) });
const anchor = (n: number) => ({ turn: `turn_${n}`, responseId: n, epoch: n, receivedAtMs: n * 3000,
  localEpoch: 1, sessionStartedAtMs: 0, previousAnchorReceivedAtMs: n === 1 ? undefined : (n - 1) * 3000,
  nextAnchorReceivedAtMs: n === 3 ? undefined : (n + 1) * 3000 });
it("keeps a unique T0 when no T5 was observed, without fabricating playback", () => {
  expect(uniqueSpeechMeasurements([anchor(1)], [signal("speech_end", 2900)])).toMatchObject([{ point: "T0", milliseconds: 2900 }]);
  expect(uniqueSpeechMeasurements([anchor(1)], [signal("speech_end", 2800), signal("speech_end", 2900)])).toEqual([]);
});
it("measures three sequential turns without reusing a signal or comparing server and client clocks", () => {
  const turns = [anchor(1), anchor(2), anchor(3)];
  const samples = [signal("speech_end", 2900), signal("output_start", 3500),
    signal("speech_end", 5900), signal("output_start", 6500), signal("speech_end", 8900), signal("output_start", 9500)];
  const pairs = pairUniqueMeasurements(turns, samples);
  expect(pairs).toHaveLength(3);
  expect(pairs.map(p => p.marks[0].turn)).toEqual(["turn_1", "turn_2", "turn_3"]);
  expect(new Set(pairs.flatMap(p => p.marks.map(m => m.milliseconds))).size).toBe(6);
});
it("drops echo, cross-epoch pairs, and multiple ambiguous speech ends", () => {
  expect(pairUniqueMeasurements([anchor(1)], [signal("speech_end", 2900, 1, true), signal("output_start", 3500)])).toEqual([]);
  expect(pairUniqueMeasurements([anchor(1)], [signal("speech_end", 2900), signal("output_start", 3500, 2)])).toEqual([]);
  expect(pairUniqueMeasurements([anchor(1)], [signal("speech_end", 2800), signal("speech_end", 2900), signal("output_start", 3500)])).toEqual([]);
});
it("accepts a unique slightly delayed anchor but rejects old output", () => {
  expect(pairUniqueMeasurements([anchor(1)], [signal("speech_end", 2700), signal("output_start", 2900)])).toHaveLength(1);
  expect(pairUniqueMeasurements([anchor(1)], [signal("speech_end", 2600), signal("output_start", 2700)])).toHaveLength(0);
});
