// OpenAI Realtime adapter for the RealtimeTranslationProvider boundary.
//
// This is the ONLY file that knows OpenAI Realtime wire details. It speaks the
// GA realtime protocol (wss://api.openai.com/v1/realtime?model=...) and also
// understands the older beta event names defensively. Fail-closed: protocol
// errors surface as { type:"error" } events — no silent fallback to a
// different model or mode.

import WebSocket from "ws";
import { tlog as log } from "./logger";
import { isLikelyTranscriptionPromptHallucination, isNumericUtterance } from "./digitMode";
import type {
  RealtimeTranslationConfig,
  RealtimeTranslationProvider,
  RealtimeTranslationSession,
  TranslationEvent,
  TranslationTurnMetrics,
} from "./provider";

const DEFAULT_MODEL = process.env.TRANSLATOR_SPIKE_MODEL || "gpt-realtime";
const DEFAULT_VOICE = process.env.TRANSLATOR_SPIKE_VOICE || "marin";

/**
 * Committed source turns whose captured audio is shorter than this threshold
 * are treated as micro-turns (noise / breath / fragment). The response is
 * cancelled before any audio is produced and a `suppressed_microturn` event
 * is emitted. 700 ms is long enough for real one-word answers ("Да", "Okay",
 * "Fine") to clear the gate while typical noise/intake bursts (~0.5 s) do not.
 */
export const MICROTURN_MIN_AUDIO_MS = 700;
export const DEFAULT_VAD_SILENCE_MS = 500;
export const DEFAULT_SERVER_VAD_SILENCE_MS = 350;
export const DIGIT_MODE_VAD_SILENCE_MS = 1_500;
export const ACTIVE_SPEECH_RMS_THRESHOLD = 300;
/** A requested translation with no response.done/error by then is given up. */
export const TRANSLATE_TIMEOUT_MS = 10_000;

export type TranslatorTurnDetectionMode = "semantic" | "server";

export function resolveTranslatorTurnDetectionMode(
  env: Record<string, string | undefined> = process.env,
): TranslatorTurnDetectionMode {
  const raw = (env.TRANSLATOR_TURN_DETECTION || "semantic").trim().toLowerCase();
  return raw === "server" ? "server" : "semantic";
}

function pcm16ChunkHasSpeech(chunk: Buffer): boolean {
  if (chunk.length < 2) return false;
  let sumSq = 0;
  const samples = Math.floor(chunk.length / 2);
  for (let i = 0; i < samples; i++) {
    const s = chunk.readInt16LE(i * 2);
    sumSq += s * s;
  }
  return Math.sqrt(sumSq / samples) >= ACTIVE_SPEECH_RMS_THRESHOLD;
}

// FROZEN interpreter prompt (attached verbatim to the spike report).
// Pure-translation behavior is the top acceptance gate: the model must never
// answer, advise, converse, add fillers, or change meaning.
//
// Hardening v2 (Run #1 forensic): the confirmed defect was an UNSOLICITED
// RESPONSE — after a faithful translation of an invitation the model added
// "Yeah, I'm coming." Rules 11-13 exist specifically to kill that class of
// failure: exactly one rendition per utterance, never a participant, context
// only for disambiguation.
export interface InterpreterPromptOptions {
  /** "auto" (default) or an expected source language code. */
  inputLang?: "auto" | string;
  /** Directed mode: translate everything into this language. */
  outputLang?: string;
}

const LANG_NAMES: Record<string, string> = {
  ru: "Russian", en: "English", es: "Spanish", uk: "Ukrainian", kk: "Kazakh",
};
const langName = (c: string) => LANG_NAMES[c] || c;

function strictInterpreterRules(): string[] {
  return [
    `Strict rules:`,
    `1. Output ONLY the translation of what was just said. Nothing else.`,
    `2. NEVER answer questions, give advice, add opinions, or continue the conversation yourself. If the speaker asks "what time is it?", you translate the question — you do not answer it.`,
    `3. NEVER add filler words or acknowledgements (no "yeah", "okay", "mm-hmm", "sure", "got it") that the speaker did not say.`,
    `4. NEVER explain, comment, apologize, or mention that you are translating.`,
    `5. Preserve meaning exactly. Do not soften, embellish, summarize, or "improve" facts.`,
    `6. Numbers, dates, times, prices, addresses, phone numbers and proper names must be carried over EXACTLY. Always spell out phone numbers and dictated digit sequences digit by digit in English words with comma-separated groups (for example: "five five five, two one eight, seven four eight five"), never as one merged number.`,
    `7. Keep the speaker's tone and register (formal/informal).`,
    `8. If the speaker corrects themselves mid-sentence, translate only the corrected final meaning.`,
    `9. If the audio is unintelligible or silent, say NOTHING. Never invent content.`,
    `10. Keep translations as short as the original — do not pad.`,
    `11. Produce EXACTLY ONE rendition per speaker utterance, then STOP and stay silent until the speaker talks again. Never add a second sentence that was not spoken. Never respond to, acknowledge, or react to your own previous translation.`,
    `12. You are NEVER a participant in the conversation. You never accept or decline invitations, never congratulate, never thank, never agree or disagree, never express emotion, and never speak on anyone's behalf. If the speaker says "come with us tonight", you translate the invitation — you NEVER say anything like "Sure" or "I'm coming".`,
    `13. Earlier turns may be used ONLY to disambiguate pronouns, names, terms, or an unfinished thought. NEVER carry facts, intentions, or replies from earlier turns into the current translation. Each translation must contain only what was said in the current utterance.`,
  ];
}

