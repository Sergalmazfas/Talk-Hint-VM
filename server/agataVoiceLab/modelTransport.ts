import OpenAI from "openai";
import { AsyncLocalStorage } from "node:async_hooks";
import { createHash } from "node:crypto";
import { prepareCandidate, DEFAULT_SWITCHES } from "./candidate";
import type { LiveTurn } from "../../shared/agataVoiceLive";

export type ModelScope = {
  turn: LiveTurn; text: string; previousUserTurns: number; pendingCard: boolean;
  mark: (point: "T2" | "T3") => void;
  changed: () => void;
};
export const modelScope = new AsyncLocalStorage<ModelScope>();
/**
 * Only the isolated compiled module sees this constructor. No mutation of
 * OpenAI globals or the production provider. Caller must already have admitted
 * a paid round through the unchanged provider's durable meter.
 */
export class LabOpenAI {
  responses: { create: (body: any, options: any) => { withResponse: () => Promise<any> } };
  constructor(options: any) {
    const client = new OpenAI({ ...options, maxRetries: 0 });
    this.responses = { create: (original: any, requestOptions: any) => ({
      withResponse: async () => {
        const scope = modelScope.getStore();
        if (!scope) throw Error("AGATA_LAB_MODEL_SCOPE_REQUIRED");
        const prepared = prepareCandidate({
          variant: scope.turn.variant, switches: DEFAULT_SWITCHES, text: scope.text,
          previousUserTurns: scope.previousUserTurns, pendingCard: scope.pendingCard,
          instructions: original.instructions, tools: original.tools,
          // No public supported minimum verified for this exact model. Keep low.
          supportedEfforts: [],
        });
        const body = { ...original, instructions: prepared.instructions, tools: prepared.tools,
          reasoning: { effort: prepared.effort } };
        if (scope.turn.variant === "A" && JSON.stringify(body) !== JSON.stringify(original))
          throw Error("AGATA_LAB_BASELINE_REQUEST_CHANGED");
        if (body.model !== "gpt-6-sol" || body.max_output_tokens !== 6000 || body.store !== false ||
          requestOptions.signal?.aborted) throw Error("AGATA_LAB_MODEL_CONTRACT_REJECTED");
        scope.turn.tools.push({ names: body.tools.map((t: any) => t.name),
          bytes: Buffer.byteLength(JSON.stringify(body.tools)),
          route: prepared.evidence.route,
          instructionsHash: createHash("sha256").update(body.instructions).digest("hex"),
          instructionCharacters: body.instructions.length, effort: body.reasoning.effort });
        if (scope.turn.tools.length > 10) throw Error("AGATA_LAB_ROUND_LIMIT");
        scope.mark("T2"); scope.changed();
        const result = await client.responses.create(body, requestOptions).withResponse();
        const source = result.data as unknown as AsyncIterable<any>;
        return { ...result, data: (async function* () {
          for await (const event of source) {
            if (event.type === "response.output_text.delta" && event.delta?.trim()) scope.mark("T3");
            yield event;
          }
        })() };
      },
    }) };
  }
}
