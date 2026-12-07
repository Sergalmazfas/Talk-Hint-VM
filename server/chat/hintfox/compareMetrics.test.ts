import { describe, expect, it } from "vitest";
import { completedAfterInput, firstVoicedSample, realtimeCost, speechEndEstimate, wordErrors } from "../../../scripts/hintfox-compare-metrics";
describe("HintFox comparison accounting and audible PCM boundary", () => {
  it("never ends the pause fixture on a cancelled first-part reply", () => {
    expect(completedAfterInput("cancelled", 2245, 3553)).toBe(false);
    expect(completedAfterInput("completed", 2245, 3553)).toBe(false);
    expect(completedAfterInput("completed", 4500, 3553)).toBe(true);
  });
  it("does not count silent audio deltas as sound", () => {
    expect(firstVoicedSample(Buffer.alloc(960))).toBeNull();
    const b = Buffer.alloc(1920); for (let j = 960; j < b.length; j += 2) b.writeInt16LE(3000, j);
    expect(firstVoicedSample(b)).toBe(480);
    expect(speechEndEstimate(b)).toBe(960);
  });
  it("counts word edits without punctuation/case and keeps foreign words", () => {
    expect(wordErrors("My Freightliner, документ", "my Freightliner. Документ")).toEqual({ errors: 0, referenceWords: 3 });
    expect(wordErrors("Я хочу уточнить", "Young Yacht Club")).toEqual({ errors: 3, referenceWords: 3 });
  });
  it("prices real modalities, not total tokens at a single tariff", () => {
    expect(realtimeCost({ input_tokens: 15, output_tokens: 7,
      input_token_details: { text_tokens: 5, audio_tokens: 10 },
      output_token_details: { text_tokens: 3, audio_tokens: 4 } })).toBeCloseTo(.000668);
    expect(realtimeCost({ input_tokens: 15 })).toBeNull();
    expect(realtimeCost({ input_tokens: 15, output_tokens: 7,
      input_token_details: { text_tokens: 5, audio_tokens: 10, cached_tokens_details: { text_tokens: 999 } },
      output_token_details: { text_tokens: 3, audio_tokens: 4 } })).toBeNull();
  });
});
