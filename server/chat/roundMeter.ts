import { ChatError } from "./contracts";
import type { ModelFailure } from "./modelFailure";

// Frozen conservative pricing for the unchanged gpt-6-sol Standard model:
// input/cache-write $2.50/M (cache discounts deliberately ignored), output $10/M.
// Keep below the long-context pricing threshold. A later model needs a new quote.
export const MAX_METERED_BODY_BYTES = 120_000;
export type RoundQuote = { reserveMicro: number; inputTokenBound: number; outputTokenBound: number; model: string };
export interface ChatRoundMeter {
  reserve(quote: RoundQuote): Promise<string>;
  settle(id: string, receipt?: { usage?: unknown; requestId?: string; responseState?: string; failure?: ModelFailure }): Promise<void>;
}
export function validRoundQuote(q:RoundQuote) {
  return q.model==="gpt-6-sol"&&Number.isSafeInteger(q.inputTokenBound)&&q.inputTokenBound>=4096&&
    q.inputTokenBound<=MAX_METERED_BODY_BYTES+4096&&q.outputTokenBound===6000&&
    q.reserveMicro===Math.ceil(q.inputTokenBound*2.5+6000*10);
}
export function quoteModelRound(body: any): RoundQuote {
  if(body.model!=="gpt-6-sol"||body.max_output_tokens!==6000||
    (body.service_tier!==undefined&&body.service_tier!=="default"))
    throw new ChatError("AGATA_UNPRICED_MODEL",503);
  if(body.input.some((m:any)=>Array.isArray(m.content)&&m.content.some((c:any)=>c.type!=="input_text")))
    throw new ChatError("AGATA_METER_MEDIA_UNSUPPORTED",422);
  const bytes=Buffer.byteLength(JSON.stringify(body),"utf8");
  if(bytes>MAX_METERED_BODY_BYTES)throw new ChatError("AGATA_MODEL_CONTEXT_TOO_LARGE",422);
  const inputTokenBound=bytes+4096; // byte upper bound plus protocol allowance
  return {model:body.model,inputTokenBound,outputTokenBound:6000,
    reserveMicro:Math.ceil(inputTokenBound*2.5+6000*10)};
}
export function meteredUsageMicro(usage:any): number | null {
  if(!Number.isSafeInteger(usage?.input_tokens)||usage.input_tokens<0||
    !Number.isSafeInteger(usage?.output_tokens)||usage.output_tokens<0)return null;
  return Math.ceil(usage.input_tokens*2.5+usage.output_tokens*10);
}
