// Provider-agnostic realtime voice translation boundary.
//
// Core code (and any future Translator screen / call integration) must depend
// ONLY on the types in this file — never on OpenAI-specific sessions, events
// or wire objects. OpenAI Realtime is just the first adapter behind this
// contract (see openaiRealtimeTranslator.ts).

/** PCM16 little-endian mono is the only encoding in the v1 contract. */
export interface AudioFormat {
  encoding: "pcm16";
  sampleRateHz: number;
}

export interface RealtimeTranslationConfig {
  /** Bench teardown may cancel an in-flight provider handshake. */
  signal?: AbortSignal;
  /** Copilot-only instruction-to-spoken-reply prompt; omitted for Translator. */
  instructionsOverride?: string;
  /**
   * Bidirectional language pair (ISO 639-1), e.g. ["ru", "en"].
   * The provider auto-detects which side is being spoken and translates
   * into the other language.
   */
  languages: [string, string];
  /** "auto" (default) or a hint for the expected source language. */
  sourceLangHint?: "auto" | string;
  /** Optional transcription prompt / vocabulary hint for input STT. */
  transcriptionPrompt?: string;
  /**
   * Directed mode: translate EVERY utterance into this language (ISO 639-1).
   * Mixed-language input must yield ONE utterance in this language.
   * When unset, the provider runs bidirectional pair mode over `languages`.
   */
  outputLanguage?: string;
  /** Immutable output modality for the lifetime of this session. Defaults to audio. */
  outputMode?: "audio" | "text";
  /**
   * Minimum input duration for a translated response. Defaults to the
   * Translator noise gate (700ms); 0 disables only the duration gate.
   * The empty-transcript gate remains active.
   */
  microturnMinAudioMs?: number;
  /** Opt-in bounded meeting utterance. Other consumers retain server VAD. */
  manualTurn?: boolean;
  /** Turn detection strategy for normal (non-digit) speech. */
  turnDetectionMode?: "semantic" | "server";
  /**
   * New speech never cancels a translation: the provider neither interrupts nor
   * auto-creates responses, and committed turns are translated one after another.
   */
  queuedResponses?: boolean;
  /** Eagerness for semantic_vad (defaults to "medium"). */
  semanticEagerness?: "low" | "medium" | "high" | "auto";
  /** Silence duration (ms) when turnDetectionMode is "server". */
  serverVadSilenceMs?: number;
  /** Activation threshold for server_vad (0..1; default 0.6). */
  serverVadThreshold?: number;
  /** OpenAI Realtime input audio noise reduction profile ("near_field", "far_field", or "none"). */
  noiseReduction?: "near_field" | "far_field" | "none";
  /** Opt-in provider-side output bound, used by meeting spend reservations. */
  maxOutputTokens?: number;
  /** Optional model for isolated benchmark sessions; normal sessions use the provider default. */
  model?: string;
  /** Provider-specific output voice id. Optional; provider picks a default. */
  voice?: string;
  inputFormat: AudioFormat;
  outputFormat: AudioFormat;
}

/** Per-turn metrics. Timestamps are epoch ms measured on OUR side. */
export interface TranslationTurnMetrics {
  turnIndex: number;
  speechStartTs?: number;
  speechEndTs?: number;
  firstTranslatedAudioTs?: number;
  firstTranslatedTextTs?: number;
  /** speechEnd -> first translated audio, ms (the headline latency metric). */
  latencyMs?: number;
  /** speechEnd -> first translated text delta, ms. */
  textLatencyMs?: number;
  /** Last active speech audio frame -> VAD turn end (speech_stopped), ms. */
  speechEndToTurnEndMs?: number;
  /** Active turn detection mode when this turn completed. */
  turnDetectionMode?: "semantic" | "server" | "server_digit";
  sourceTranscript?: string;
  translatedTranscript?: string;
  provider: string;
  model: string;
  voice?: string;
  /** Approx audio durations, ms (derived from byte counts of PCM streams). */
  audioInMs?: number;
  audioOutMs?: number;
  /** Raw usage as reported by the provider (token counts etc). */
  usage?: Record<string, unknown>;
  /** Estimated cost in USD for this turn (undefined if not computable). */
  estimatedCostUsd?: number;
  /** True when the provider cancelled this response (e.g. barge-in). */
  cancelled?: boolean;
  /** Provider terminal status; only "completed" is safe to expose for auto-speak. */
  responseStatus?: string;
  /** Provider-reported cancellation reason (e.g. "turn_detected"). */
  cancelReason?: string;
  /**
   * Stable correlation id of the user input item this response answered
   * (provider conversation item id). Lets evidence tooling match source
   * utterance → translation/cancellation without event-order guessing.
   */
  sourceItemId?: string;
  /** Provider response id for this turn (correlates output events). */
  responseId?: string;
}

