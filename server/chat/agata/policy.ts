import { createHash } from "node:crypto";
import { z } from "zod";
import { explicitVoiceApproval } from "../voicePlan";

export const AGATA_RATE_MICRO_PER_MINUTE = 100_000; // reserve, NOT an invoice; voice infra + Merritt, no add-ons
export const AGATA_MAX_SECONDS = 300;
export const AGATA_MODEL_HEADROOM_MICRO = 400_000;
export const AGATA_CALL_FEE_RESERVE_MICRO = 30_000;
export const digest = (value: string) => createHash("sha256").update(value).digest("hex");
export const sessionInput = z.object({ clientRequestId: z.string().uuid(), language: z.enum(["ru", "es", "en"]),
  context: z.unknown().optional(), cardConfirmationVersion: z.literal(1).optional() }).strict();
export const transcriptSchema = z.array(z.object({
  role: z.enum(["agent", "user"]), content: z.string().max(20000),
  words: z.array(z.object({ word: z.string(), start: z.number(), end: z.number() }).passthrough()).optional(),
}).passthrough()).max(1000);
export type Turn = z.infer<typeof transcriptSchema>[number];
export function dailyLimit(env: NodeJS.ProcessEnv = process.env) {
  // Owner explicitly approved $5/user/day on 16.11. An explicit zero disables admission.
  const n = Number(env.CHAT_AGATA_DAILY_USD ?? "5");
  // HintFox + Agata share the owner's approved $5 Dev ceiling. Do not alter
  // published configuration or the separately budgeted laboratory.
  return Number.isFinite(n) && n > 0 && n <= 100
    ? Math.floor(Math.min(n, env.NODE_ENV === "development" ? 5 : 100) * 1e6) : 0;
}
export function agataConfiguration(origin: string) {
  if (!/^https:\/\/[a-z0-9.-]+(?::[0-9]+)?$/i.test(origin)) throw Error("AGATA_ORIGIN_INVALID");
  return { agent_name: `Агата · TalkHint · ${digest(origin).slice(0, 10)}`,
    response_engine: { type: "custom-llm", llm_websocket_url: origin.replace(/^https:/, "wss:") + "/chat-agata-engine/{{agata_ticket}}" },
    voice_id: "retell-Merritt", language: ["ru-RU", "es-ES", "en-US"],
    responsiveness: 1, interruption_sensitivity: 0.85, enable_backchannel: false,
    post_call_analysis_model: null, post_call_analysis_data: [],
    end_call_after_silence_ms: 30_000, max_call_duration_ms: AGATA_MAX_SECONDS * 1000,
    data_storage_setting: "basic_attributes_only", webhook_events: [], fallback_voice_ids: [],
    contact_memory_config: { enable_read: false, enable_update: false } };
}
export function sameAgent(agent: any, wanted: ReturnType<typeof agataConfiguration>) {
  const canonical = (value: any): any => Array.isArray(value) ? value.map(canonical) :
    value && typeof value === "object" ? Object.fromEntries(Object.keys(value).sort().map(k => [k, canonical(value[k])])) : value;
  return Object.entries(wanted).every(([k, v]) => JSON.stringify(canonical(
    k === "post_call_analysis_model" ? agent?.[k] ?? null :
      k === "post_call_analysis_data" ? agent?.[k] ?? [] : agent?.[k]
  )) === JSON.stringify(canonical(v))) &&
    (agent.pre_session_tools?.length ?? 0) === 0 && (agent.post_session_tools?.length ?? 0) === 0;
}
const normalize = (text: string) => text.toLowerCase().replace(/[^\w\u00C0-\u024F\u0400-\u04FF]+/g, " ").trim();
/** Only provider transcript AFTER generated response is eligible; generated text is not playback evidence. */
export function readbackSpoken(turns: Turn[], start: number, text: string) {
  const expected = normalize(text);
  // Never join two partial readings across an interruption/user correction.
  const eligible = turns.slice(start);
  const user = eligible.findIndex(t => t.role === "user");
  const agents = eligible.slice(0, user < 0 ? undefined : user);
  // Retell word timestamps, when supplied, also reject assent overlapping the tail.
  const finalWords = agents.at(-1)?.words;
  const userWords = user >= 0 ? eligible[user].words : undefined;
  if (finalWords?.length && userWords?.length &&
    Math.min(...userWords.map(w => w.start)) < Math.max(...finalWords.map(w => w.end))) return false;
  const heard = normalize(agents.map(t => t.content).join(" "));
  return expected.length > 0 && heard.includes(expected);
}
export function approvalFromTranscript(turns: Turn[], start: number, readback: string) {
  const last = turns.at(-1);
  if (!last || last.role !== "user" || !explicitVoiceApproval(last.content)) return false;
  if (turns.slice(start).filter(t => t.role === "user").length !== 1) return false;
  return readbackSpoken(turns, start, readback);
}