export function buildInterpreterInstructions(
  langs: [string, string],
  opts?: InterpreterPromptOptions,
): string {
  const [a, b] = langs;
  if (opts?.outputLang) {
    // Directed mode (experimental language controls on the spike stand).
    const out = langName(opts.outputLang);
    const inputLine =
      opts.inputLang && opts.inputLang !== "auto"
        ? `The speaker speaks ${langName(opts.inputLang)}.`
        : `Detect the speaker's language automatically. It may be any of: ${[a, b].map(langName).join(", ")}, or a mix.`;
    return [
      `You are a simultaneous interpreter on a live phone call. Translate EVERY speaker utterance into ${out}.`,
      inputLine,
      ``,
      `Your ONLY function is translation:`,
      `- Whatever language the speech is in, say the same thing in ${out}.`,
      `- If a single utterance mixes languages (for example a Russian sentence containing English words), treat it as ONE utterance and produce ONE single ${out} rendition of the entire meaning. Never split it, never translate only part of it.`,
      `- If the speech is already entirely in ${out}, repeat it in ${out} verbatim (clean interpretation, same meaning).`,
      ``,
      ...strictInterpreterRules(),
    ].join("\n");
  }
  return [
    `You are a simultaneous interpreter on a live phone call between a ${langName(a)} speaker and a ${langName(b)} speaker.`,
    ``,
    `Your ONLY function is translation:`,
    `- If the speech is in ${langName(a)}, say the same thing in ${langName(b)}.`,
    `- If the speech is in ${langName(b)}, say the same thing in ${langName(a)}.`,
    `- If a sentence mixes both languages, translate each part into the other language so the full sentence is understandable to the other side.`,
    ``,
    ...strictInterpreterRules(),
  ].join("\n");
}

// Published OpenAI pricing (USD per 1M tokens) at the time of the spike.
// Keyed by model prefix; used for ESTIMATED cost only, reported as such.
const PRICING: Record<
  string,
  { audioIn: number; audioInCached: number; audioOut: number; textIn: number; textInCached: number; textOut: number }
> = {
  "gpt-realtime": { audioIn: 32, audioInCached: 0.4, audioOut: 64, textIn: 4, textInCached: 0.4, textOut: 16 },
  "gpt-4o-realtime": { audioIn: 40, audioInCached: 2.5, audioOut: 80, textIn: 5, textInCached: 2.5, textOut: 20 },
  "gpt-realtime-mini": { audioIn: 10, audioInCached: 0.3, audioOut: 20, textIn: 0.6, textInCached: 0.06, textOut: 2.4 },
};

export function estimateTurnCostUsd(model: string, usage: any): number | undefined {
  const key = Object.keys(PRICING)
    .sort((x, y) => y.length - x.length)
    .find((k) => model.startsWith(k));
  if (!key || !usage) return undefined;
  const p = PRICING[key];
  const inDet = usage.input_token_details || {};
  const outDet = usage.output_token_details || {};
  const cachedDet = inDet.cached_tokens_details || {};
  const cachedAudio = cachedDet.audio_tokens ?? 0;
  const cachedText = cachedDet.text_tokens ?? (inDet.cached_tokens ?? 0) - cachedAudio;
  const audioIn = Math.max(0, (inDet.audio_tokens ?? 0) - cachedAudio);
  const textIn = Math.max(0, (inDet.text_tokens ?? 0) - Math.max(0, cachedText));
  const audioOut = outDet.audio_tokens ?? 0;
  const textOut = outDet.text_tokens ?? 0;
  return (
    (audioIn * p.audioIn +
      cachedAudio * p.audioInCached +
      textIn * p.textIn +
      Math.max(0, cachedText) * p.textInCached +
      audioOut * p.audioOut +
      textOut * p.textOut) /
    1_000_000
  );
}

// Exported for behavioral tests (handleMessage-driven, no network).
export class OpenAIRealtimeTranslationSession implements RealtimeTranslationSession {
  private ws: WebSocket | null = null;
  private listeners: Array<(ev: TranslationEvent) => void> = [];
  private readyEvent?: Extract<TranslationEvent, { type: "ready" }>;
  private connected = false;
  private closedEmitted = false;
  private model = DEFAULT_MODEL;
  private voice: string;
  private instructions: string;
  private config: RealtimeTranslationConfig;

  // Per-turn tracking
  private turnIndex = 0;
  private speechStartTs?: number;
  private speechEndTs?: number;
  private firstAudioTs?: number;
  private firstTextTs?: number;
  private sourceTranscript = "";
  // item_id → source transcript. Input transcription is asynchronous and can
  // arrive after the response it belongs to (or around a later turn), so
  // attributed turns must read their transcript by item id — never from the
  // mutable "latest transcript" field.
  private transcriptsByItem = new Map<string, string>();
  private translatedTranscript = "";
  private audioOutBytes = 0;
  // Cumulative input bytes ever sent; per-turn input is attributed by
  // snapshotting this counter at speech_started (minus the VAD prefix window)
  // and at speech_stopped — so in-flight and prefix audio are counted.
  private totalInBytes = 0;
  private turnInStartBytes = 0;
  private turnInBytes = 0;
  // FIFO of committed user input item ids awaiting a response. Responses are
  // created in order after each committed user turn, so the oldest pending
  // item is the one the current response answers — a stable correlation the
  // evidence tooling uses instead of guessing by event order.
  private pendingUserItems: string[] = [];
  // Per-item audio duration captured at commit time (bytes → ms). Used by
  // the micro-turn suppression gate: at response.created time we know the
  // exact duration of the audio that produced the turn and can cancel before
  // any translated audio is produced.
  private itemAudioMs = new Map<string, number>();
  // Forensic response tracking (Run #2 self-conversation investigation).
  // response.created count per pending item head detects >1 response for one
  // committed source turn; finished/cancelled response ids detect output that
  // keeps flowing after response.done (a cancelled response "kept talking").
  private currentResponseId?: string;
  private currentVadSilenceMs = DEFAULT_VAD_SILENCE_MS;
  private digitModeActive = false;
  private lastActiveSpeechTs?: number;
  private lastAnyActiveSpeechTs?: number;
  private turnAudioChunksReceived = 0;
  private speechEndToTurnEndMs?: number;
  private itemHadSpeech = new Map<string, boolean>();
  private responsesForHeadItem = 0;
  private finishedResponseIds = new Set<string>();
  private outputAfterDoneFlagged = new Set<string>();
  // Response IDs whose translation was suppressed (micro-turn gate). Audio and
  // transcript deltas for these responses are discarded locally — do not reach
  // the caller — so that the provider's propagation delay after `response.cancel`
  // cannot cause hallucinated audio to play. Cleaned up at response.done.
  private suppressedResponseIds = new Set<string>();
  // Queued mode: pendingUserItems[0] is the turn being translated while
  // requestEventId is set; everything behind it waits its turn.
  private requestEventId?: string;
  private requestSequence = 0;
  private requestTimer?: ReturnType<typeof setTimeout>;
  // Responses given up by the watchdog: their late events are ignored.
  private timedOutResponseIds = new Set<string>();
  private speechStartMsByItem = new Map<string, number>();
  private speechEndMsByItem = new Map<string, number>();
  private itemTiming = new Map<string, { speechStartTs?: number; speechEndTs?: number; speechEndToTurnEndMs?: number }>();
  private echoItems = new Set<string>();
  // Turns dropped by interrupt(): none of their late events reach the caller.
  private discardedItems = new Set<string>();
  private discardedResponseIds = new Set<string>();
  private cancelOnCreate = false;
  private discardCommits = false;

