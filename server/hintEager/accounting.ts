import { Tiktoken } from "js-tiktoken/lite";
import ranks from "js-tiktoken/ranks/o200k_base";
import type { Charge } from "./budget";
import type { HintProvider } from "../liveHint/policy";
import { EAGER_HOLD, models } from "./policy";

const encoding = new Tiktoken(ranks);
export const tokens = (text: string) => encoding.encode(text, [], []).length;
export type Observation = { promptTokens: number; outputTokens: number; tokenizer: "o200k_base";
  framingTokens: number; promptBytes: number; outputBytes: number;
  hiddenOutput: "not_observable_without_usage"; submitted: boolean };
/** Local content tokens are deterministic; provider framing/hidden reasoning are
 * NOT known locally. Never describe a missing-usage estimate as an invoice. */
export function observe(system: string, text: string, output = ""): Observation {
  return { promptTokens: tokens(system) + tokens(text) + 12, outputTokens: tokens(output),
    tokenizer: "o200k_base", framingTokens: 12, promptBytes: Buffer.byteLength(system + text),
    outputBytes: Buffer.byteLength(output),
    hiddenOutput: "not_observable_without_usage", submitted: true };
}
export function chargeFor(provider: HintProvider, usage: any, attempted: boolean, cancelled: boolean,
  observation?: Observation): Charge {
  const input = usage?.input_tokens ?? usage?.prompt_tokens;
  const output = usage?.output_tokens ?? usage?.completion_tokens;
  const details = usage?.input_token_details ?? usage?.input_tokens_details ?? usage?.prompt_tokens_details;
  const cached = details?.cached_tokens ?? 0, written = details?.cache_write_tokens ?? 0;
  const valid = (n: any) => Number.isSafeInteger(n) && n >= 0;
  const known = valid(input) && valid(output) && valid(cached) && valid(written) && cached + written <= input;
  const measured = observation && valid(observation.promptTokens) && valid(observation.outputTokens);
  const base = provider === "deepHint" ? 2 : provider === "katHint" ? 2.5 : 4;
  const outRate = provider === "deepHint" ? 12 : provider === "katHint" ? 15 : 24;
  const cacheRate = provider === "deepHint" ? 0.2 : provider === "katHint" ? 0.625 : 0.4;
  const local = measured ? Math.ceil(observation.promptTokens *
    (provider === "deepHint" && observation.promptTokens >= 1024 ? 2.5 : base) + observation.outputTokens * outRate) : EAGER_HOLD;
  return { model: models[provider], cancelled, usage, observation,
    evidenceRank: !attempted || known ? 20 : measured ? 10 : 0,
    basis: !attempted ? "not_sent" : known ? "provider_usage_frozen_tariff"
      : measured ? "observed_wire_tokens_estimate_not_invoice" : "unmeasurable_full_hold",
    estimated: attempted && !known, bounded: attempted && !known && !!measured,
    // Dev spending safety is distinct from the monthly estimate. Missing usage
    // can hide generated/reasoning tokens; retain a byte-bound + full512 output.
    testCeilingMicroUsd: attempted && !known && measured
      ? Math.ceil((observation.promptBytes + 2048) * (provider === "deepHint" ? 2.5 : base) + 512 * outRate) : undefined,
    microUsd: !attempted ? 0 : known ? Math.ceil((input - cached) * base +
      (provider === "deepHint" ? written * 0.5 : 0) + cached * cacheRate +
      output * outRate) : local };
}
