import { createHash } from "node:crypto";
import { z } from "zod";
import type { StateStore } from "./store";
import { AnthropicCrewProvider, CrewProviderError, CREW_SYSTEM, type CrewProvider, type CrewHttp } from "./anthropic";
import { HINT_AGENTS } from "./hintPilot";
import { secretaryReserve, secretarySettle, secretaryHash } from "./secretaryReview";
import { monthlyOnly, chargeUnknown } from "./sharedMonthlyBudget";

/** Only the two explicitly approved receivers. Other models remain untouched. */
export const RECEIVER_AGENTS = {
  gleb: { ...HINT_AGENTS[0], agentId: "secretary-intake" },
  pasha: HINT_AGENTS[0],
} as const;
export type TeamStageRecord = {
  unknownCharged?: number;
  status: "running" | "done" | "unknown" | "invalid"; hash: string; mode: "secretary" | "hint";
  stage: "intake" | "letter";
  role: "gleb" | "pasha"; day: string; month: string; at: string; epoch: number;
  model: string; reserve: number; cost?: number; text?: string;
  usage?: { input_tokens: number; output_tokens: number }; note?: string;
  http?: CrewHttp; category?: string;
};
export type StageResult = { output: any | null; rawOutput?: any | null; note: string | null; record: TeamStageRecord | null };
const digest = (s: string) => createHash("sha256").update(s).digest("hex");
/** Durable reservation BEFORE provider call. Unknown never retried or released.
 * Uses the existing company daily budget and Secretary monthly budget.
 * No tools, mail, phone APIs, role activation or production writes from Dev. */