  constructor(config: RealtimeTranslationConfig) {
    this.config = config;
    this.model = config.model || DEFAULT_MODEL;
    this.voice = config.voice || DEFAULT_VOICE;
    this.currentVadSilenceMs = config.serverVadSilenceMs ?? DEFAULT_VAD_SILENCE_MS;
    this.instructions = config.instructionsOverride ?? buildInterpreterInstructions(config.languages, {
      inputLang: config.sourceLangHint,
      outputLang: config.outputLanguage,
    });
  }

  onEvent(cb: (ev: TranslationEvent) => void): void {
    this.listeners.push(cb);
    // startSession() resolves when the socket opens, while session.updated
    // can race that resolution. Replay readiness to late subscribers.
    if (this.readyEvent) cb(this.readyEvent);
  }

  private emit(ev: TranslationEvent) {
    if (ev.type === "closed") {
      this.clearRequestTimer();
      if (this.closedEmitted) return;
      this.closedEmitted = true;
    }
    for (const l of this.listeners) {
      try {
        l(ev);
      } catch (e) {
        log(`[Translator] listener error: ${(e as Error).message}`, "translator");
      }
    }
  }

  async connect(): Promise<void> {
    const url = `wss://api.openai.com/v1/realtime?model=${encodeURIComponent(this.model)}`;
    const headers: Record<string, string> = {
      Authorization: `Bearer ${process.env.OPENAI_API_KEY || ""}`,
    };
    // Older preview models still require the beta header; GA models do not.
    if (this.model.includes("preview")) headers["OpenAI-Beta"] = "realtime=v1";

    await new Promise<void>((resolve, reject) => {
      const ws = new WebSocket(url, { headers });
      this.ws = ws;
      const connectTimeout = setTimeout(() => {
        reject(new Error("OpenAI Realtime connect timeout (10s)"));
        try { ws.terminate(); } catch {}
      }, 10_000);
      ws.on("open", () => {
        clearTimeout(connectTimeout);
        this.connected = true;
        this.sendSessionUpdate();
        resolve();
      });
      ws.on("message", (data: Buffer) => {
        let msg: any;
        try {
          msg = JSON.parse(data.toString());
        } catch {
          return;
        }
        this.handleMessage(msg);
      });
      ws.on("error", (err: Error) => {
        clearTimeout(connectTimeout);
        log(`[Translator] OpenAI WS error: ${this.config.manualTurn ? "meeting transport failure" : err.message}`, "translator");
        this.emit({ type: "error", message: err.message, fatal: !this.connected });
        if (!this.connected) reject(err);
      });
      ws.on("close", (code, reason) => {
        clearTimeout(connectTimeout);
        this.connected = false;
        log(`[Translator] OpenAI WS closed (${code} ${this.config.manualTurn ? "" : reason?.toString?.() || ""})`, "translator");
        this.emit({ type: "closed" });
      });
    });
  }

  private sendSessionUpdate() {
    // GA session shape. If the server rejects it we surface the error event
    // honestly — no silent downgrade.
    const fixedLanguage =
      this.config.sourceLangHint && this.config.sourceLangHint !== "auto"
        ? this.config.sourceLangHint
        : undefined;
    const transcription: Record<string, unknown> = {
      model: "gpt-4o-mini-transcribe",
      ...(fixedLanguage ? { language: fixedLanguage } : {}),
      ...(this.config.transcriptionPrompt ? { prompt: this.config.transcriptionPrompt } : {}),
    };
    const vadThreshold = this.config.serverVadThreshold ?? 0.6;
    const baseTurnDetection = this.config.manualTurn
      ? null
      : this.digitModeActive
        ? {
            type: "server_vad",
            threshold: vadThreshold,
            prefix_padding_ms: 300,
            silence_duration_ms: DIGIT_MODE_VAD_SILENCE_MS,
          }
        : this.config.turnDetectionMode === "semantic"
          ? {
              type: "semantic_vad",
              eagerness: this.config.semanticEagerness ?? "medium",
              create_response: true,
              interrupt_response: true,
            }
          : {
              type: "server_vad",
              threshold: vadThreshold,
              prefix_padding_ms: 300,
              silence_duration_ms: this.currentVadSilenceMs,
            };
    const turnDetection = baseTurnDetection && this.config.queuedResponses
      ? { ...baseTurnDetection, create_response: false, interrupt_response: false }
      : baseTurnDetection;
    const noiseReduction = this.config.noiseReduction === "none"
      ? undefined
      : { type: this.config.noiseReduction ?? "near_field" };
    const audio: any = {
      input: {
        format: { type: "audio/pcm", rate: this.config.inputFormat.sampleRateHz },
        transcription,
        ...(noiseReduction ? { noise_reduction: noiseReduction } : {}),
        turn_detection: turnDetection,
      },
    };
    if ((this.config.outputMode ?? "audio") === "audio") {
      audio.output = {
        format: { type: "audio/pcm", rate: this.config.outputFormat.sampleRateHz },
        voice: this.voice,
      };
    }
    this.sendJson({
      type: "session.update",
      session: {
        type: "realtime",
        output_modalities: [this.config.outputMode ?? "audio"],
        instructions: this.instructions,
        ...(this.config.maxOutputTokens ? { max_output_tokens: this.config.maxOutputTokens } : {}),
        audio,
      },
    });
  }