/**
 * Hard 1→1 invariant violations detected live by the adapter (forensic Run #2):
 * - RESPONSE_WITHOUT_SOURCE_TURN: a response was created with NO committed
 *   source turn awaiting translation (self-conversation / unsolicited output).
 * - MULTIPLE_RESPONSES_FOR_TURN: more than one response was created for one
 *   committed source turn (breaks "one source utterance → one translation").
 * - OUTPUT_AFTER_RESPONSE_DONE: audio/text output arrived for a response that
 *   already finished or was cancelled (cancelled response kept talking).
 */
export type InvariantViolationCode =
  | "RESPONSE_WITHOUT_SOURCE_TURN"
  | "MULTIPLE_RESPONSES_FOR_TURN"
  | "OUTPUT_AFTER_RESPONSE_DONE";

export type TranslationEvent =
  | { type: "session_usage"; requestedModel: string; actualModel: string | null;
      protocol: "live"; transport: "websocket"; voice: string; settings: object;
      usageSeconds: number | null; rateUsdPerMinute: number; estimatedCostUsd: number | null; measurementBoundary: string }
  | { type: "ready"; provider: string; model: string; voice?: string; instructions: string }
  | { type: "speech_started"; ts: number }
  | { type: "speech_stopped"; ts: number }
  /** A user input turn was committed as a conversation item (forensic log). */
  | { type: "input_committed"; ts: number; itemId: string }
  /** The provider started generating a response (forensic log). */
  | { type: "response_created"; ts: number; responseId?: string; sourceItemId?: string }
  /** Translated audio chunk in the configured outputFormat, base64. */
  | { type: "translated_audio"; base64: string; responseId?: string }
  | { type: "source_transcript"; text: string; itemId?: string; startMs?: number; endMs?: number }
  | { type: "translated_transcript_delta"; text: string; responseId?: string; startMs?: number; endMs?: number }
  | { type: "translated_transcript_done"; text: string; responseId?: string }
  | { type: "turn_completed"; metrics: TranslationTurnMetrics }
  /** A response was cancelled by the provider (forensic evidence, not fatal). */
  | { type: "response_cancelled"; ts: number; reason: string; sourceItemId?: string; responseId?: string }
  /** Hard 1→1 invariant broken — structured forensic evidence, never silent. */
  | {
      type: "invariant_violation";
      ts: number;
      code: InvariantViolationCode;
      detail: string;
      itemId?: string;
      responseId?: string;
    }
  /**
   * A committed source turn was detected as a micro-turn (noise / breath /
   * fragment) and the response was cancelled before any audio was produced.
   * Reason "audio_too_short": the captured audio was below the minimum
   * duration threshold (MICROTURN_MIN_AUDIO_MS). Reason "transcript_empty":
   * the input transcription arrived while the response was still in-flight
   * and contained no meaningful text.
   */
  | {
      type: "suppressed_microturn";
      ts: number;
      itemId?: string;
      responseId?: string;
      reason: "audio_too_short" | "transcript_empty" | "silence_only" | "prompt_echo";
      audioMs?: number;
    }
  | { type: "error"; message: string; fatal: boolean }
  | { type: "closed" };

export interface RealtimeTranslationSession {
  /**
   * Owner button pressed: drop buffered input and cancel the current response
   * without closing the connection. Late events of dropped turns are swallowed.
   */
  interrupt?(): void;
  /** Streams raw input audio (config.inputFormat). Safe to call before ready. */
  sendAudio(chunk: Buffer): void;
  /** Optional explicit commit for a buffered, manually bounded utterance. */
  commitInput?(): void;
  /** Graceful stop: flush and close. */
  stop(): Promise<void>;
  /** Immediate teardown (no flush). */
  cancel(): void;
  onEvent(cb: (ev: TranslationEvent) => void): void;
}

export interface RealtimeTranslationProvider {
  readonly name: string;
  startSession(config: RealtimeTranslationConfig): Promise<RealtimeTranslationSession>;
}
