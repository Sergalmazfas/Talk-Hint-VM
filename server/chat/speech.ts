import { Readable, Transform } from "node:stream";
import { pipeline } from "node:stream/promises";
import type { Response } from "express";
import type { Pool } from "pg";
import { z } from "zod";
import { ChatError, requestId } from "./contracts";
import { ChatVoiceBudget } from "./voiceBudget";
import { normalizeChatSpeech, speechLanguage } from "./speechText";
import { isChatVoiceOwner, requireChatVoiceOwner, chatVoiceAvailable } from "./voiceAccess";
import { checkSpeechRange, readAloudEnabled, normalizedReadAloud, speechPlainText, speechSegments } from "./readAloud";
export { isChatVoiceOwner } from "./voiceAccess";

export const CHAT_SPEECH_MODEL = "eleven_flash_v2_5";
// Owner explicitly selected Sarah. Chat-only: never applied to Katya/Retell/Voice Lab.
export const CHAT_SPEECH_SELECTED_VOICE: string | null = "EXAVITQu4vr4xnSDxMaL";
export const speechInput = z.object({ requestId, offset: z.number().int().min(0),
  length: z.number().int().min(1).max(600) }).strict();
export const readAloudInput = speechInput.extend({ playbackId: requestId }).strict();
export const latencyInput = z.object({
  requestId, messageId: requestId,
  speechEndToVadMs: z.number().min(0).max(120000),
  sttMs: z.number().min(0).max(120000),
  submissionMs: z.number().min(0).max(120000),
  acceptedToFirstSentenceMs: z.number().min(0).max(120000),
  handoffWaitMs: z.number().min(0).max(120000),
  ttsToFirstRenderMs: z.number().min(0).max(120000),
  estimatedOutputLatencyMs: z.number().min(0).max(10000),
  speechEndToEstimatedFirstSoundMs: z.number().min(0).max(600000),
}).strict();

