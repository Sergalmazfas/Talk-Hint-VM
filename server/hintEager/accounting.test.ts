import { expect, it } from "vitest";
import { chargeFor, observe, tokens } from "./accounting";
it.each(["deepHint", "liveHint"] as const)("prices measurable cancelled %s without burning a full hold", p => {
  const o = observe("Safe stable rules.", "Guest asks price.", "What is the total");
  const c = chargeFor(p, undefined, true, true, o);
  expect(c).toMatchObject({ estimated: true, bounded: true, evidenceRank: 10 });
  expect(c.microUsd).toBeLessThan(1000); expect(c.microUsd).toBeGreaterThan(0);
  expect(c.observation!.outputTokens).toBe(tokens("What is the total"));
  expect(chargeFor(p, undefined, true, true).basis).toBe("unmeasurable_full_hold");
  expect(chargeFor(p, undefined, true, true).microUsd).toBe(300_000);
  expect(chargeFor(p, undefined, false, true, o).microUsd).toBe(0);
});
it("uses cached/write usage fields, and includes hidden output when provider knows it", () => {
  expect(chargeFor("deepHint", { input_tokens: 1200, output_tokens: 10,
    input_tokens_details: { cached_tokens: 1000, cache_write_tokens: 100 } }, true, false).microUsd).toBe(770);
  expect(chargeFor("liveHint", { input_tokens: 1000, output_tokens: 100,
    input_token_details: { cached_tokens: 500 }, output_token_details: { reasoning_tokens: 95 } }, true, true)
    .microUsd).toBe(4600);
});