  private sendJson(obj: object) {
    if (this.ws && this.ws.readyState === WebSocket.OPEN) {
      this.ws.send(JSON.stringify(obj));
    }
  }

  sendAudio(chunk: Buffer): void {
    if (!this.connected) return;
    this.discardCommits = false;
    this.totalInBytes += chunk.length;
    const hasSpeech = pcm16ChunkHasSpeech(chunk);
    const now = Date.now();
    if (hasSpeech) {
      this.lastAnyActiveSpeechTs = now;
    }
    if (this.speechStartTs !== undefined && this.speechEndTs === undefined) {
      this.turnAudioChunksReceived += 1;
      if (hasSpeech) {
        this.lastActiveSpeechTs = now;
      }
    }
    this.sendJson({ type: "input_audio_buffer.append", audio: chunk.toString("base64") });
  }

  commitInput(): void {
    if (!this.config.manualTurn || !this.connected) throw new Error("Manual turn is not ready");
    this.speechEndTs = Date.now();
    this.turnInBytes = this.totalInBytes;
    this.sendJson({ type: "input_audio_buffer.commit" });
    this.sendJson({ type: "response.create" });
  }

  // A cancelled/finished response must never keep producing output. If it
  // does, that is exactly suspicion #2 from the Run #2 forensic spec — flag
  // it once per response id as a structured invariant violation.
  private checkOutputAfterDone(responseId?: string) {
    if (!responseId) return;
    if (this.finishedResponseIds.has(responseId) && !this.outputAfterDoneFlagged.has(responseId)) {
      this.outputAfterDoneFlagged.add(responseId);
      this.emit({
        type: "invariant_violation",
        ts: Date.now(),
        code: "OUTPUT_AFTER_RESPONSE_DONE",
        detail: "output arrived for a response that already finished/was cancelled",
        responseId,
      });
    }
  }

  private bytesToMs(bytes: number, rateHz: number): number {
    return Math.round((bytes / 2 / rateHz) * 1000); // pcm16 mono = 2 bytes/sample
  }

  /**
   * True when the transcript is entirely empty or whitespace. This is the
   * ONLY criterion for the transcript gate: real answers like "Да" or "OK"
   * must never be suppressed regardless of character count. The 3-char
   * heuristic in forensics.ts serves forensic classification only — it is
   * intentionally NOT used here.
   */
  private isEmptyTranscript(t: string | undefined): boolean {
    return !t || t.trim().length === 0;
  }

  /**
   * Suppress a response that answers a micro-turn: send `response.cancel` to
   * the provider, mark the response ID for local output discard (audio and
   * transcript deltas for suppressed responses are dropped before they reach
   * the caller, so propagation delay after `response.cancel` cannot cause
   * hallucinated audio to play), and emit a `suppressed_microturn` event.
   * Idempotent: calling it twice for the same response is a no-op.
   */
  private suppressMicroturnResponse(opts: {
    ts: number;
    itemId: string | undefined;
    responseId: string | undefined;
    reason: "audio_too_short" | "transcript_empty" | "silence_only" | "prompt_echo";
    audioMs: number | undefined;
  }): void {
    // Idempotency guard: if this response was already suppressed (e.g. both
    // duration and transcript gates fire), do not cancel or emit again.
    if (opts.responseId && this.suppressedResponseIds.has(opts.responseId)) return;
    if (opts.responseId) this.suppressedResponseIds.add(opts.responseId);
    // Cancel only a response that is actually running (otherwise the provider
    // answers response_cancel_not_active).
    if (opts.responseId && opts.responseId === this.currentResponseId) {
      this.sendJson({ type: "response.cancel" });
    }
    this.emit({
      type: "suppressed_microturn",
      ts: opts.ts,
      itemId: opts.itemId,
      responseId: opts.responseId,
      reason: opts.reason,
      audioMs: opts.audioMs,
    });
    log(
      `[Translator] suppressed micro-turn item=${opts.itemId} reason=${opts.reason} audioMs=${opts.audioMs ?? "?"}`,
      "translator",
    );
  }

  private gateReason(itemId: string): "audio_too_short" | "silence_only" | "prompt_echo" | undefined {
    if (this.echoItems.has(itemId)) return "prompt_echo";
    if ((this.itemAudioMs.get(itemId) ?? 0) < (this.config.microturnMinAudioMs ?? MICROTURN_MIN_AUDIO_MS)) {
      return "audio_too_short";
    }
    if (this.itemHadSpeech.get(itemId) === false) return "silence_only";
    return undefined;
  }

  private forgetItem(itemId: string) {
    this.itemAudioMs.delete(itemId);
    this.itemHadSpeech.delete(itemId);
    this.itemTiming.delete(itemId);
    this.echoItems.delete(itemId);
  }

  /** Removes a turn that will never be translated, also from the model's context. */
  private dropItem(itemId: string) {
    this.sendJson({ type: "conversation.item.delete", item_id: itemId });
    this.forgetItem(itemId);
  }