export async function runTeamStage(options: {
  store: StateStore; environment: string; owner: string; sourceOwner: string;
  callId: string; mode: "secretary" | "hint"; stage: "intake" | "letter";
  input: string; schema: unknown; validator: z.ZodTypeAny; signal?: AbortSignal;
  provider?: CrewProvider; now?: () => Date;
}): Promise<StageResult> {
  const o = options, now = o.now ?? (() => new Date());
  if (o.environment !== "production" || !o.owner || o.sourceOwner !== o.owner)
    return { output: null, note: "TEAM_STAGE_OWNER_OR_ENVIRONMENT_REJECTED", record: null };
  if (Buffer.byteLength(o.input) > 128000)
    return { output: null, note: "TEAM_STAGE_SOURCE_TOO_LARGE", record: null };
  const role = o.mode === "secretary" ? "gleb" : "pasha", agent = RECEIVER_AGENTS[role];
  const key = digest(JSON.stringify([o.owner, o.callId, o.mode, o.stage]));
  let parsedInput: unknown;
  try { parsedInput = JSON.parse(o.input); } catch { parsedInput = o.input; }
  const hash = secretaryHash(parsedInput), maxTokens = 2400;
  const reserve = (Buffer.byteLength(o.input + CREW_SYSTEM + JSON.stringify(o.schema)) + 4096) *
    agent.inputMicroUsdPerToken + maxTokens * agent.outputMicroUsdPerToken;
  const claim = await o.store.change(s => {
    const saved = s.postCallStages?.[key];
    if (saved) return { fresh: false, record: structuredClone(saved),
      note: saved.hash === hash ? null : "TEAM_STAGE_SOURCE_CHANGED" };
    const sharedMonthly = o.mode === "secretary" && monthlyOnly(s);
    if (!s.control.enabled || (!sharedMonthly && !s.control.dailyLimitMicroUsd) || s.control.testSeriesId ||
        o.mode === "secretary" && (s.secretarySettings?.ownerId !== o.owner || !s.secretarySettings.enabled) ||
        o.signal?.aborted)
      return { fresh: false, record: null, note: "TEAM_STAGE_DISABLED_OR_OWNER_UNBOUND" };
    const at = now().toISOString(), day = at.slice(0, 10), month = at.slice(0, 7);
    const budget = s.budget[day] ??= { spent: 0, reserved: 0 };
    if ((!sharedMonthly && budget.spent + budget.reserved + reserve > s.control.dailyLimitMicroUsd) ||
        o.mode === "secretary" && !secretaryReserve(s, reserve, month, at))
      return { fresh: false, record: null, note: "TEAM_STAGE_BUDGET_BLOCKED" };
    budget.reserved += reserve;
    const record: TeamStageRecord = { status: "running", hash, mode: o.mode, stage: o.stage, role,
      day, month, at, epoch: s.control.epoch, model: agent.modelId, reserve };
    (s.postCallStages ??= {})[key] = record;
    return { fresh: true, record: structuredClone(record), note: null };
  });
  if (!claim.record) return { output: null, note: claim.note, record: null };
  if (!claim.fresh) {
    let output = null;
    if (!claim.note && claim.record.status === "done") {
      try { output = o.validator.parse(JSON.parse(claim.record.text!)); } catch { /* Not accepted. */ }
    }
    return { output, note: claim.note ?? (output ? null : `TEAM_STAGE_${claim.record.status.toUpperCase()}_NO_RETRY`),
      record: claim.record };
  }
  const controller = new AbortController();
  const abort = () => controller.abort();
  o.signal?.addEventListener("abort", abort, { once: true });
  const timer = setTimeout(abort, 120000);
  let busy = false;
  const monitor = setInterval(async () => {
    if (busy) return;
    busy = true;
    try {
      const s = await o.store.read();
      if (!s.control.enabled || s.control.epoch !== claim.record!.epoch ||
          o.mode === "secretary" && (s.secretarySettings?.ownerId !== o.owner || !s.secretarySettings.enabled)) abort();
    } catch { abort(); } finally { busy = false; }
  }, 1000);
  try {
    if (o.signal?.aborted) abort();
    const result = await (o.provider ?? new AnthropicCrewProvider()).message(
      agent.modelId, o.input, maxTokens, controller.signal, { schema: o.schema });
    const cost = result.usage.input_tokens * agent.inputMicroUsdPerToken +
      result.usage.output_tokens * agent.outputMicroUsdPerToken;
    if (!Number.isSafeInteger(result.usage.input_tokens) || result.usage.input_tokens < 0 ||
        !Number.isSafeInteger(result.usage.output_tokens) || result.usage.output_tokens < 0 ||
        !Number.isSafeInteger(cost) || cost < 0) throw Error("TEAM_USAGE_UNKNOWN");
    let output: any = null, rawOutput: any = null;
    try {
      if (result.model !== agent.modelId || result.stopReason === "max_tokens" ||
          result.stopReason === "refusal" || controller.signal.aborted) throw Error();
      rawOutput = JSON.parse(result.text);
      output = o.validator.parse(rawOutput);
    } catch { /* Retain actual raw output and cost, never silently fix model output. */ }
    const record = await o.store.change(s => {
      const r = s.postCallStages![key];
      if (r.status !== "running") { output = null; rawOutput = null; return structuredClone(r); }
      const b = s.budget[r.day]; b.reserved -= r.reserve; b.spent += cost;
      if (o.mode === "secretary") secretarySettle(s, r.month, r.reserve, cost, now().toISOString());
      const stillAuthorized = s.control.enabled && s.control.epoch === r.epoch &&
        (o.mode !== "secretary" || s.secretarySettings?.ownerId === o.owner && s.secretarySettings.enabled);
      if (!stillAuthorized) { output = null; rawOutput = null; }
      Object.assign(r, { status: output ? "done" : "invalid", cost, usage: result.usage, text: result.text,
        note: output ? undefined : "TEAM_STAGE_OUTPUT_OR_AUTHORIZATION_NOT_CONFIRMED" });
      return structuredClone(r);
    });
    return { output, rawOutput, record, note: output ? null : record.note! };
  } catch (error) {
    const record = await o.store.change(s => {
      const r = s.postCallStages![key]; r.status = "unknown"; r.note = "TEAM_STAGE_UNKNOWN_NO_RETRY";
      if (o.mode === "secretary") chargeUnknown(s, r, true);
      if (error instanceof CrewProviderError) { r.http = error.http; r.category = error.category; }
      return structuredClone(r);
    });
    return { output: null, note: record.note!, record };
  } finally {
    clearTimeout(timer); clearInterval(monitor); o.signal?.removeEventListener("abort", abort);
  }
}