export class ChatSpeech {
  readonly budget: ChatVoiceBudget;
  constructor(private db: Pool, private fetcher = fetch,
    private voice: string | null = CHAT_SPEECH_SELECTED_VOICE) { this.budget = new ChatVoiceBudget(db); }
  capabilities() {
    return { available: chatVoiceAvailable(true) && !!this.voice && !!process.env.ELEVENLABS_API_KEY,
      model: CHAT_SPEECH_MODEL, reason: this.voice ? null : "VOICE_NOT_SELECTED",
      dailyLimitUsd: 5, format: "pcm_s16le_24000_mono" };
  }
  readAloudCapabilities(owner: boolean) {
    return { available: owner && readAloudEnabled() && !!this.voice && !!process.env.ELEVENLABS_API_KEY,
      reason: !owner ? "VOICE_OWNER_ONLY" : !readAloudEnabled() ? "READ_ALOUD_DISABLED"
        : !this.voice ? "VOICE_NOT_SELECTED" : !process.env.ELEVENLABS_API_KEY ? "ELEVENLABS_KEY_MISSING" : null,
      model: CHAT_SPEECH_MODEL, dailyLimitUsd: 5, revision: 1, systemVoiceFallback: "explicit_choice" };
  }
  private async savedAnswer(user: string, conversation: string, message: string) {
    const row = (await this.db.query(`SELECT a.text,a.status FROM chat_messages a
      JOIN chat_conversations c ON c.id=a.conversation_id AND c.user_id=a.user_id
      WHERE a.id=$1 AND a.user_id=$2 AND a.conversation_id=$3 AND a.role='assistant'
        AND COALESCE(a.usage->>'visibility','user')<>'admin'
        AND COALESCE(a.usage->>'documentHidden','false')<>'true'
        AND COALESCE(a.usage->>'agataSuperseded','false')<>'true'`,
    [message, user, conversation])).rows[0];
    if (!row) throw new ChatError("NOT_FOUND", 404);
    if (row.status !== "complete") throw new ChatError("VOICE_REPLY_INTERRUPTED", 409);
    return row;
  }
  async readAloudManifest(user: string, email: string, conversation: string, message: string) {
    requireChatVoiceOwner(isChatVoiceOwner(email));
    if (!readAloudEnabled()) throw new ChatError("READ_ALOUD_DISABLED", 503);
    const row = await this.savedAnswer(user, conversation, message);
    return speechSegments(row.text);
  }
  async stream(user: string, email: string, conversation: string, messageId: string,
    input: z.infer<typeof speechInput> & { playbackId?: string }, res: Response, purpose: "voice" | "read_aloud" = "voice") {
    requireChatVoiceOwner(isChatVoiceOwner(email));
    if (purpose === "read_aloud" && !readAloudEnabled()) throw new ChatError("READ_ALOUD_DISABLED", 503);
    if (purpose === "read_aloud") readAloudInput.parse(input);
    if (!this.voice) throw new ChatError("VOICE_NOT_SELECTED", 409);
    if (!process.env.ELEVENLABS_API_KEY) throw new ChatError("ELEVENLABS_KEY_MISSING", 503);
    // Only persisted assistant text from a recent OWNED voice turn, never arbitrary client text.
    const row = purpose === "read_aloud" ? await this.savedAnswer(user, conversation, messageId)
      : (await this.db.query(`SELECT a.text,a.status,u.text AS user_text FROM chat_messages a
      LEFT JOIN chat_messages u ON u.conversation_id=a.conversation_id AND u.client_request_id=a.client_request_id
        AND u.user_id=a.user_id AND u.role='user'
      WHERE a.id=$1 AND a.user_id=$2 AND a.conversation_id=$3 AND a.role='assistant'
        AND (u.usage->>'mode'='voice' OR a.usage->'event'->>'kind'='call_result')
        AND a.created_at>now()-interval '10 minutes'`,
    [messageId, user, conversation])).rows[0];
    if (!row) throw new ChatError("NOT_FOUND", 404);
    if (!["generating", "complete"].includes(row.status)) throw new ChatError("VOICE_REPLY_INTERRUPTED", 409);
    checkSpeechRange(row.text, input.offset, input.length);
    const slice = row.text.slice(input.offset, input.offset + input.length);
    const raw = purpose === "read_aloud" ? speechPlainText(slice) : slice;
    if (!raw.trim()) throw new ChatError("VOICE_EMPTY_TEXT", 400);
    const language = speechLanguage(`${row.text} ${row.user_text ?? ""}`);
    const text = purpose === "read_aloud" ? normalizedReadAloud(slice, language) : normalizeChatSpeech(raw, language);
    // Reserve the FINAL expanded input, not the shorter raw digits.
    try {
      if (purpose === "read_aloud") await this.budget.reserve(user, input.requestId, `read-aloud:${messageId}:${input.playbackId}`, input.offset, text, this.voice, true);
      else await this.budget.reserve(user, input.requestId, messageId, input.offset, text, this.voice);
    }
    catch (error) {
      await this.budget.notifyIfNeeded(user, email).catch(() => {});
      throw error;
    }
    const abort = new AbortController();
    const cancel = () => { if (!res.writableFinished) abort.abort(); };
    res.once("close", cancel);
    const timeout = setTimeout(() => abort.abort(), 30000);
    const started = performance.now();
    let firstByteMs: number | undefined, providerId: string | null = null, credits: string | null = null;
    try {
      await this.budget.record(input.requestId, "sending");
      const audio = await this.fetcher(
        `https://api.elevenlabs.io/v1/text-to-speech/${encodeURIComponent(this.voice)}/stream?output_format=pcm_24000`, {
          method: "POST", signal: abort.signal,
          headers: { "Content-Type": "application/json", "xi-api-key": process.env.ELEVENLABS_API_KEY },
          body: JSON.stringify({ text, model_id: CHAT_SPEECH_MODEL, language_code: language,
            // Creator cannot enable native Flash normalization; input is already normalized.
            apply_text_normalization: "off",
            voice_settings: { stability: 0.5, similarity_boost: 0.75, use_speaker_boost: false } }),
        });
      providerId = audio.headers.get("request-id");
      credits = audio.headers.get("character-cost");
      if (!audio.ok || !audio.body) throw new ChatError(`CHAT_SPEECH_HTTP_${audio.status}`, 502);
      const type = audio.headers.get("content-type");
      if (type && !/^(audio\/(pcm|raw)|application\/octet-stream)(;|$)/i.test(type))
        throw new ChatError("CHAT_SPEECH_BAD_FORMAT", 502);
      res.setHeader("Content-Type", "application/octet-stream");
      res.setHeader("X-Voice-Format", "pcm_s16le_24000_mono");
      res.setHeader("X-Content-Type-Options", "nosniff");
      const meter = new Transform({ transform(chunk, _encoding, callback) {
        firstByteMs ??= Math.round(performance.now() - started);
        callback(null, chunk);
      } });
      await pipeline(Readable.fromWeb(audio.body as any), meter, res, { signal: abort.signal });
      await this.budget.record(input.requestId, "complete", providerId, credits, firstByteMs);
    } catch (error) {
      await this.budget.record(input.requestId, abort.signal.aborted ? "interrupted_charge_reserved" : "failed_charge_unknown",
        providerId, credits, firstByteMs);
      if (error instanceof ChatError) throw error;
      throw new ChatError(abort.signal.aborted ? "CHAT_SPEECH_INTERRUPTED" : "CHAT_SPEECH_UNAVAILABLE",
        abort.signal.aborted ? 504 : 502);
    } finally {
      clearTimeout(timeout); res.off("close", cancel);
      await this.budget.notifyIfNeeded(user, email).catch(() => {});
    }
  }
  async saveLatency(user: string, value: z.infer<typeof latencyInput>) {
    const { requestId: id, messageId, ...measurements } = value;
    await this.db.query(`INSERT INTO chat_voice_latency(id,user_id,message_id,measurements) VALUES($1,$2,$3,$4::jsonb)
      ON CONFLICT(id) DO NOTHING`, [id, user, messageId, JSON.stringify({
      ...measurements, source: "native_device_report", sound: "render time plus AVAudioSession.outputLatency estimate",
    })]);
  }
}
