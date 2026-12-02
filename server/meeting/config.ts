import { createHash } from "node:crypto";
/** Ordinary UI release gate, NOT a consent checkbox. The separately authorized
 * $20 synthetic Dev campaign uses its own durable CLI ledger; it does not
 * authorize enabling paid UI sessions or changing product meeting caps. */
export const PAID_LAUNCH_APPROVED = false;
// Stage C is explicitly approved for Dev only. Production cannot enable this
// route even if someone copies the environment flag there.
export const MEETING_HINT_ENABLED = process.env.NODE_ENV === "development" &&
  process.env.REPLIT_DEPLOYMENT !== "1" && process.env.MEETING_HINT_ENABLED === "true";
export const MEETING_MODEL = "gpt-realtime";
export const LANGUAGE_MODEL = "gpt-4o-mini";
export const HINT_MODEL = process.env.HINT_MODEL || "gpt-5.6-terra";
export const MAX_AUDIO_SECONDS = 15;
export const MAX_OUTPUT_TOKENS = 2048;
export const MEETING_SECONDS = 3600;
export const MEETING_CAP_MICRO = 15_000_000;
export const REHEARSAL_CAP_MICRO = 10_000_000;

// Official model pages, checked during implementation. No cached-input discount.
// Archived/deprecated model names are retained, NOT silently swapped for successors.
export const TARIFFS = {
  realtime: { model: MEETING_MODEL, audioIn: 32, audioOut: 64, textIn: 4, textOut: 16,
    contextTokens: 32_000, deprecated: true,
    source: "https://developers.openai.com/api/docs/models/gpt-realtime" },
  transcription: { model: "gpt-4o-mini-transcribe", audioIn: 2.5, textOut: 5,
    contextTokens: 16_000, deprecated: true,
    source: "https://developers.openai.com/api/docs/models/gpt-4o-mini-transcribe" },
  language: { model: LANGUAGE_MODEL, textIn: .15, textOut: .6,
    deprecated: true,
    source: "https://developers.openai.com/api/docs/models/gpt-4o-mini" },
};
// Worst-case full context, not average tokens/sec. STT accounting is separate
// from response.usage: retain its FULL bound, never report missing usage as $0.
export const STT_BOUND_MICRO = 16_000 * (2.5 + 5);
export const TRANSLATION_RESERVE_MICRO = 32_000 * 32 + MAX_OUTPUT_TOKENS * 64 + STT_BOUND_MICRO;
export const LANGUAGE_RESERVE_MICRO = 20_000 * .15 + 128 * .6;
export const LANGUAGE_RESERVE_CEIL = Math.ceil(LANGUAGE_RESERVE_MICRO);
export const TEXT_TARIFFS: Record<string, [number,number]> = {
  "gpt-4o-mini":[.15,.6],"gpt-4.1-mini":[.4,1.6],
  // Official model page checked for stage C; uncached + 1.25x cache-write
  // bound is applied to the input rate below. Never change the working model.
  "gpt-5.6-terra":[2.5,12],
};
export const CONFIGURATION_ID = createHash("sha256").update(JSON.stringify({
  tariffs:TARIFFS,hintModel:HINT_MODEL,hintEnabled:MEETING_HINT_ENABLED,seconds:MEETING_SECONDS,meetingCap:MEETING_CAP_MICRO,
  rehearsalCap:REHEARSAL_CAP_MICRO,maxAudio:MAX_AUDIO_SECONDS,maxOutput:MAX_OUTPUT_TOKENS,
  translationReserve:TRANSLATION_RESERVE_MICRO,languageReserve:LANGUAGE_RESERVE_CEIL,hintRate:TEXT_TARIFFS[HINT_MODEL]??null,
})).digest("hex");

export function englishDecision(text: string, classified: unknown, auto: boolean): "original" | "translation" | "repeat" {
  if (!text.trim() || text.length > 4000) return "repeat";
  if (!auto) return "translation";
  if (!classified || typeof classified !== "object") return "repeat";
  const c = classified as { language?: string; confidence?: number };
  if (typeof c.confidence !== "number" || !Number.isFinite(c.confidence) || c.confidence < .99 || c.confidence > 1) return "repeat";
  if (c.language === "ru" || c.language === "mixed") return "translation";
  if (c.language === "en" && !new RegExp("[^\\p{Script=Latin}\\p{Number}\\p{Punctuation}\\p{Separator}\\s]", "u").test(text) &&
    (text.match(/[a-z]+/gi)?.length || 0) >= 4) return "original";
  return "repeat";
}

export function decodeAudio(base64: unknown): Buffer {
  if (typeof base64 !== "string" || base64.length > MAX_AUDIO_SECONDS * 24000 * 2 * 4 / 3 ||
    !/^(?:[A-Za-z0-9+/]{4})*(?:[A-Za-z0-9+/]{2}==|[A-Za-z0-9+/]{3}=)?$/.test(base64)) {
    throw new Error("AUDIO_INVALID_OR_TOO_LONG");
  }
  const pcm = Buffer.from(base64, "base64");
  if (pcm.length < 2400 || pcm.length % 2) throw new Error("AUDIO_INVALID_OR_TOO_SHORT");
  return pcm;
}