  /** Queued mode: request the translation of the oldest committed turn. */
  private pumpQueue() {
    if (!this.config.queuedResponses || this.requestEventId || !this.connected) return;
    while (this.pendingUserItems.length) {
      const head = this.pendingUserItems[0];
      const reason = this.gateReason(head);
      if (reason) {
        this.pendingUserItems.shift();
        const audioMs = this.itemAudioMs.get(head);
        this.emit({ type: "suppressed_microturn", ts: Date.now(), itemId: head, reason, audioMs });
        log(`[Translator] suppressed micro-turn item=${head} reason=${reason} audioMs=${audioMs ?? "?"}`, "translator");
        this.dropItem(head);
        continue;
      }
      this.requestEventId = `translate-${++this.requestSequence}`;
      this.sendJson({
        type: "response.create",
        event_id: this.requestEventId,
        response: {
          // Echoed back on the response: tells a late answer from the current one.
          metadata: { translate_request: this.requestEventId },
          // Later turns are already in the conversation: pin this response to its own.
          ...(this.pendingUserItems.length > 1 ? { input: [{ type: "item_reference", id: head }] } : {}),
        },
      });
      this.armRequestTimer();
      return;
    }
  }

  private clearRequestTimer() {
    if (this.requestTimer) clearTimeout(this.requestTimer);
    this.requestTimer = undefined;
  }

  private armRequestTimer() {
    this.clearRequestTimer();
    this.requestTimer = setTimeout(() => this.timeOutRequest(), TRANSLATE_TIMEOUT_MS);
    this.requestTimer.unref?.();
  }

  /** The provider never finished the requested translation: give up and move on. */
  private timeOutRequest() {
    this.requestTimer = undefined;
    if (!this.connected || !this.requestEventId) return;
    const request = this.requestEventId;
    const responseId = this.currentResponseId;
    this.requestEventId = undefined;
    this.currentResponseId = undefined;
    this.cancelOnCreate = false;
    this.responsesForHeadItem = 0;
    const sourceItemId = this.pendingUserItems.shift();
    if (responseId) this.abandonResponse(responseId);
    if (sourceItemId) this.dropItem(sourceItemId);
    this.translatedTranscript = "";
    this.audioOutBytes = 0;
    log(`[Translator] translate_timeout request=${request} item=${sourceItemId} responseId=${responseId ?? "none"}`, "translator");
    if (responseId) {
      this.emit({ type: "response_cancelled", ts: Date.now(), reason: "translate_timeout", sourceItemId, responseId });
    }
    this.pumpQueue();
  }

  private abandonResponse(responseId: string) {
    this.timedOutResponseIds.add(responseId);
    this.suppressedResponseIds.add(responseId);
    this.discardedResponseIds.delete(responseId);
    this.sendJson({ type: "response.cancel", response_id: responseId });
  }

  /** Drops an echo/empty turn whether it is queued, being requested or running. */
  private rejectTurn(itemId: string | undefined, reason: "prompt_echo" | "transcript_empty") {
    const ts = Date.now();
    const audioMs = itemId ? this.itemAudioMs.get(itemId) : undefined;
    const isHead = !itemId || this.pendingUserItems[0] === itemId;
    if (isHead && this.currentResponseId) {
      this.suppressMicroturnResponse({ ts, itemId, responseId: this.currentResponseId, reason, audioMs });
      return;
    }
    if (!itemId || !this.pendingUserItems.includes(itemId)) return;
    this.emit({ type: "suppressed_microturn", ts, itemId, reason, audioMs });
    log(`[Translator] suppressed micro-turn item=${itemId} reason=${reason} audioMs=${audioMs ?? "?"}`, "translator");
    if (!this.config.queuedResponses) {
      // The provider creates the response itself: suppress it when it appears.
      this.echoItems.add(itemId);
    } else if (isHead && this.requestEventId) {
      this.discardedItems.add(itemId);
      this.cancelOnCreate = true;
    } else {
      this.pendingUserItems = this.pendingUserItems.filter((id) => id !== itemId);
      this.dropItem(itemId);
    }
  }

  interrupt(): void {
    if (!this.connected) return;
    this.sendJson({ type: "input_audio_buffer.clear" });
    this.discardCommits = true;
    this.speechStartTs = undefined;
    this.speechEndTs = undefined;
    const running = this.requestEventId !== undefined || this.currentResponseId !== undefined;
    const current = running ? this.pendingUserItems[0] : undefined;
    for (const itemId of this.pendingUserItems.slice(running ? 1 : 0)) {
      this.discardedItems.add(itemId);
      this.dropItem(itemId);
    }
    this.pendingUserItems = current ? [current] : [];
    if (this.currentResponseId) {
      this.discardedResponseIds.add(this.currentResponseId);
      this.suppressedResponseIds.add(this.currentResponseId);
      this.sendJson({ type: "response.cancel" });
    } else if (this.requestEventId) {
      this.cancelOnCreate = true;
    }
    if (current) {
      this.discardedItems.add(current);
      this.sendJson({ type: "conversation.item.delete", item_id: current });
    }
    // The cancelled request still has to finish, or the queue would stay blocked.
    if (this.requestEventId) this.armRequestTimer();
    else this.clearRequestTimer();
  }

