import { z } from "zod";
import { createHash } from "node:crypto";
import { COMPACT_VOICE_INSTRUCTIONS, needsTextBrain, VOICE_READ_TOOLS } from "./voiceInstructions";

export const candidateSwitches = z.object({
  firstPhrase: z.boolean(), simpleReasoning: z.boolean(),
  compactInstructions: z.boolean(), retellTuning: z.boolean(),
}).strict();
export type CandidateSwitches = z.infer<typeof candidateSwitches>;
export const DEFAULT_SWITCHES: CandidateSwitches = {
  firstPhrase: true, simpleReasoning: true, compactInstructions: true, retellTuning: true,
};
const sum = (value: unknown) => createHash("sha256").update(JSON.stringify(value)).digest("hex");

/** Deliberately tiny whitelist, not a classifier model. Context-free greetings only. */
export function isSimpleGreeting(text: string, hasPendingCard: boolean, previousUserTurns: number) {
  if (hasPendingCard || previousUserTurns > 0) return false;
  return /^(привет|здравствуй(?:те)?|добрый (?:день|вечер)|hello|hi|hola|buenos días|buenas tardes)[!.? ]*$/i.test(text.trim());
}

/**
 * Pure candidate preparation, not hooked into the working provider. No effort
 * below low is authorized until supported by metadata/contract for gpt-6-sol.
 */
export function prepareCandidate(input: {
  variant: "A" | "B"; switches: CandidateSwitches; text: string; pendingCard: boolean;
  previousUserTurns: number; instructions: string; tools: { name: string; [key: string]: unknown }[];
  supportedEfforts: readonly string[];
}) {
  const switches = candidateSwitches.parse(input.switches);
  const greeting = isSimpleGreeting(input.text, input.pendingCard, input.previousUserTurns);
  const compact = input.variant === "B" && switches.compactInstructions;
  const textBrain = compact && needsTextBrain(input.text);
  const tools = !compact || textBrain ? [...input.tools] : greeting ? []
    : input.tools.filter(tool => VOICE_READ_TOOLS.has(tool.name));
  let effort = "low", reasoningApplied = false;
  if (input.variant === "B" && switches.simpleReasoning && greeting) {
    const minimum = ["none", "minimal"].find(e => input.supportedEfforts.includes(e));
    if (minimum) { effort = minimum; reasoningApplied = true; }
  }
  const instructions = compact && !textBrain ? COMPACT_VOICE_INSTRUCTIONS : input.instructions;
  return {
    model: "gpt-6-sol" as const, effort, reasoningApplied,
    reasoningBlocked: input.variant === "B" && switches.simpleReasoning && greeting && !reasoningApplied,
    instructions, tools,
    evidence: { instructionsHash: sum(instructions), instructionCharacters: instructions.length,
      toolsHash: sum(tools), toolNames: tools.map(t => t.name),
      toolBytes: Buffer.byteLength(JSON.stringify(tools)), greetingOnly: greeting,
      route: textBrain ? "text_brain" : compact ? "compact_voice" : "baseline" },
    changes: input.variant === "A" ? { ...DEFAULT_SWITCHES, firstPhrase: false,
      simpleReasoning: false, compactInstructions: false, retellTuning: false } : switches,
  };
}

/** A bounded ready-phrase cursor for the candidate. No timers or arbitrary debounce.
 * Callers must not feed raw tool arguments/unvalidated cards. Not wired to live audio yet.
 */
export class ReadyPhrase {
  private pending = "";
  push(delta: string, final = false): string {
    this.pending += delta;
    if (this.pending.length > 20_000) throw Error("VOICE_LAB_PHRASE_TOO_LARGE");
    if (final) { const text = this.pending; this.pending = ""; return text; }
    let end = 0;
    for (let i = 0; i < this.pending.length; i++) {
      if (!/[.!?。！？]/.test(this.pending[i])) continue;
      const before = this.pending.slice(0, i + 1), next = this.pending[i + 1];
      // Require boundary lookahead. Never split a decimal, address, common
      // abbreviation or initials; an uncertain boundary waits for more data.
      if (!next || !/\s/.test(next) || /(?:\d\.|(?:^|[\s(])(?:Mr|Mrs|Ms|Dr|St|Mt|Rd|Ave|Blvd|Sr|Sra|Srta|т|д|ул|г)\.|(?:^|[\s(])[A-ZА-Я]\.)$/i.test(before)) continue;
      if (!this.pending.slice(i + 1).trim()) continue;
      end = i + 1; break;
    }
    if (!end) return "";
    const phrase = this.pending.slice(0, end);
    this.pending = this.pending.slice(end);
    return phrase;
  }
  cancel() { this.pending = ""; }
}
