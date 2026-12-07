import { z } from "zod";

/** Server registry, not instructions copied into a voice or public MCP server. */
export const ASSISTANTS = [{
  name: "katya_card",
  description: "Prepare a review card for Katya. Read existing facts first; ask only missing essentials. NEVER dial, confirm, save memory or book.",
}, {
  name: "hint_prep",
  description: "Prepare the OWNER's Hint call: goal, target phone, address, truck, price/time/payment agreements from conversation, profile and prior Katya calls/chat. Never place a call.",
}] as const;
export const dispatchDecision = z.object({
  operation: z.enum(["dispatch_case", "case_status", "cancel_case", "conversation"]),
  assistant: z.enum(["katya_card", "hint_prep"]),
  historyQuery: z.string().max(160).optional(),
}).strict();
export type Decision = z.infer<typeof dispatchDecision>;
export const FRONT_INSTRUCTIONS = `
For work preparing a Katya call card OR the owner's own call with Hint suggestions, delegate to the client application.
The client dispatcher handles the task; you only converse and relay its verified results.
Also delegate requests to check task status or cancel it. Do not invent readiness.
Say briefly that work is in progress, then continue answering unrelated questions normally.
Only the owner's existing card/Start buttons authorize a call; you never dial or save memory.`;
export function stableCaseText(text: string) {
  if (!text.trim() || text.length > 12000) throw Error("CASE_INPUT_INVALID");
  return text;
}