  private handleMessage(msg: any) {
    const t = msg.type as string;
    switch (t) {
      case "session.created":
        break;
      case "session.updated":
        this.readyEvent = {
          type: "ready",
          provider: "openai-realtime",
          model: this.model,
          voice: this.voice,
          instructions: this.instructions,
        };
        this.emit(this.readyEvent);
        break;
      case "input_audio_buffer.speech_started": {
        const ts = Date.now();
        this.speechStartTs = ts;
        this.speechEndTs = undefined;
        this.lastActiveSpeechTs = undefined;
        this.turnAudioChunksReceived = 0;
        this.speechEndToTurnEndMs = undefined;
        // A running response keeps its own latency marks.
        if (!this.currentResponseId) {
          this.firstAudioTs = undefined;
          this.firstTextTs = undefined;
        }
        if (msg.item_id && typeof msg.audio_start_ms === "number") {
          this.speechStartMsByItem.set(msg.item_id, msg.audio_start_ms);
        }
        // Attribute from the VAD prefix window (300ms) before speech_started.
        const prefixBytes = Math.round((300 / 1000) * this.config.inputFormat.sampleRateHz) * 2;
        this.turnInStartBytes = Math.max(0, this.totalInBytes - prefixBytes);
        this.emit({ type: "speech_started", ts });
        break;
      }
      case "input_audio_buffer.speech_stopped": {
        const ts = Date.now();
        this.speechEndTs = ts;
        if (msg.item_id && typeof msg.audio_end_ms === "number") {
          this.speechEndMsByItem.set(msg.item_id, msg.audio_end_ms);
        }
        if (typeof this.lastActiveSpeechTs === "number" && this.speechStartTs !== undefined && this.lastActiveSpeechTs >= this.speechStartTs) {
          this.speechEndToTurnEndMs = Math.max(0, ts - this.lastActiveSpeechTs);
        } else if (this.digitModeActive) {
          this.speechEndToTurnEndMs = DIGIT_MODE_VAD_SILENCE_MS;
        } else if (this.config.turnDetectionMode !== "semantic") {
          this.speechEndToTurnEndMs = this.currentVadSilenceMs;
        }
        this.turnInBytes = Math.max(0, this.totalInBytes - this.turnInStartBytes);
        this.emit({ type: "speech_stopped", ts });
        break;
      }
      case "input_audio_buffer.committed":
        // The user turn became a conversation item — queue it for response
        // attribution (see pendingUserItems).
        if (msg.item_id && this.discardCommits) {
          // Speech committed before the clear reached the provider.
          this.discardedItems.add(msg.item_id);
          this.dropItem(msg.item_id);
          break;
        }
        if (msg.item_id) {
          this.pendingUserItems.push(msg.item_id);
          // Snapshot audio duration at commit time for the micro-turn gate
          // (checked synchronously at response.created before any audio is
          // produced — bytesToMs converts the byte accumulator).
          // Length comes from the provider's own audio timestamps: event arrival
          // times (and the bytes counted between them) collapse when events bunch.
          const startMs = this.speechStartMsByItem.get(msg.item_id);
          const endMs = this.speechEndMsByItem.get(msg.item_id);
          this.speechStartMsByItem.delete(msg.item_id);
          this.speechEndMsByItem.delete(msg.item_id);
          const commitAudioMs = startMs !== undefined && endMs !== undefined
            ? Math.max(0, endMs - startMs)
            : this.turnInBytes
              ? this.bytesToMs(this.turnInBytes, this.config.inputFormat.sampleRateHz)
              : 0;
          this.itemTiming.set(msg.item_id, {
            speechStartTs: this.speechStartTs,
            speechEndTs: this.speechEndTs,
            speechEndToTurnEndMs: this.speechEndToTurnEndMs,
          });
          this.itemAudioMs.set(msg.item_id, commitAudioMs);
          // Silence-only energy gate: if real audio frames arrived during this turn
          // and NONE reached ACTIVE_SPEECH_RMS_THRESHOLD (including the 400ms VAD
          // prefix window), flag the turn so response.created cancels hallucinations.
          const hadSpeech = this.turnAudioChunksReceived === 0
            ? true
            : this.lastActiveSpeechTs !== undefined ||
              (this.lastAnyActiveSpeechTs !== undefined &&
                this.speechStartTs !== undefined &&
                this.lastAnyActiveSpeechTs >= this.speechStartTs - 400);
          this.itemHadSpeech.set(msg.item_id, hadSpeech);
          this.emit({ type: "input_committed", ts: Date.now(), itemId: msg.item_id });
          this.pumpQueue();
        }
        break;
      case "response.created": {
        const ts = Date.now();
        const rid = msg.response?.id as string | undefined;
        const request = msg.response?.metadata?.translate_request as string | undefined;
        if (request && request !== this.requestEventId) {
          if (rid) this.abandonResponse(rid);
          break;
        }
        this.currentResponseId = rid;
        if (this.config.queuedResponses) {
          this.firstAudioTs = undefined;
          this.firstTextTs = undefined;
        }
        if (this.cancelOnCreate && rid) {
          this.cancelOnCreate = false;
          this.discardedResponseIds.add(rid);
          this.suppressedResponseIds.add(rid);
          this.sendJson({ type: "response.cancel" });
          break;
        }
        const head = this.pendingUserItems[0];
        this.emit({ type: "response_created", ts, responseId: rid, sourceItemId: head });
        // Hard 1→1 invariant, checked live:
        if (!head) {
          this.emit({
            type: "invariant_violation",
            ts,
            code: "RESPONSE_WITHOUT_SOURCE_TURN",
            detail:
              "response created with no committed source turn pending — unsolicited/self-conversation output",
            responseId: rid,
          });
        } else {
          this.responsesForHeadItem += 1;
          if (this.responsesForHeadItem > 1) {
            this.emit({
              type: "invariant_violation",
              ts,
              code: "MULTIPLE_RESPONSES_FOR_TURN",
              detail: `response #${this.responsesForHeadItem} created for the same committed source turn`,
              itemId: head,
              responseId: rid,
            });
          }
          // Micro-turn gate (Run #3 forensic): if the committed audio is below
          // the minimum duration threshold, cancel the response immediately —
          // before any translated audio reaches the caller. The provider will
          // still emit response.done (cancelled) which consumes the FIFO item.
          // Queued mode applies the same gates before requesting a response.
          const reason = this.config.queuedResponses ? undefined : this.gateReason(head);
          if (reason) {
            this.suppressMicroturnResponse({
              ts,
              itemId: head,
              responseId: rid,
              reason,
              audioMs: this.itemAudioMs.get(head) ?? 0,
            });
          }
        }
        break;
      }
      case "conversation.item.input_audio_transcription.completed": {
        const transcript = msg.transcript as string | undefined;
        if (msg.item_id && this.discardedItems.has(msg.item_id)) break;
        if (transcript && isLikelyTranscriptionPromptHallucination(transcript)) {
          this.rejectTurn(msg.item_id, "prompt_echo");
          break;
        }
        if (transcript) {
          this.sourceTranscript = transcript;
          if (msg.item_id) this.transcriptsByItem.set(msg.item_id, transcript);
          this.emit({ type: "source_transcript", text: transcript, itemId: msg.item_id });
          // Digit dictation mode: force server_vad 1.5s when digits/numerals
          // are being dictated so pauses between digit groups do not split or cancel turns;
          // restore semantic_vad (or configured server_vad) on normal speech.
          if (!this.config.manualTurn) {
            const wantDigitMode = isNumericUtterance(transcript);
            const desiredSilence = wantDigitMode
              ? DIGIT_MODE_VAD_SILENCE_MS
              : (this.config.serverVadSilenceMs ?? DEFAULT_VAD_SILENCE_MS);
            if (wantDigitMode !== this.digitModeActive || desiredSilence !== this.currentVadSilenceMs) {
              this.digitModeActive = wantDigitMode;
              this.currentVadSilenceMs = desiredSilence;
              this.sendSessionUpdate();
            }
          }
        }
        // Secondary gate: if the transcription arrives while the response is
        // still in-flight (currentResponseId is set) and the text is completely
        // empty / whitespace, cancel before audio playback begins. This catches
        // short-audio turns that cleared the duration gate but produced no
        // intelligible text (e.g. an intake breath). Criterion is ONLY
        // empty/whitespace — NOT the 3-char heuristic — so that real one-word
        // answers ("Да", "OK") are never suppressed through this path.
        if (this.isEmptyTranscript(transcript) && msg.item_id) {
          if (this.config.queuedResponses) this.rejectTurn(msg.item_id, "transcript_empty");
          else if (this.currentResponseId && this.pendingUserItems[0] === msg.item_id) {
            this.rejectTurn(msg.item_id, "transcript_empty");
          }
        }
        break;
      }
      case "response.output_audio.delta":
      case "response.audio.delta":
        if (msg.delta) {
          if ((this.config.outputMode ?? "audio") === "text") {
            this.emit({
              type: "error",
              message: "Text-only Translator received unexpected audio output",
              fatal: true,
            });
            break;
          }
          this.checkOutputAfterDone(msg.response_id);
          // Local discard: provider propagation delay after response.cancel can
          // deliver audio deltas that arrive before the server acknowledges the
          // cancellation. Drop them silently — do not play hallucinated audio.
          if (msg.response_id && this.suppressedResponseIds.has(msg.response_id)) break;
          if (!this.firstAudioTs) this.firstAudioTs = Date.now();
          this.audioOutBytes += Buffer.byteLength(msg.delta, "base64");
          this.emit({ type: "translated_audio", base64: msg.delta, responseId: msg.response_id });
        }
        break;
      case "response.output_audio_transcript.delta":
      case "response.audio_transcript.delta":
      case "response.output_text.delta":
      case "response.text.delta":
        if (msg.delta) {
          this.checkOutputAfterDone(msg.response_id);
          if (msg.response_id && this.suppressedResponseIds.has(msg.response_id)) break;
          this.translatedTranscript += msg.delta;
          if (!this.firstTextTs) this.firstTextTs = Date.now();
          this.emit({ type: "translated_transcript_delta", text: msg.delta, responseId: msg.response_id });
        }
        break;
      case "response.output_audio_transcript.done":
      case "response.audio_transcript.done":
      case "response.output_text.done":
      case "response.text.done": {
        const text = msg.transcript || msg.text;
        if (text) {
          this.checkOutputAfterDone(msg.response_id);
          if (msg.response_id && this.suppressedResponseIds.has(msg.response_id)) break;
          this.translatedTranscript = text;
          if (!this.firstTextTs) this.firstTextTs = Date.now();
          this.emit({ type: "translated_transcript_done", text, responseId: msg.response_id });
        }
        break;
      }
      case "response.done": {
        const st = msg.response?.status;
        const details = msg.response?.status_details || {};
        const cancelled = st === "cancelled";
        const responseId = (msg.response?.id as string | undefined) ?? this.currentResponseId;
        // A given-up response must not consume the turn that replaced it.
        if (responseId && this.timedOutResponseIds.delete(responseId)) {
          this.finishedResponseIds.add(responseId);
          this.suppressedResponseIds.delete(responseId);
          break;
        }
        this.clearRequestTimer();
        if (responseId) {
          this.finishedResponseIds.add(responseId);
          // Bench sessions are short; cap defensively anyway.
          if (this.finishedResponseIds.size > 1000) this.finishedResponseIds.clear();
        }
        this.currentResponseId = undefined;
        this.requestEventId = undefined;
        this.responsesForHeadItem = 0;
        // Attribute this response to the oldest pending user item (FIFO).
        // Cancelled responses consume their item too — the interrupting
        // utterance gets its own response later. An empty queue leaves the
        // attribution honestly undefined (e.g. a truly unsolicited response).
        const sourceItemId = this.pendingUserItems.shift();
        const timing = sourceItemId ? this.itemTiming.get(sourceItemId) : undefined;
        const audioMs = sourceItemId ? this.itemAudioMs.get(sourceItemId) : undefined;
        if (sourceItemId) this.forgetItem(sourceItemId);
        if (responseId && this.discardedResponseIds.delete(responseId)) {
          this.suppressedResponseIds.delete(responseId);
          this.sourceTranscript = "";
          this.translatedTranscript = "";
          this.audioOutBytes = 0;
          this.turnInBytes = 0;
          this.pumpQueue();
          break;
        }
        // Release the suppression record for this response (no longer needed
        // once response.done arrives — any stale audio deltas after this point
        // are already caught by finishedResponseIds / OUTPUT_AFTER_RESPONSE_DONE).
        if (responseId) this.suppressedResponseIds.delete(responseId);
        if (st && st !== "completed") {
          log(
            `[Translator] response.done status=${st} details=${this.config.manualTurn ? "[meeting details omitted]" : JSON.stringify(details)}`,
            "translator",
          );
          if (cancelled) {
            // Structured forensic event — the stand records playback state
            // and classifies it (VALID_BARGE_IN / FALSE_PREMATURE_CANCEL /
            // PLAYBACK_FEEDBACK / UNKNOWN). Not an error.
            this.emit({
              type: "response_cancelled",
              ts: Date.now(),
              reason: String(details.reason || "unknown"),
              sourceItemId,
              responseId,
            });
          } else {
            this.emit({
              type: "error",
              message: `response ${st}: ${JSON.stringify(details)}`,
              fatal: false,
            });
          }
        }
        if (
          (this.config.outputMode ?? "audio") === "text" &&
          st === "completed" &&
          !this.translatedTranscript.trim()
        ) {
          log(
            `[Translator] text-only response completed without translated text (responseId=${responseId || "none"}, sourceItemId=${sourceItemId || "none"}); ignoring empty turn`,
            "translator",
          );
          this.emit({
            type: "error",
            message: "Text-only Translator response completed without translated text",
            fatal: false,
          });
        }
        const usage = msg.response?.usage;
        const speechStartTs = timing ? timing.speechStartTs : this.speechStartTs;
        const speechEndTs = timing ? timing.speechEndTs : this.speechEndTs;
        const metrics: TranslationTurnMetrics = {
          turnIndex: this.turnIndex++,
          speechStartTs,
          speechEndTs,
          firstTranslatedAudioTs: this.firstAudioTs,
          firstTranslatedTextTs: this.firstTextTs,
          latencyMs:
            speechEndTs && this.firstAudioTs ? this.firstAudioTs - speechEndTs : undefined,
          textLatencyMs:
            speechEndTs && this.firstTextTs ? this.firstTextTs - speechEndTs : undefined,
          speechEndToTurnEndMs: timing ? timing.speechEndToTurnEndMs : this.speechEndToTurnEndMs,
          turnDetectionMode: this.digitModeActive
            ? "server_digit"
            : this.config.turnDetectionMode === "semantic" ? "semantic" : "server",
          // Attributed turns read strictly by item id; if the transcription
          // has not arrived yet this is honestly undefined (the client
          // reconciles late transcripts via sourceItemId). Only unattributed
          // responses fall back to the mutable latest-transcript field.
          sourceTranscript: sourceItemId
            ? this.transcriptsByItem.get(sourceItemId)
            : this.sourceTranscript || undefined,
          translatedTranscript: this.translatedTranscript || undefined,
          provider: "openai-realtime",
          model: this.model,
          voice: this.voice,
          audioInMs: audioMs || (this.turnInBytes
            ? this.bytesToMs(this.turnInBytes, this.config.inputFormat.sampleRateHz)
            : undefined),
          audioOutMs: this.audioOutBytes
            ? this.bytesToMs(this.audioOutBytes, this.config.outputFormat.sampleRateHz)
            : undefined,
          usage: usage || undefined,
          estimatedCostUsd: estimateTurnCostUsd(this.model, usage),
          cancelled: cancelled || undefined,
          responseStatus: st,
          cancelReason: cancelled ? String(details.reason || "unknown") : undefined,
          sourceItemId,
          responseId,
        };
        // Reset per-turn accumulators.
        this.sourceTranscript = "";
        this.translatedTranscript = "";
        this.audioOutBytes = 0;
        this.turnInBytes = 0;
        this.emit({ type: "turn_completed", metrics });
        this.pumpQueue();
        break;
      }
      case "conversation.item.input_audio_transcription.failed":
        this.emit({
          type: "error",
          message: `input transcription failed: ${JSON.stringify(msg.error || {})}`,
          fatal: false,
        });
        break;
      case "error":
        // Lost race with response.done: nothing left to cancel.
        if (msg.error?.code === "response_cancel_not_active") {
          log("[Translator] response.cancel arrived after the response finished", "translator");
          break;
        }
        if (this.requestEventId && msg.error?.event_id === this.requestEventId) {
          this.clearRequestTimer();
          this.requestEventId = undefined;
          this.cancelOnCreate = false;
          const failed = this.pendingUserItems.shift();
          if (failed) this.dropItem(failed);
          this.pumpQueue();
        }
        log(`[Translator] OpenAI error: ${this.config.manualTurn ? "[meeting details omitted]" : JSON.stringify(msg.error)}`, "translator");
        this.emit({ type: "error", message: JSON.stringify(msg.error || {}), fatal: false });
        break;
      default:
        if (process.env.TRANSLATOR_SPIKE_DEBUG && !this.config.manualTurn) {
          log(`[Translator] event ${t}: ${JSON.stringify(msg).slice(0, 300)}`, "translator");
        }
        break;
    }
  }

  async stop(): Promise<void> {
    this.clearRequestTimer();
    if (this.ws && this.ws.readyState === WebSocket.OPEN) {
      this.ws.close(1000, "client stop");
    }
    this.connected = false;
  }

  cancel(): void {
    if (this.ws) {
      try { this.ws.terminate(); } catch {}
    }
    this.connected = false;
    this.emit({ type: "closed" });
  }
}

export const openaiRealtimeTranslationProvider: RealtimeTranslationProvider = {
  name: "openai-realtime",
  async startSession(config: RealtimeTranslationConfig): Promise<RealtimeTranslationSession> {
    if (!process.env.OPENAI_API_KEY) {
      throw new Error("OPENAI_API_KEY is not set — cannot start translation session");
    }
    const session = new OpenAIRealtimeTranslationSession(config);
    await session.connect();
    return session;
  },
};
