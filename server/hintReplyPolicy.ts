import { isOpeningGreeting } from "./callPlans/opening";
import type { ConfirmedPlanReplies, PlanReplyInput } from "./confirmedPlanReply";

/** Same serving gate in both response modes; never discard a carried question
 * to answer only the current short question. All misses keep the Brain route.
 */
export function selectConfirmedPlanReply(
  replies: ConfirmedPlanReplies | null,
  input: PlanReplyInput,
  gate: { wantSuggestion: boolean; carried: boolean; ownerOnly: boolean },
) {
  return gate.wantSuggestion && !gate.carried && !gate.ownerOnly ? replies?.select(input) ?? null : null;
}

/** A canned reply cannot reason about what the conversation already resolved.
 * Reject (never truncate) long/multi-sentence lines; let the same Brain decide.
 * After the owner starts speaking, questions also need that context check.
 */
export function canServeLibraryReply(input: {
  en: string; goal: string | null; guest: string; ownerHasSpoken: boolean;
}): boolean {
  const text = input.en.trim();
  return !!input.goal?.trim() && !!text && text.split(/\s+/).length <= 10 &&
    !/[.!?]\s+\S|[;\n]/.test(text) &&
    !(text.includes("?") && (input.ownerHasSpoken || isOpeningGreeting(input.guest)));
}
