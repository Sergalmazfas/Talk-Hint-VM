// Isolated PSTN translator bridge.  It intentionally does not import the Hint
// websocket handler or Deepgram: translator calls have their own media path.
import type WebSocket from "ws";
import { performance } from "node:perf_hooks";
import {
  DEFAULT_SERVER_VAD_SILENCE_MS,
  openaiRealtimeTranslationProvider,
  resolveTranslatorTurnDetectionMode,
} from "./openaiRealtimeTranslator";
import type {
  RealtimeTranslationConfig, RealtimeTranslationProvider, RealtimeTranslationSession, TranslationTurnMetrics,
} from "./provider";
import { tlog } from "./logger";
import { storage } from "../storage";
import {
  isSafeEnglishTranslation, synthesizeCloneSpeech, synthesizeCartesiaCloneSpeech,
  resolveTranslatorElevenLabsModel,
  type TranslatorCloneProvider,
} from "./cloneSpeech";
import {
  createCartesiaStreamClient,
  isSafeEnglishDelta,
  type CartesiaStreamClient,
  type CartesiaStreamFactory,
} from "./cartesiaStream";
import {
  createElevenLabsStreamClient,
  type ElevenLabsStreamFactory,
} from "./elevenLabsStream";
import { generateDtmfMulawFrames, isValidDtmfDigits } from "./dtmfTone";
import { createRingbackPlayer, type RingbackPlayer } from "./ringbackTone";
import {
  DIGIT_GROUP_PAUSE_ULAW_BYTES,
  DIGIT_STT_HOLD_MS,
  MAX_SPOKEN_DIGITS_FOR_BYPASS,
  RU_PHONE_SHORT_TRANSCRIPTION_PROMPT,
  expandPhoneNumbersToEnglishWords,
  extractDigitsFromSpokenText,
  formatDigitsSpokenEnglish,
  formatDigitsSpokenEnglishGroups,
  hasFourOrMoreDigitsOrNumerals,
  isLikelyTranscriptionPromptHallucination,
  isNumericUtterance,
  mergeModelTextWithSttDigits,
  normalizeSpeakDigitsInput,
  textContainsPotentialDigits,
} from "./digitMode";

const RATE = 24_000;
const MODEL = process.env.TRANSLATOR_SPIKE_MODEL || "gpt-realtime";
const MULAW_DECODE = new Int16Array(256);
for (let i = 0; i < 256; i++) {
  const x = ~i, sign = x & 0x80, exponent = (x >> 4) & 7, mantissa = x & 15;
  MULAW_DECODE[i] = (sign ? -1 : 1) * ((((mantissa << 3) + 0x84) << exponent) - 0x84);
}

export type TranslatorLeg = "owner" | "guest";
export type TranslatorGuestStatus =
  | "dialing"
  | "ringing"
  | "answered"
  | "busy"
  | "no_answer"
  | "ended";
export interface TranslatorGuestStatusEntry {
  status: TranslatorGuestStatus;
  rawStatus: string;
  at: number;
}
export function mapTwilioGuestStatus(rawStatus: string): TranslatorGuestStatus | null {
  switch (String(rawStatus || "").toLowerCase()) {
    case "queued":
    case "initiated":
      return "dialing";
    case "ringing":
      return "ringing";
    case "in-progress":
    case "answered":
      return "answered";
    case "busy":
      return "busy";
    case "no-answer":
      return "no_answer";
    case "completed":
    case "canceled":
    case "failed":
      return "ended";
    default:
      return null;
  }
}
export function oppositeTranslatorLeg(leg: TranslatorLeg): TranslatorLeg {
  return leg === "owner" ? "guest" : "owner";
}
export type TranslatorAudioKind = "original" | "translation";
export type TranslatorVoicePreference = "male" | "female";
export type TranslatorPlaybackPreference = "voice" | "text";
export interface TranslatorVoices { owner: "cedar" | "marin"; guest: "cedar" | "marin" }
const FEMALE_TRANSLATOR_VOICES: TranslatorVoices = { owner: "marin", guest: "cedar" };
export function resolveTranslatorVoices(value: unknown): {
  preference: TranslatorVoicePreference;
  voices: TranslatorVoices;
} {
  if (value === "male") return { preference: "male", voices: { owner: "cedar", guest: "marin" } };
  return { preference: "female", voices: { ...FEMALE_TRANSLATOR_VOICES } };
}
export function resolveTranslatorPlayback(value: unknown): TranslatorPlaybackPreference {
  return value === "text" ? "text" : "voice";
}
/**
 * Production PSTN routing is intentionally asymmetric. Owner monitors the
 * exact English translation delivered to Guest; Guest never hears either
 * Russian source audio or their own Russian translation.
 */
export function translatorAudioDestinations(
  sourceLeg: TranslatorLeg,
  kind: TranslatorAudioKind,
): TranslatorLeg[] {
  if (kind === "original") return sourceLeg === "guest" ? ["owner"] : [];
  return sourceLeg === "owner" ? ["guest", "owner"] : ["owner"];
}
export interface TranslatorCall {
  id: string; ownerId: string; ownerCallSid: string; guestNumber: string;
  callerId: string; baseUrl: string;
  /** Server-only immutable owner clone selected by the signed Twilio route. */
  cloneVoiceId?: string;
  /** Server-selected provider, snapshotted before the guest leg is created. */
  cloneProvider?: TranslatorCloneProvider;
  voicePreference?: TranslatorVoicePreference;
  voices?: TranslatorVoices;
  playbackPreference?: TranslatorPlaybackPreference;
}
export interface TranslatorDialer {
  createGuestLeg(call: TranslatorCall): Promise<{ sid: string }>;
  hangup?(callSid: string): Promise<void>;
}
type RegisteredTranslatorCall = TranslatorCall & {
  voicePreference: TranslatorVoicePreference;
  voices: TranslatorVoices;
  playbackPreference: TranslatorPlaybackPreference;
  cloneProvider: TranslatorCloneProvider;
};
const calls = new Map<string, RegisteredTranslatorCall>();
type ActiveLeg = { ws: WebSocket; streamSid: string; session?: RealtimeTranslationSession };
type CartesiaStreamTurn = {
  responseId: string;
  sourceItemId: string;
  speechStoppedAtMs: number | null;
  firstDeltaAtMs: number | null;
  firstByteAtMs: number | null;
  firstTwilioPacketAtMs: number | null;
  translationDoneAtMs: number | null;
  pendingWord: string;
  sentAnyText: boolean;
  textDone: boolean;
  audioDone: boolean;
  cancelled: boolean;
  playbackStarted: boolean;
  playbackToken?: string;
  /** True while holding a 4+ digit translation until STT arrives (max 1.5s) to prevent double voicing. */
  holdingForStt?: boolean;
  sttHoldTimer?: ReturnType<typeof setTimeout> | null;
  audioChunks: Buffer[];
  totalAudioBytes: number;
  error?: Error;
  notify?: () => void;
};
type CloneTimingEntry = {
  provider: TranslatorCloneProvider;
  model: string;
  format: "ulaw_8000";
  streaming?: boolean;
  responseId: string;
  speechStoppedAtMs?: number | null;
  firstDeltaAtMs?: number | null;
  firstByteAtMs?: number | null;
  firstTwilioPacketAtMs?: number | null;
  translationDoneAtMs: number | null;
  speechToFirstDeltaMs?: number | null;
  speechToFirstByteMs?: number | null;
  speechToFirstPacketMs?: number | null;
  firstByteMs: number | null;
  firstTwilioPacketMs: number;
  audioBytes: number;
  maxPacketGapMs?: number;
  gapsOver40Ms?: number;
};
type BridgeState = {
  legs: Map<TranslatorLeg, ActiveLeg>;
  turns: Array<TranslationTurnMetrics & { leg: TranslatorLeg }>;
  errors: string[];
  failed: boolean;
  finalized: boolean;
  expiresAt: number;
  startedLegs: Set<TranslatorLeg>;
  guestStartRequested: boolean;
  guestCallSid?: string;
  guestStatuses: TranslatorGuestStatusEntry[];
  lastGuestStatus?: TranslatorGuestStatus;
  ringback?: RingbackPlayer;
  digitDictation?: {
    digits: string;
    sources: string[];
    itemIds: string[];
    heldModelTurns: Array<{
      responseId: string;
      sourceItemId: string;
      text: string;
      metrics: TranslationTurnMetrics;
    }>;
    speechStartTs?: number;
    timer: ReturnType<typeof setTimeout> | null;
  };
  digitHeldItems: Set<string>;
  digitBypassItems: Set<string>;
  digitBypassResponses: Set<string>;
  passthroughToggle?: {
    changedAtMs: number;
    deferred?: ReturnType<typeof setTimeout>;
  };
  passthrough?: {
    on: boolean;
    startedAtMs: number;
    framesForwarded: number;
    timer: ReturnType<typeof setTimeout> | null;
  };
  transcriptsByItem: Map<string, string>;
  ownerPlaybackTokens: Set<string>;
  translationPlaybackTokenByLeg: Map<TranslatorLeg, string>;
  guestOriginal: { speaking: boolean; preRoll: string[]; playbackToken?: string };
  playbackSequence: number;
  ownerLastSpeechStoppedAtMs?: number;
  cloneQueue: Array<{ responseId: string; sourceItemId: string; text: string; translationDoneAtMs: number }>;
  cloneTimings: CloneTimingEntry[];
  /** Response ids of phrases dropped unvoiced because the playback queue was full. */
  overflowDropped: string[];
  cloneSynthesisActive: boolean;
  cloneCurrentResponseId?: string;
  cloneTextByResponse: Map<string, string>;
  cloneSourceByResponse: Map<string, string>;
  cloneCancelledResponses: Set<string>;
  clonePlaybackStarted: boolean;
  cloneCurrentPlaybackToken?: string;
  cloneCancelledCount: number;
  cloneCancelledDuringPlaybackCount: number;
  cloneMarkWaiters: Map<string, () => void>;
  cloneAbortController?: AbortController;
  cartesiaClient?: CartesiaStreamClient;
  cartesiaTurnsByResponse: Map<string, CartesiaStreamTurn>;
  cartesiaPlaybackQueue: CartesiaStreamTurn[];
  cartesiaPlaybackActive: boolean;
  cartesiaActivePlaybackTurn?: CartesiaStreamTurn;
  cartesiaPlaybackAbortController?: AbortController;
};
const activeCalls = new Map<string, BridgeState>();
const terminationHandlers = new Map<string, (failed: boolean, reason?: string) => void>();
const feedSubscribers = new Map<string, Set<WebSocket>>();
let cloneSynthesizer = synthesizeCloneSpeech;
let customCloneSynthesizer: typeof synthesizeCloneSpeech | undefined;
let cartesiaCloneSynthesizer = synthesizeCartesiaCloneSpeech;
let cartesiaStreamFactory: CartesiaStreamFactory = () => createCartesiaStreamClient();
let elevenLabsStreamFactory: ElevenLabsStreamFactory = (voiceId, modelId) =>
  createElevenLabsStreamClient(voiceId, undefined, modelId);
export function configureTranslatorCloneSynthesizer(
  synthesizer: typeof synthesizeCloneSpeech | undefined,
) {
  customCloneSynthesizer = synthesizer;
  cloneSynthesizer = synthesizer || synthesizeCloneSpeech;
}
export function configureTranslatorCartesiaCloneSynthesizer(
  synthesizer: typeof synthesizeCartesiaCloneSpeech | undefined,
) {
  cartesiaCloneSynthesizer = synthesizer || synthesizeCartesiaCloneSpeech;
}
export function configureTranslatorCartesiaStreamFactory(
  factory: CartesiaStreamFactory | undefined,
) {
  cartesiaStreamFactory = factory || (() => createCartesiaStreamClient());
}
export function configureTranslatorElevenLabsStreamFactory(
  factory: ElevenLabsStreamFactory | undefined,
) {
  elevenLabsStreamFactory = factory || ((voiceId, modelId) => createElevenLabsStreamClient(voiceId, undefined, modelId));
}
function useStreamingClone(call: RegisteredTranslatorCall): boolean {
  if (!call.cloneVoiceId) return false;
  if (call.cloneProvider === "cartesia") return true;
  // In real Dev/Prod calls ElevenLabs always uses WebSocket stream-input; legacy buffered
  // path is only entered if a unit test explicitly injects configureTranslatorCloneSynthesizer.
  return !customCloneSynthesizer;
}
function createStreamingCloneClient(call: RegisteredTranslatorCall): CartesiaStreamClient {
  if (call.cloneProvider === "cartesia") return cartesiaStreamFactory();
  return elevenLabsStreamFactory(call.cloneVoiceId!, resolveTranslatorElevenLabsModel());
}
export function subscribeTranslatorFeed(userId: string, ws: WebSocket) {
  const set = feedSubscribers.get(userId) || new Set<WebSocket>();
  set.add(ws); feedSubscribers.set(userId, set);
  ws.on("close", () => { set.delete(ws); if (!set.size) feedSubscribers.delete(userId); });
  // Immediately replay current guest call status if a translator call is already active.
  for (const call of Array.from(calls.values())) {
    if (call.ownerId !== userId) continue;
    const state = activeCalls.get(call.id);
    const latest = state?.guestStatuses[state.guestStatuses.length - 1];
    if (state && !state.finalized && latest && ws.readyState === ws.OPEN) {
      ws.send(JSON.stringify({
        type: "guest_status",
        callSid: call.ownerCallSid,
        status: latest.status,
        rawStatus: latest.rawStatus,
        at: latest.at,
      }));
      break;
    }
  }
}
function sendFeed(userId: string, event: object) {
  const encoded = JSON.stringify(event);
  for (const ws of Array.from(feedSubscribers.get(userId) || [])) if (ws.readyState === ws.OPEN) ws.send(encoded);
}
function recordGuestStatus(
  call: RegisteredTranslatorCall,
  state: BridgeState,
  status: TranslatorGuestStatus,
  rawStatus: string,
) {
  if (state.finalized) return;
  const last = state.guestStatuses[state.guestStatuses.length - 1];
  if (last && last.status === status) return;
  const entry: TranslatorGuestStatusEntry = { status, rawStatus, at: Date.now() };
  state.guestStatuses.push(entry);
  state.lastGuestStatus = status;
  sendFeed(call.ownerId, {
    type: "guest_status",
    callSid: call.ownerCallSid,
    status: entry.status,
    rawStatus: entry.rawStatus,
    at: entry.at,
  });
  if (status === "dialing" || status === "ringing") {
    if (!state.legs.has("guest")) {
      state.ringback?.start();
    }
  } else {
    state.ringback?.stop(true);
  }
  void storage.mergeCallMetadataByCallSid(call.ownerCallSid, {
    mode: "translator",
    translatorGuestStatus: entry.status,
    translatorGuestStatuses: state.guestStatuses,
  });
}
let dialer: TranslatorDialer | undefined;
export function configureTranslatorDialer(value: TranslatorDialer) { dialer = value; }
const CALL_TTL_MS = 5 * 60_000;
export function expireTranslatorCall(id: string): boolean {
  const state = activeCalls.get(id);
  if (state) {
    terminationHandlers.get(id)?.(true, "Translator call expired before both legs connected");
    return true;
  }
  return calls.delete(id);
}
export function registerTranslatorCall(call: TranslatorCall) {
  const resolved = call.voices && call.voicePreference
    ? { preference: call.voicePreference, voices: { ...call.voices } }
    : resolveTranslatorVoices(call.voicePreference);
  calls.set(call.id, {
    ...call,
    voicePreference: resolved.preference,
    voices: { ...resolved.voices },
    playbackPreference: resolveTranslatorPlayback(call.playbackPreference),
    cloneProvider: call.cloneProvider === "cartesia" ? "cartesia" : "elevenlabs",
  });
  const timer: any = setTimeout(() => {
    const state = activeCalls.get(call.id);
    if (state && state.expiresAt <= Date.now()) {
      expireTranslatorCall(call.id);
    } else if (!state) {
      expireTranslatorCall(call.id);
    }
  }, CALL_TTL_MS);
  timer.unref?.();
}
export function getTranslatorCall(id: string) { return calls.get(id); }

export type TranslatorDtmfResult =
  | { ok: true; digits: string; framesSent: number }
  | { ok: false; code: "invalid_digits" | "call_not_found" | "guest_not_connected"; error: string };

export const PASSTHROUGH_AUTO_STOP_MS = 30_000;
/** "Speak myself" never switches twice within this window (double-tap guard). */
export const PASSTHROUGH_MIN_TOGGLE_MS = 1_000;
/** Translated phrases waiting for playback; beyond this the oldest is dropped. */
const CLONE_QUEUE_LIMIT = 8;

export type TranslatorPassthroughResult =
  | { ok: true; on: boolean; framesForwarded?: number; deferred?: boolean }
  | { ok: false; code: "invalid_body" | "call_not_found" | "guest_not_connected"; error: string };

function stopTranslatorPassthrough(
  call: RegisteredTranslatorCall,
  state: BridgeState,
  autoStopped: boolean,
): number {
  const pt = state.passthrough;
  if (!pt || !pt.on) return 0;
  if (pt.timer) {
    clearTimeout(pt.timer);
    pt.timer = null;
  }
  pt.on = false;
  state.passthroughToggle = { ...state.passthroughToggle, changedAtMs: Date.now() };
  const framesForwarded = pt.framesForwarded;
  const now = Date.now();
  const label = "YOU (сам, EN): живой голос";
  const syntheticId = `passthrough-${now}-${Math.random().toString(36).slice(2, 7)}`;
  const ownerTurnIndex = state.turns.filter(t => t.leg === "owner").length;
  const metrics: TranslationTurnMetrics = {
    provider: "openai-realtime",
    model: MODEL,
    turnIndex: ownerTurnIndex,
    speechStartTs: pt.startedAtMs,
    speechEndTs: now,
    sourceItemId: syntheticId,
    sourceTranscript: label,
    translatedTranscript: label,
    responseId: syntheticId,
    responseStatus: "completed",
  };
  state.turns.push({ ...metrics, leg: "owner" });
  persistDirectTurn(call, state);
  sendFeed(call.ownerId, {
    type: "passthrough_state",
    callSid: call.ownerCallSid,
    on: false,
    autoStopped,
    framesForwarded,
  });
  sendFeed(call.ownerId, {
    type: "source_transcript",
    callSid: call.ownerCallSid,
    leg: "owner",
    text: label,
    translatedTranscript: label,
    itemId: syntheticId,
  });
  sendFeed(call.ownerId, {
    type: "translated_transcript_done",
    callSid: call.ownerCallSid,
    leg: "owner",
    text: label,
    responseId: syntheticId,
  });
  sendFeed(call.ownerId, {
    type: "turn_completed",
    callSid: call.ownerCallSid,
    leg: "owner",
    metrics,
  });
  return framesForwarded;
}

/**
 * Toggles "Speak myself" (live voice passthrough) on an active Translator call.
 * While on: owner's 8 kHz μ-law 20 ms frames go straight to guest without model
 * translation or clone TTS; any in-flight clone audio/queue is cleared immediately.
 * Auto-stops after 30 s if no stop command arrives.
 */
export function setTranslatorPassthrough(
  ownerId: string,
  callId: string,
  rawOn: unknown,
): TranslatorPassthroughResult {
  if (typeof rawOn !== "boolean") {
    return { ok: false, code: "invalid_body", error: "Body must include boolean field 'on'" };
  }
  let matchedCall: RegisteredTranslatorCall | undefined;
  let matchedState: BridgeState | undefined;
  for (const call of Array.from(calls.values())) {
    if (call.ownerId !== ownerId) continue;
    if (callId && call.id !== callId && call.ownerCallSid !== callId) continue;
    const state = activeCalls.get(call.id);
    if (state && !state.finalized && !state.failed) {
      matchedCall = call;
      matchedState = state;
      break;
    }
  }
  if (!matchedCall || !matchedState) {
    return { ok: false, code: "call_not_found", error: "No active Translator call found for this user" };
  }
  const guest = matchedState.legs.get("guest");
  if (rawOn && (!guest || guest.ws.readyState !== guest.ws.OPEN)) {
    return { ok: false, code: "guest_not_connected", error: "Remote party is not connected yet" };
  }
  const active = !!matchedState.passthrough?.on;
  const toggle = matchedState.passthroughToggle;
  if (toggle?.deferred) {
    clearTimeout(toggle.deferred);
    toggle.deferred = undefined;
  }
  if (rawOn === active) {
    return rawOn ? { ok: true, on: true } : { ok: true, on: false, framesForwarded: 0 };
  }
  // The button is push-to-talk: a release inside the window is delayed, never
  // dropped, otherwise live voice would stay on air until the auto-stop.
  const waitMs = toggle ? toggle.changedAtMs + PASSTHROUGH_MIN_TOGGLE_MS - Date.now() : 0;
  if (toggle && waitMs > 0) {
    const call = matchedCall, state = matchedState;
    toggle.deferred = setTimeout(() => {
      toggle.deferred = undefined;
      if (activeCalls.get(call.id) === state && !state.finalized && !state.failed) {
        setTranslatorPassthrough(ownerId, callId, rawOn);
      }
    }, waitMs);
    (toggle.deferred as any).unref?.();
    return { ok: true, on: rawOn, deferred: true };
  }
  if (!rawOn) {
    const frames = stopTranslatorPassthrough(matchedCall, matchedState, false);
    return { ok: true, on: false, framesForwarded: frames };
  }
  matchedState.passthroughToggle = { changedAtMs: Date.now() };

  // Stop any current clone playback & clear translation queues immediately
  for (const legEntry of Array.from(matchedState.legs.values())) {
    if (legEntry.ws.readyState === legEntry.ws.OPEN && legEntry.streamSid) {
      legEntry.ws.send(JSON.stringify({ event: "clear", streamSid: legEntry.streamSid }));
    }
  }
  matchedState.ownerPlaybackTokens.clear();
  matchedState.cloneAbortController?.abort();
  matchedState.cloneQueue = [];
  matchedState.cloneTextByResponse.clear();
  matchedState.cloneSourceByResponse.clear();
  for (const [respId, turn] of Array.from(matchedState.cartesiaTurnsByResponse.entries())) {
    clearSttHoldTimer(turn);
    turn.holdingForStt = false;
    turn.cancelled = true;
    turn.notify?.();
    matchedState.cartesiaClient?.cancelContext(respId);
  }
  matchedState.cartesiaTurnsByResponse.clear();
  matchedState.cartesiaPlaybackQueue = [];
  matchedState.cartesiaActivePlaybackTurn = undefined;
  if (matchedState.digitDictation) {
    if (matchedState.digitDictation.timer) clearTimeout(matchedState.digitDictation.timer);
    matchedState.digitDictation = undefined;
  }
  matchedState.digitHeldItems.clear();
  // Keep the provider connection: translation resumes in the same session.
  matchedState.legs.get("owner")?.session?.interrupt?.();

  if (matchedState.passthrough?.timer) {
    clearTimeout(matchedState.passthrough.timer);
  }
  const timer = setTimeout(() => {
    stopTranslatorPassthrough(matchedCall!, matchedState!, true);
  }, PASSTHROUGH_AUTO_STOP_MS);
  (timer as any).unref?.();
  matchedState.passthrough = {
    on: true,
    startedAtMs: Date.now(),
    framesForwarded: 0,
    timer,
  };
  sendFeed(matchedCall.ownerId, {
    type: "passthrough_state",
    callSid: matchedCall.ownerCallSid,
    on: true,
  });
  return { ok: true, on: true };
}

export type TranslatorSpeakDigitsResult =
  | { ok: true; digits: string; spokenText: string; responseId: string }
  | { ok: false; code: "invalid_digits" | "call_not_found" | "guest_not_connected" | "clone_not_configured"; error: string };

/**
 * Speaks a phone/account number digit-by-digit via the owner's cloned voice
 * directly into an active Translator call, adds the turn to the live feed and
 * call transcript/report metadata.
 */
export function speakTranslatorDigits(
  ownerId: string,
  callId: string,
  rawDigits: unknown,
): TranslatorSpeakDigitsResult {
  const digits = normalizeSpeakDigitsInput(rawDigits);
  if (!digits) {
    return {
      ok: false,
      code: "invalid_digits",
      error: "Digits must be 1-20 characters from 0-9, *, #",
    };
  }
  let matchedCall: RegisteredTranslatorCall | undefined;
  let matchedState: BridgeState | undefined;
  for (const call of Array.from(calls.values())) {
    if (call.ownerId !== ownerId) continue;
    if (callId && call.id !== callId && call.ownerCallSid !== callId) continue;
    const state = activeCalls.get(call.id);
    if (state && !state.finalized && !state.failed) {
      matchedCall = call;
      matchedState = state;
      break;
    }
  }
  if (!matchedCall || !matchedState) {
    return {
      ok: false,
      code: "call_not_found",
      error: "No active Translator call found for this user",
    };
  }
  const guest = matchedState.legs.get("guest");
  if (!guest || guest.ws.readyState !== guest.ws.OPEN) {
    return {
      ok: false,
      code: "guest_not_connected",
      error: "Remote party is not connected yet",
    };
  }
  if (!matchedCall.cloneVoiceId) {
    return {
      ok: false,
      code: "clone_not_configured",
      error: "Owner cloned voice is not configured for this call",
    };
  }
  const spokenText = formatDigitsSpokenEnglish(digits);
  const responseId = `speak-digits-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`;
  sendFeed(matchedCall.ownerId, {
    type: "source_transcript",
    callSid: matchedCall.ownerCallSid,
    leg: "owner",
    text: digits,
    translatedTranscript: spokenText,
    itemId: responseId,
  });
  enqueueDirectCloneSpeech(
    matchedCall,
    matchedState,
    spokenText,
    digits,
    responseId,
    Date.now(),
    formatDigitsSpokenEnglishGroups(digits),
  );
  return { ok: true, digits, spokenText, responseId };
}

/**
 * Injects standard ITU-T Q.23 DTMF tones (8 kHz μ-law 20 ms frames) directly
 * into the active Guest Twilio Media Stream for an authenticated owner's
 * Translator call. Does not redirect or drop the call or interrupt translation.
 */
export function sendTranslatorDtmf(
  ownerId: string,
  rawDigits: unknown,
  ownerCallSid?: string,
): TranslatorDtmfResult {
  if (!isValidDtmfDigits(rawDigits)) {
    return {
      ok: false,
      code: "invalid_digits",
      error: "Digits must be 1-16 characters from 0-9, *, #",
    };
  }
  let matchedState: BridgeState | undefined;
  for (const call of Array.from(calls.values())) {
    if (call.ownerId !== ownerId) continue;
    if (ownerCallSid && call.ownerCallSid !== ownerCallSid) continue;
    const state = activeCalls.get(call.id);
    if (state && !state.finalized && !state.failed) {
      matchedState = state;
      break;
    }
  }
  if (!matchedState) {
    return {
      ok: false,
      code: "call_not_found",
      error: "No active Translator call found for this user",
    };
  }
  const guest = matchedState.legs.get("guest");
  if (!guest || guest.ws.readyState !== guest.ws.OPEN) {
    return {
      ok: false,
      code: "guest_not_connected",
      error: "Remote party is not connected yet",
    };
  }
  const frames = generateDtmfMulawFrames(rawDigits);
  for (const payload of frames) {
    guest.ws.send(JSON.stringify({
      event: "media",
      streamSid: guest.streamSid,
      media: { payload },
    }));
  }
  return { ok: true, digits: rawDigits, framesSent: frames.length };
}

export function handleTranslatorGuestStatus(callSid: string, status: string): boolean {
  const mapped = mapTwilioGuestStatus(status);
  if (!mapped) return false;
  const terminal = new Set(["completed", "busy", "failed", "no-answer", "canceled"]);
  for (const [id, state] of Array.from(activeCalls.entries())) {
    if (state.guestCallSid !== callSid) continue;
    const call = calls.get(id);
    if (call) {
      recordGuestStatus(call, state, mapped, status);
    }
    if (terminal.has(status)) {
      terminationHandlers.get(id)?.(status !== "completed", `Translator guest leg ended: ${status}`);
    }
    return true;
  }
  return false;
}
/** Read-only snapshot used by regression tests; never exposes socket objects. */
export function getTranslatorBridgeSnapshot(id: string) {
  const state = activeCalls.get(id);
  return state && {
    turns: state.turns.map(t => ({ ...t })),
    errors: [...state.errors],
    legCount: state.legs.size,
    guestStatuses: state.guestStatuses.map(s => ({ ...s })),
    lastGuestStatus: state.lastGuestStatus,
    ringbackPlaying: state.ringback?.isPlaying() ?? false,
  };
}

export function mulawToPcm24(payload: string): Buffer {
  const source = Buffer.from(payload, "base64"), out = Buffer.alloc(source.length * 6);
  for (let i = 0; i < source.length; i++) for (let n = 0; n < 3; n++) out.writeInt16LE(MULAW_DECODE[source[i]], (i * 3 + n) * 2);
  return out;
}

const PACER_TARGET_LEAD_MS = 250;
const PACER_MAX_LEAD_MS = 1_000;
const PACER_FRAME_MS = 20;

/**
 * Drift-free monotonic pacer for 20 ms (160-byte) μ-law frames to Twilio.
 * Sends the first TTS chunk as an immediate burst (up to 1 s max lead) so Twilio's
 * jitter buffer fills immediately (+0 ms to first packet), then holds >= 250 ms
 * lead on a monotonic `nextSendAt += 20` grid without setTimeout drift.
 */
function createTwilioAudioPacer(signal: AbortSignal) {
  let originMs: number | null = null;
  let framesSent = 0;
  let targetLeadMs = PACER_TARGET_LEAD_MS;
  let lastSendAtMs: number | null = null;
  let maxPacketGapMs = 0;
  let gapsOver40Ms = 0;

  return {
    async beforeSend(isFirstChunkBurst: boolean) {
      if (originMs === null) {
        originMs = performance.now();
        return;
      }
      const audioSentMs = framesSent * PACER_FRAME_MS;
      const now = performance.now();
      const currentLeadMs = audioSentMs - (now - originMs);

      if (isFirstChunkBurst && currentLeadMs < PACER_MAX_LEAD_MS) {
        // Record burst lead so post-burst pacing continues smoothly at 20 ms steps.
        targetLeadMs = Math.min(PACER_MAX_LEAD_MS, Math.max(PACER_TARGET_LEAD_MS, audioSentMs + PACER_FRAME_MS));
        return;
      }

      const nextSendAt = originMs + audioSentMs - targetLeadMs;
      const waitMs = nextSendAt - now;
      if (waitMs > 1) {
        await delay(Math.ceil(waitMs), signal);
      }
    },
    recordSent() {
      const now = performance.now();
      if (lastSendAtMs !== null) {
        const gap = Math.round(now - lastSendAtMs);
        if (gap > maxPacketGapMs) maxPacketGapMs = gap;
        if (gap > 40) gapsOver40Ms += 1;
      }
      lastSendAtMs = now;
      framesSent += 1;
    },
    stats() {
      return { maxPacketGapMs, gapsOver40Ms, framesSent };
    },
  };
}

function delay(ms: number, signal: AbortSignal): Promise<void> {
  return new Promise((resolve, reject) => {
    if (signal.aborted) return reject(new Error("Clone playback aborted"));
    const timer = setTimeout(done, ms);
    function done() {
      signal.removeEventListener("abort", abort);
      resolve();
    }
    function abort() {
      clearTimeout(timer);
      signal.removeEventListener("abort", abort);
      reject(new Error("Clone playback aborted"));
    }
    signal.addEventListener("abort", abort, { once: true });
  });
}

async function waitForWritable(legs: ActiveLeg[], signal: AbortSignal) {
  const deadline = Date.now() + 3_000;
  while (true) {
    if (signal.aborted) throw new Error("Clone playback aborted");
    if (legs.some(target => target.ws.readyState !== target.ws.OPEN)) {
      throw new Error("Translator media leg is unavailable");
    }
    if (legs.every(target => (target.ws.bufferedAmount || 0) <= 32 * 1024)) return;
    if (Date.now() >= deadline) throw new Error("Translator media backpressure limit exceeded");
    await delay(10, signal);
  }
}

function waitForCloneMark(state: BridgeState, token: string, signal: AbortSignal): Promise<void> {
  return new Promise((resolve, reject) => {
    const timeout = setTimeout(() => {
      cleanup();
      reject(new Error("Translator playback mark timed out"));
    }, 25_000);
    const cleanup = () => {
      clearTimeout(timeout);
      signal.removeEventListener("abort", onAbort);
      state.cloneMarkWaiters.delete(token);
    };
    const onAbort = () => {
      cleanup();
      reject(new Error("Clone playback aborted"));
    };
    state.cloneMarkWaiters.set(token, () => {
      cleanup();
      resolve();
    });
    signal.addEventListener("abort", onAbort, { once: true });
    if (signal.aborted) onAbort();
  });
}

function recordOverflowDrop(call: RegisteredTranslatorCall, state: BridgeState, responseId: string) {
  state.overflowDropped.push(responseId);
  tlog(`[Translator] playback queue full: dropped oldest unvoiced phrase responseId=${responseId} callSid=${call.ownerCallSid}`, "translator");
  void storage.mergeCallMetadataByCallSid(call.ownerCallSid, { translatorOverflowDropped: [...state.overflowDropped] });
}

function enqueueClone(call: RegisteredTranslatorCall, state: BridgeState, turn: BridgeState["cloneQueue"][number]) {
  state.cloneQueue.push(turn);
  while (state.cloneQueue.length > CLONE_QUEUE_LIMIT) {
    recordOverflowDrop(call, state, state.cloneQueue.shift()!.responseId);
  }
}

/** Streaming playback: the phrase being voiced counts towards the limit but is never dropped. */
function trimPlaybackQueue(call: RegisteredTranslatorCall, state: BridgeState) {
  state.cartesiaPlaybackQueue = state.cartesiaPlaybackQueue.filter(t => !t.cancelled);
  while (state.cartesiaPlaybackQueue.length + (state.cartesiaActivePlaybackTurn ? 1 : 0) > CLONE_QUEUE_LIMIT) {
    const turn = state.cartesiaPlaybackQueue.shift()!;
    clearSttHoldTimer(turn);
    turn.holdingForStt = false;
    turn.cancelled = true;
    turn.notify?.();
    state.cartesiaClient?.cancelContext(turn.responseId);
    state.cartesiaTurnsByResponse.delete(turn.responseId);
    recordOverflowDrop(call, state, turn.responseId);
  }
}

async function drainCloneQueue(call: RegisteredTranslatorCall, state: BridgeState) {
  if (state.cloneSynthesisActive || state.finalized || state.failed) return;
  const owner = state.legs.get("owner"), guest = state.legs.get("guest");
  if (!owner || !guest || owner.ws.readyState !== owner.ws.OPEN || guest.ws.readyState !== guest.ws.OPEN) return;
  state.cloneSynthesisActive = true;
  try {
    while (state.cloneQueue.length && !state.finalized && !state.failed &&
      activeCalls.get(call.id) === state) {
      const turn = state.cloneQueue.shift()!;
      state.cloneCurrentResponseId = turn.responseId;
      const controller = new AbortController();
      state.cloneAbortController = controller;
      const synthesize = call.cloneProvider === "cartesia" ? cartesiaCloneSynthesizer : cloneSynthesizer;
      const model = call.cloneProvider === "cartesia" ? "sonic-3.6" : resolveTranslatorElevenLabsModel();
      let firstByteAtMs: number | null = null;
      const ulaw = await synthesize(call.cloneVoiceId!, turn.text, controller.signal, {
        format: "ulaw_8000",
        modelId: model,
        onFirstByte: (tsMs) => { if (firstByteAtMs === null) firstByteAtMs = tsMs; },
      });
      if (controller.signal.aborted || state.finalized || state.failed ||
        activeCalls.get(call.id) !== state || state.cloneCurrentResponseId !== turn.responseId) continue;
      if (owner.ws.readyState !== owner.ws.OPEN || guest.ws.readyState !== guest.ws.OPEN) {
        throw new Error("Translator media leg closed during cloned voice synthesis");
      }
      if (!ulaw.length) throw new Error("Invalid cloned speech audio");
      const token = `translation-owner-${++state.playbackSequence}`;
      let started = false;
      const pacer = createTwilioAudioPacer(controller.signal);
      let timingEntry: CloneTimingEntry | undefined;
      // Direct 8 kHz μ-law line format: 160 bytes = 20 ms packet (no local pcm24ToMulaw downsampling).
      for (let offset = 0; offset < ulaw.length; offset += 160) {
        if (controller.signal.aborted || state.finalized || state.failed ||
          activeCalls.get(call.id) !== state || state.cloneCurrentResponseId !== turn.responseId) break;
        await waitForWritable([guest, owner], controller.signal);
        await pacer.beforeSend(offset < 160 * 13);
        if (controller.signal.aborted || state.finalized || state.failed ||
          activeCalls.get(call.id) !== state || state.cloneCurrentResponseId !== turn.responseId) break;
        const packet = ulaw.subarray(offset, Math.min(offset + 160, ulaw.length));
        const payload = packet.toString("base64");
        if (!started) {
          // Do not gate owner input during the potentially slow TTS request;
          // start the half-duplex gate immediately before the first packet.
          state.ownerPlaybackTokens.add(token);
          state.cloneCurrentPlaybackToken = token;
          state.clonePlaybackStarted = true;
          started = true;
          const firstPacketAtMs = Date.now();
          timingEntry = {
            provider: call.cloneProvider,
            model,
            format: "ulaw_8000",
            responseId: turn.responseId,
            translationDoneAtMs: turn.translationDoneAtMs,
            firstByteMs: firstByteAtMs !== null ? Math.max(0, firstByteAtMs - turn.translationDoneAtMs) : null,
            firstTwilioPacketMs: Math.max(0, firstPacketAtMs - turn.translationDoneAtMs),
            audioBytes: ulaw.length,
            maxPacketGapMs: 0,
            gapsOver40Ms: 0,
          };
          state.cloneTimings.push(timingEntry);
          if (state.cloneTimings.length > 200) state.cloneTimings.shift();
        }
        for (const target of [guest, owner]) {
          if (target.ws.readyState === target.ws.OPEN) {
            target.ws.send(JSON.stringify({ event: "media", streamSid: target.streamSid, media: { payload } }));
          }
        }
        pacer.recordSent();
      }
      if (timingEntry) {
        const s = pacer.stats();
        timingEntry.maxPacketGapMs = s.maxPacketGapMs;
        timingEntry.gapsOver40Ms = s.gapsOver40Ms;
      }
      if (controller.signal.aborted || state.finalized || state.failed ||
        activeCalls.get(call.id) !== state || state.cloneCurrentResponseId !== turn.responseId) continue;
      if (owner.ws.readyState === owner.ws.OPEN) {
        const markAcknowledged = waitForCloneMark(state, token, controller.signal);
        owner.ws.send(JSON.stringify({ event: "mark", streamSid: owner.streamSid, mark: { name: token } }));
        await markAcknowledged;
      }
      state.clonePlaybackStarted = false;
      state.cloneCurrentPlaybackToken = undefined;
      state.cloneCurrentResponseId = undefined;
      state.cloneAbortController = undefined;
    }
  } catch {
    const wasCancelled = !!state.cloneCurrentResponseId &&
      state.cloneCancelledResponses.has(state.cloneCurrentResponseId);
    if (!wasCancelled && !state.finalized && !state.failed && activeCalls.get(call.id) === state) {
      terminationHandlers.get(call.id)?.(true, "Owner cloned speech or playback failed; translator call ended");
    }
  } finally {
    state.cloneAbortController = undefined;
    state.cloneCurrentResponseId = undefined;
    state.cloneCurrentPlaybackToken = undefined;
    state.clonePlaybackStarted = false;
    state.cloneSynthesisActive = false;
    if (state.cloneQueue.length && !state.finalized && !state.failed) void drainCloneQueue(call, state);
  }
}

function waitForCartesiaAudio(turn: CartesiaStreamTurn, signal: AbortSignal): Promise<void> {
  return new Promise((resolve, reject) => {
    if (turn.audioChunks.length > 0 || turn.audioDone || turn.cancelled || turn.error) return resolve();
    if (signal.aborted) return reject(new Error("Clone playback aborted"));
    const onAbort = () => {
      turn.notify = undefined;
      reject(new Error("Clone playback aborted"));
    };
    turn.notify = () => {
      signal.removeEventListener("abort", onAbort);
      turn.notify = undefined;
      resolve();
    };
    signal.addEventListener("abort", onAbort, { once: true });
  });
}

function flushCartesiaWordBoundary(turn: CartesiaStreamTurn, client: CartesiaStreamClient) {
  if (turn.textDone || turn.cancelled || !turn.pendingWord) return;
  let splitIdx = -1;
  for (let i = turn.pendingWord.length - 1; i >= 0; i--) {
    const ch = turn.pendingWord[i];
    if (ch === " " || ch === "\t" || ch === "\n" || ch === "." || ch === "," || ch === "!" || ch === "?" || ch === ";" || ch === ":") {
      splitIdx = i;
      break;
    }
  }
  if (splitIdx >= 0) {
    const ready = turn.pendingWord.slice(0, splitIdx + 1);
    if (ready.trim().length > 0) {
      turn.pendingWord = turn.pendingWord.slice(splitIdx + 1);
      turn.sentAnyText = true;
      client.sendDelta(turn.responseId, ready, true);
    }
  } else if (turn.pendingWord.length >= 24) {
    const ready = turn.pendingWord;
    turn.pendingWord = "";
    turn.sentAnyText = true;
    client.sendDelta(turn.responseId, ready, true);
  }
}

function clearSttHoldTimer(turn: CartesiaStreamTurn) {
  if (turn.sttHoldTimer) {
    clearTimeout(turn.sttHoldTimer);
    turn.sttHoldTimer = null;
  }
}

/**
 * Resolves a streaming clone turn that was held waiting for STT because its model
 * translation contained 4+ digits/numerals:
 * - Numeric STT (4+ digits) + nothing sent to TTS yet -> cancel model turn completely
 *   (digit-direct voices the verified STT digits once in 3-3-4 groups with 400ms pauses).
 * - Mixed STT with 4+ digits -> merge STT digits into model's English sentence in one voicing.
 * - Non-numeric STT or 1.5s timeout -> expand model's digits to English words and voice once.
 */
function resolveHeldStreamingNumericTurn(
  call: RegisteredTranslatorCall,
  state: BridgeState,
  turn: CartesiaStreamTurn,
  sttText: string | undefined,
): boolean {
  clearSttHoldTimer(turn);
  turn.holdingForStt = false;
  if (turn.cancelled || turn.textDone || state.finalized || state.failed || !state.cartesiaClient) {
    return false;
  }
  const hasNumericStt = Boolean(
    sttText &&
    !isLikelyTranscriptionPromptHallucination(sttText) &&
    isNumericUtterance(sttText) &&
    extractDigitsFromSpokenText(sttText).length >= MIN_DIGITS_FOR_BYPASS &&
    extractDigitsFromSpokenText(sttText).length <= MAX_SPOKEN_DIGITS_FOR_BYPASS,
  );
  if (hasNumericStt && !turn.sentAnyText) {
    turn.cancelled = true;
    turn.notify?.();
    state.digitBypassResponses.add(turn.responseId);
    state.digitBypassItems.add(turn.sourceItemId);
    state.cartesiaClient.cancelContext(turn.responseId);
    state.cartesiaTurnsByResponse.delete(turn.responseId);
    state.cartesiaPlaybackQueue = state.cartesiaPlaybackQueue.filter(t => t.responseId !== turn.responseId);
    return true;
  }
  // Mixed phrase (words from model + verified digits from STT) or non-numeric/timeout fallback
  const merged = mergeModelTextWithSttDigits(turn.pendingWord, sttText);
  turn.pendingWord = merged;
  if (turn.sentAnyText || turn.pendingWord.trim().length > 0) {
    finishCartesiaTurnText(turn, state.cartesiaClient);
    void drainCartesiaPlaybackQueue(call, state);
  }
  return false;
}

function finishCartesiaTurnText(turn: CartesiaStreamTurn, client: CartesiaStreamClient) {
  if (turn.textDone || turn.cancelled) return;
  turn.textDone = true;
  turn.translationDoneAtMs = Date.now();
  const tail = turn.pendingWord;
  turn.pendingWord = "";
  if (tail.trim().length > 0) turn.sentAnyText = true;
  client.sendDelta(turn.responseId, tail, false);
}

/**
 * Streams Cartesia 8 kHz μ-law chunks directly to Twilio at a 20 ms (160-byte)
 * pace without ever concatenating the full utterance buffer. Next turns can
 * already be synthesizing on their own context_id while the current turn waits
 * for its Twilio playback mark; playback remains strictly serialized.
 */
async function drainCartesiaPlaybackQueue(call: RegisteredTranslatorCall, state: BridgeState) {
  if (state.cartesiaPlaybackActive || state.finalized || state.failed) return;
  const owner = state.legs.get("owner"), guest = state.legs.get("guest");
  if (!owner || !guest || owner.ws.readyState !== owner.ws.OPEN || guest.ws.readyState !== guest.ws.OPEN) return;
  state.cartesiaPlaybackActive = true;
  try {
    while (state.cartesiaPlaybackQueue.length && !state.finalized && !state.failed &&
      activeCalls.get(call.id) === state) {
      const turn = state.cartesiaPlaybackQueue.shift()!;
      if (turn.cancelled) continue;
      state.cartesiaActivePlaybackTurn = turn;
      const controller = new AbortController();
      state.cartesiaPlaybackAbortController = controller;
      const token = `translation-owner-${++state.playbackSequence}`;
      let remainder = Buffer.alloc(0);
      let timingEntry: CloneTimingEntry | undefined;
      let chunksProcessed = 0;
      const pacer = createTwilioAudioPacer(controller.signal);

      const sendFrame = async (frame: Buffer, isFirstChunkBurst: boolean) => {
        if (controller.signal.aborted || turn.cancelled || state.finalized || state.failed ||
          activeCalls.get(call.id) !== state) return;
        await waitForWritable([guest, owner], controller.signal);
        await pacer.beforeSend(isFirstChunkBurst);
        if (controller.signal.aborted || turn.cancelled || state.finalized || state.failed) return;
        const payload = frame.toString("base64");
        if (!turn.playbackStarted) {
          state.ownerPlaybackTokens.add(token);
          turn.playbackToken = token;
          turn.playbackStarted = true;
          const firstPacketAtMs = Date.now();
          turn.firstTwilioPacketAtMs = firstPacketAtMs;
          const refBase = turn.speechStoppedAtMs ?? turn.firstDeltaAtMs ?? firstPacketAtMs;
          const streamModel = call.cloneProvider === "cartesia" ? "sonic-3.6" : resolveTranslatorElevenLabsModel();
          timingEntry = {
            provider: call.cloneProvider,
            model: streamModel,
            format: "ulaw_8000",
            streaming: true,
            responseId: turn.responseId,
            speechStoppedAtMs: turn.speechStoppedAtMs,
            firstDeltaAtMs: turn.firstDeltaAtMs,
            firstByteAtMs: turn.firstByteAtMs,
            firstTwilioPacketAtMs: firstPacketAtMs,
            translationDoneAtMs: turn.translationDoneAtMs,
            speechToFirstDeltaMs: turn.speechStoppedAtMs !== null && turn.firstDeltaAtMs !== null
              ? Math.max(0, turn.firstDeltaAtMs - turn.speechStoppedAtMs) : null,
            speechToFirstByteMs: turn.speechStoppedAtMs !== null && turn.firstByteAtMs !== null
              ? Math.max(0, turn.firstByteAtMs - turn.speechStoppedAtMs) : null,
            speechToFirstPacketMs: turn.speechStoppedAtMs !== null
              ? Math.max(0, firstPacketAtMs - turn.speechStoppedAtMs) : null,
            firstByteMs: turn.firstByteAtMs !== null ? Math.max(0, turn.firstByteAtMs - refBase) : null,
            firstTwilioPacketMs: Math.max(0, firstPacketAtMs - refBase),
            audioBytes: 0,
            maxPacketGapMs: 0,
            gapsOver40Ms: 0,
          };
          state.cloneTimings.push(timingEntry);
          if (state.cloneTimings.length > 200) state.cloneTimings.shift();
        }
        for (const target of [guest, owner]) {
          if (target.ws.readyState === target.ws.OPEN) {
            target.ws.send(JSON.stringify({ event: "media", streamSid: target.streamSid, media: { payload } }));
          }
        }
        pacer.recordSent();
      };

      while (!turn.cancelled && !controller.signal.aborted && !state.finalized && !state.failed &&
        activeCalls.get(call.id) === state) {
        if (turn.error) throw turn.error;
        if (!turn.audioChunks.length) {
          if (turn.audioDone) break;
          await waitForCartesiaAudio(turn, controller.signal);
          continue;
        }
        const chunk = turn.audioChunks.shift()!;
        const isFirstChunk = chunksProcessed === 0;
        chunksProcessed += 1;
        let offset = 0;
        if (remainder.length > 0) {
          const needed = 160 - remainder.length;
          if (chunk.length >= needed) {
            const combined = Buffer.allocUnsafe(160);
            remainder.copy(combined, 0);
            chunk.copy(combined, remainder.length, 0, needed);
            remainder = Buffer.alloc(0);
            offset = needed;
            await sendFrame(combined, isFirstChunk);
          } else {
            const nextRem = Buffer.allocUnsafe(remainder.length + chunk.length);
            remainder.copy(nextRem, 0);
            chunk.copy(nextRem, remainder.length);
            remainder = nextRem;
            continue;
          }
        }
        while (offset + 160 <= chunk.length) {
          if (turn.cancelled || controller.signal.aborted || state.finalized || state.failed) break;
          await sendFrame(chunk.subarray(offset, offset + 160), isFirstChunk);
          offset += 160;
        }
        if (offset < chunk.length) {
          remainder = Buffer.from(chunk.subarray(offset));
        }
      }

      if (turn.error) throw turn.error;
      if (turn.cancelled || controller.signal.aborted || state.finalized || state.failed ||
        activeCalls.get(call.id) !== state) {
        if (timingEntry) {
          const s = pacer.stats();
          timingEntry.audioBytes = turn.totalAudioBytes;
          timingEntry.maxPacketGapMs = s.maxPacketGapMs;
          timingEntry.gapsOver40Ms = s.gapsOver40Ms;
        }
        state.cartesiaActivePlaybackTurn = undefined;
        state.cartesiaPlaybackAbortController = undefined;
        continue;
      }
      if (remainder.length > 0) {
        await sendFrame(remainder, false);
        remainder = Buffer.alloc(0);
      }
      if (timingEntry) {
        const s = pacer.stats();
        timingEntry.audioBytes = turn.totalAudioBytes;
        timingEntry.maxPacketGapMs = s.maxPacketGapMs;
        timingEntry.gapsOver40Ms = s.gapsOver40Ms;
      }
      if (!turn.playbackStarted) {
        throw new Error("Invalid cloned speech audio");
      }
      if (owner.ws.readyState === owner.ws.OPEN) {
        const markAcknowledged = waitForCloneMark(state, token, controller.signal);
        owner.ws.send(JSON.stringify({ event: "mark", streamSid: owner.streamSid, mark: { name: token } }));
        await markAcknowledged;
      }
      state.cartesiaActivePlaybackTurn = undefined;
      state.cartesiaPlaybackAbortController = undefined;
      state.cartesiaTurnsByResponse.delete(turn.responseId);
    }
  } catch {
    const active = state.cartesiaActivePlaybackTurn;
    const wasCancelled = !!active && active.cancelled;
    if (!wasCancelled && !state.finalized && !state.failed && activeCalls.get(call.id) === state) {
      terminationHandlers.get(call.id)?.(true, "Owner cloned speech or playback failed; translator call ended");
    }
  } finally {
    state.cartesiaPlaybackAbortController = undefined;
    state.cartesiaActivePlaybackTurn = undefined;
    state.cartesiaPlaybackActive = false;
    if (state.cartesiaPlaybackQueue.length && !state.finalized && !state.failed) {
      void drainCartesiaPlaybackQueue(call, state);
    }
  }
}

function pcm24ToMulaw(pcm: Buffer): string {
  const out = Buffer.alloc(Math.floor(pcm.length / 6));
  for (let i = 0; i < out.length; i++) {
    let sample = pcm.readInt16LE(i * 6), sign = sample < 0 ? 0x80 : 0;
    sample = Math.min(32635, Math.abs(sample)) + 132;
    const exponent = Math.max(0, Math.min(7, Math.floor(Math.log2(sample)) - 7));
    out[i] = ~(sign | (exponent << 4) | ((sample >> (exponent + 3)) & 15));
  }
  return out.toString("base64");
}

function pct(values: number[], p: number): number | null {
  if (!values.length) return null;
  const s = [...values].sort((a, b) => a - b);
  return s[Math.ceil(s.length * p) - 1];
}

function summarizeCloneTimings(entries: BridgeState["cloneTimings"]) {
  const byProvider: Record<string, {
    count: number;
    firstByteP50Ms: number | null;
    firstByteP95Ms: number | null;
    firstPacketP50Ms: number | null;
    firstPacketP95Ms: number | null;
    speechToFirstDeltaP50Ms?: number | null;
    speechToFirstDeltaP95Ms?: number | null;
    speechToFirstByteP50Ms?: number | null;
    speechToFirstByteP95Ms?: number | null;
    speechToFirstPacketP50Ms?: number | null;
    speechToFirstPacketP95Ms?: number | null;
    maxPacketGapP50Ms?: number | null;
    maxPacketGapP95Ms?: number | null;
    gapsOver40MsTotal?: number;
  }> = {};
  for (const provider of ["elevenlabs", "cartesia"] as const) {
    const rows = entries.filter(e => e.provider === provider);
    if (!rows.length) continue;
    const fb = rows.map(r => r.firstByteMs).filter((v): v is number => v !== null);
    const fp = rows.map(r => r.firstTwilioPacketMs);
    const s2d = rows.map(r => r.speechToFirstDeltaMs).filter((v): v is number => typeof v === "number");
    const s2b = rows.map(r => r.speechToFirstByteMs).filter((v): v is number => typeof v === "number");
    const s2p = rows.map(r => r.speechToFirstPacketMs).filter((v): v is number => typeof v === "number");
    const maxGaps = rows.map(r => r.maxPacketGapMs).filter((v): v is number => typeof v === "number");
    const gapsTotal = rows.reduce((sum, r) => sum + (typeof r.gapsOver40Ms === "number" ? r.gapsOver40Ms : 0), 0);
    byProvider[provider] = {
      count: rows.length,
      firstByteP50Ms: pct(fb, 0.5),
      firstByteP95Ms: pct(fb, 0.95),
      firstPacketP50Ms: pct(fp, 0.5),
      firstPacketP95Ms: pct(fp, 0.95),
      ...(s2p.length ? {
        speechToFirstDeltaP50Ms: pct(s2d, 0.5),
        speechToFirstDeltaP95Ms: pct(s2d, 0.95),
        speechToFirstByteP50Ms: pct(s2b, 0.5),
        speechToFirstByteP95Ms: pct(s2b, 0.95),
        speechToFirstPacketP50Ms: pct(s2p, 0.5),
        speechToFirstPacketP95Ms: pct(s2p, 0.95),
      } : {}),
      ...(maxGaps.length ? {
        maxPacketGapP50Ms: pct(maxGaps, 0.5),
        maxPacketGapP95Ms: pct(maxGaps, 0.95),
        gapsOver40MsTotal: gapsTotal,
      } : {}),
    };
  }
  return { entries: entries.slice(-200), byProvider };
}

const DIGIT_DICTATION_FLUSH_MS = 1_500;
const MIN_DIGITS_FOR_BYPASS = 4;

function cancelModelResponsesForItems(state: BridgeState, itemIds: Iterable<string>) {
  const idSet = new Set(itemIds);
  for (const itemId of Array.from(idSet)) {
    state.digitBypassItems.add(itemId);
    state.digitHeldItems.delete(itemId);
  }
  for (const [respId, itemId] of Array.from(state.cloneSourceByResponse.entries())) {
    if (!idSet.has(itemId)) continue;
    state.digitBypassResponses.add(respId);
    state.cloneTextByResponse.delete(respId);
    const turn = state.cartesiaTurnsByResponse.get(respId);
    if (turn && !turn.playbackStarted) {
      clearSttHoldTimer(turn);
      turn.holdingForStt = false;
      turn.cancelled = true;
      turn.notify?.();
      state.cartesiaClient?.cancelContext(respId);
      state.cartesiaTurnsByResponse.delete(respId);
      state.cartesiaPlaybackQueue = state.cartesiaPlaybackQueue.filter(t => t.responseId !== respId);
    }
  }
}

function persistDirectTurn(call: RegisteredTranslatorCall, state: BridgeState) {
  const turns = state.turns || [];
  const transcript = turns
    .map(t => `${t.leg === "owner" ? "Owner" : "Guest"}: ${t.sourceTranscript || ""}\n${t.leg === "owner" ? "Guest" : "Owner"} (translation): ${t.translatedTranscript || ""}`)
    .join("\n");
  void storage.updateCallTranscriptByCallSid(call.ownerCallSid, transcript);
  void storage.mergeCallMetadataByCallSid(call.ownerCallSid, {
    mode: "translator", direction: "ru_en_bidirectional", provider: "openai-realtime",
    model: MODEL, translatorTurns: turns, translatorErrors: state.errors || [],
    translatorCloneTiming: summarizeCloneTimings(state.cloneTimings),
    translatorGuestStatuses: state.guestStatuses,
  });
}

function enqueueDirectCloneSpeech(
  call: RegisteredTranslatorCall,
  state: BridgeState,
  spokenText: string,
  sourceText: string,
  syntheticId: string,
  speechStartTs?: number,
  spokenGroups?: string[],
) {
  if (!spokenText || state.finalized || state.failed) return;
  const now = Date.now();
  const ownerTurnIndex = state.turns.filter(t => t.leg === "owner").length;
  const metrics: TranslationTurnMetrics = {
    provider: "openai-realtime",
    model: MODEL,
    turnIndex: ownerTurnIndex,
    speechStartTs: speechStartTs ?? now,
    speechEndTs: now,
    sourceItemId: syntheticId,
    sourceTranscript: sourceText,
    translatedTranscript: spokenText,
    responseId: syntheticId,
    responseStatus: "completed",
  };
  state.turns.push({ ...metrics, leg: "owner" });
  persistDirectTurn(call, state);
  sendFeed(call.ownerId, {
    type: "translated_transcript_done",
    callSid: call.ownerCallSid,
    leg: "owner",
    text: spokenText,
    responseId: syntheticId,
  });
  sendFeed(call.ownerId, {
    type: "turn_completed",
    callSid: call.ownerCallSid,
    leg: "owner",
    metrics,
  });

  if (useStreamingClone(call) && call.cloneVoiceId) {
    if (!state.cartesiaClient) state.cartesiaClient = createStreamingCloneClient(call);
    const turn: CartesiaStreamTurn = {
      responseId: syntheticId,
      sourceItemId: syntheticId,
      speechStoppedAtMs: now,
      firstDeltaAtMs: now,
      firstByteAtMs: null,
      firstTwilioPacketAtMs: null,
      translationDoneAtMs: now,
      pendingWord: spokenText,
      sentAnyText: false,
      textDone: false,
      audioDone: false,
      cancelled: false,
      playbackStarted: false,
      audioChunks: [],
      totalAudioBytes: 0,
    };
    state.cartesiaTurnsByResponse.set(syntheticId, turn);
    state.cartesiaPlaybackQueue.push(turn);
    trimPlaybackQueue(call, state);
    const groups = spokenGroups && spokenGroups.length > 1 ? spokenGroups : null;
    if (groups) {
      // Synthesize 3-3-4 digit groups sequentially into one continuous turn,
      // inserting ~400 ms of μ-law silence (0xff) between groups so IVR bots
      // (e.g. Mint FoxBot) clearly separate and recognize every digit group.
      const runGroup = (idx: number) => {
        if (turn.cancelled || state.finalized || state.failed || !state.cartesiaClient || !call.cloneVoiceId) {
          turn.audioDone = true;
          turn.notify?.();
          return;
        }
        const ctxId = `${syntheticId}_g${idx}`;
        const groupText = groups[idx];
        const advance = () => {
          if (idx + 1 < groups.length && !turn.cancelled && !state.finalized && !state.failed) {
            const pauseBuf = Buffer.alloc(DIGIT_GROUP_PAUSE_ULAW_BYTES, 0xff);
            turn.totalAudioBytes += pauseBuf.length;
            turn.audioChunks.push(pauseBuf);
            turn.notify?.();
            void drainCartesiaPlaybackQueue(call, state);
            runGroup(idx + 1);
          } else {
            turn.audioDone = true;
            turn.notify?.();
            void drainCartesiaPlaybackQueue(call, state);
          }
        };
        state.cartesiaClient.openContext(ctxId, call.cloneVoiceId, {
          onChunk: (ulaw, receivedAtMs) => {
            if (turn.cancelled || state.finalized || state.failed) return;
            if (turn.firstByteAtMs === null) turn.firstByteAtMs = receivedAtMs;
            turn.totalAudioBytes += ulaw.length;
            turn.audioChunks.push(ulaw);
            turn.notify?.();
            void drainCartesiaPlaybackQueue(call, state);
          },
          onDone: advance,
          onError: advance,
        });
        state.cartesiaClient.sendDelta(ctxId, groupText, false);
      };
      turn.pendingWord = "";
      turn.sentAnyText = true;
      turn.textDone = true;
      runGroup(0);
      void drainCartesiaPlaybackQueue(call, state);
    } else {
      state.cartesiaClient.openContext(syntheticId, call.cloneVoiceId, {
        onChunk: (ulaw, receivedAtMs) => {
          if (turn.cancelled || state.finalized || state.failed) return;
          if (turn.firstByteAtMs === null) turn.firstByteAtMs = receivedAtMs;
          turn.totalAudioBytes += ulaw.length;
          turn.audioChunks.push(ulaw);
          turn.notify?.();
          void drainCartesiaPlaybackQueue(call, state);
        },
        onDone: () => {
          turn.audioDone = true;
          turn.notify?.();
          void drainCartesiaPlaybackQueue(call, state);
        },
        onError: () => {
          turn.audioDone = true;
          turn.notify?.();
        },
      });
      finishCartesiaTurnText(turn, state.cartesiaClient);
      void drainCartesiaPlaybackQueue(call, state);
    }
  } else if (call.cloneVoiceId) {
    enqueueClone(call, state, {
      responseId: syntheticId,
      sourceItemId: syntheticId,
      text: spokenText,
      translationDoneAtMs: now,
    });
    void drainCloneQueue(call, state);
  }
}

function flushDigitDictationFallback(call: RegisteredTranslatorCall, state: BridgeState) {
  if (state.finalized || state.failed || !state.digitDictation) return;
  const accumulated = state.digitDictation.digits;
  const sourceText = state.digitDictation.sources.join(" ").trim() || accumulated;
  const itemIds = [...state.digitDictation.itemIds];
  const heldModelTurns = [...state.digitDictation.heldModelTurns];
  const speechStartTs = state.digitDictation.speechStartTs;
  state.digitDictation.digits = "";
  state.digitDictation.sources = [];
  state.digitDictation.itemIds = [];
  state.digitDictation.heldModelTurns = [];
  state.digitDictation.speechStartTs = undefined;
  if (state.digitDictation.timer) {
    clearTimeout(state.digitDictation.timer);
    state.digitDictation.timer = null;
  }

  // Only bypass model when the merged buffer has 4+ digits (phone/account/code/last-4 SSN).
  // For 1-3 digit utterances ("двадцать", "квартира 54"), release the model's normal translation.
  if (accumulated.length < MIN_DIGITS_FOR_BYPASS) {
    for (const id of itemIds) state.digitHeldItems.delete(id);
    for (const held of heldModelTurns) {
      state.turns.push({ ...held.metrics, leg: "owner" });
      persistDirectTurn(call, state);
      sendFeed(call.ownerId, {
        type: "translated_transcript_done",
        callSid: call.ownerCallSid,
        leg: "owner",
        text: held.text,
        responseId: held.responseId,
      });
      sendFeed(call.ownerId, {
        type: "turn_completed",
        callSid: call.ownerCallSid,
        leg: "owner",
        metrics: held.metrics,
      });
      if (call.cloneVoiceId && !useStreamingClone(call)) {
        enqueueClone(call, state, {
          responseId: held.responseId,
          sourceItemId: held.sourceItemId,
          text: held.text,
          translationDoneAtMs: Date.now(),
        });
        void drainCloneQueue(call, state);
      } else if (call.cloneVoiceId && useStreamingClone(call)) {
        if (!state.cartesiaClient) state.cartesiaClient = createStreamingCloneClient(call);
        const turn: CartesiaStreamTurn = {
          responseId: held.responseId,
          sourceItemId: held.sourceItemId,
          speechStoppedAtMs: Date.now(),
          firstDeltaAtMs: Date.now(),
          firstByteAtMs: null,
          firstTwilioPacketAtMs: null,
          translationDoneAtMs: Date.now(),
          pendingWord: held.text,
          sentAnyText: false,
          textDone: false,
          audioDone: false,
          cancelled: false,
          playbackStarted: false,
          audioChunks: [],
          totalAudioBytes: 0,
        };
        state.cartesiaTurnsByResponse.set(held.responseId, turn);
        state.cartesiaPlaybackQueue.push(turn);
        trimPlaybackQueue(call, state);
        state.cartesiaClient.openContext(held.responseId, call.cloneVoiceId, {
          onChunk: (ulaw, receivedAtMs) => {
            if (turn.cancelled || state.finalized || state.failed) return;
            if (turn.firstByteAtMs === null) turn.firstByteAtMs = receivedAtMs;
            turn.totalAudioBytes += ulaw.length;
            turn.audioChunks.push(ulaw);
            turn.notify?.();
            void drainCartesiaPlaybackQueue(call, state);
          },
          onDone: () => {
            turn.audioDone = true;
            turn.notify?.();
            void drainCartesiaPlaybackQueue(call, state);
          },
          onError: () => {
            turn.audioDone = true;
            turn.notify?.();
          },
        });
        finishCartesiaTurnText(turn, state.cartesiaClient);
        void drainCartesiaPlaybackQueue(call, state);
      }
    }
    return;
  }

  cancelModelResponsesForItems(state, itemIds);
  const spokenText = formatDigitsSpokenEnglish(accumulated);
  if (!spokenText) return;
  const syntheticId = `digit-direct-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`;
  enqueueDirectCloneSpeech(
    call,
    state,
    spokenText,
    sourceText,
    syntheticId,
    speechStartTs,
    formatDigitsSpokenEnglishGroups(accumulated),
  );
}

function queueDigitDictationFallback(
  call: RegisteredTranslatorCall,
  state: BridgeState,
  digits: string,
  sourceText?: string,
  sourceItemId?: string,
) {
  if (!digits || digits.length > MAX_SPOKEN_DIGITS_FOR_BYPASS || state.finalized || state.failed) return;
  if (sourceText && isLikelyTranscriptionPromptHallucination(sourceText)) return;
  if (!state.digitDictation) {
    state.digitDictation = { digits: "", sources: [], itemIds: [], heldModelTurns: [], timer: null };
  }
  if (state.digitDictation.digits.length + digits.length > MAX_SPOKEN_DIGITS_FOR_BYPASS) return;
  if (!state.digitDictation.speechStartTs) {
    state.digitDictation.speechStartTs = Date.now();
  }
  state.digitDictation.digits += digits;
  if (sourceText) state.digitDictation.sources.push(sourceText.trim());
  if (sourceItemId) {
    state.digitDictation.itemIds.push(sourceItemId);
  }
  if (state.digitDictation.timer) {
    clearTimeout(state.digitDictation.timer);
    state.digitDictation.timer = null;
  }

  if (state.digitDictation.digits.length >= MIN_DIGITS_FOR_BYPASS) {
    // Threshold reached (4+ digits): cancel any held or in-flight model responses for all merged items.
    cancelModelResponsesForItems(state, state.digitDictation.itemIds);
    state.digitDictation.heldModelTurns = [];
    if (state.digitDictation.digits.length >= 10) {
      flushDigitDictationFallback(call, state);
      return;
    }
  } else if (sourceItemId) {
    // Still 1-3 digits: hold the model's translation briefly (1.5s) in case more digits follow;
    // if no more digits arrive, flushDigitDictationFallback releases the model translation intact.
    state.digitHeldItems.add(sourceItemId);
  }

  state.digitDictation.timer = setTimeout(() => {
    flushDigitDictationFallback(call, state);
  }, DIGIT_DICTATION_FLUSH_MS);
  (state.digitDictation.timer as any).unref?.();
}

/** Releases everything that waits for events a dead provider session will never send. */
function abandonTurns(state: BridgeState, leg: TranslatorLeg) {
  const owner = state.legs.get("owner");
  const mark = (name?: string) => {
    if (name && owner && owner.ws.readyState === owner.ws.OPEN) {
      owner.ws.send(JSON.stringify({ event: "mark", streamSid: owner.streamSid, mark: { name } }));
    }
  };
  mark(state.translationPlaybackTokenByLeg.get(leg));
  state.translationPlaybackTokenByLeg.delete(leg);
  if (leg === "guest") {
    mark(state.guestOriginal.playbackToken);
    state.guestOriginal = { speaking: false, preRoll: [] };
    return;
  }
  for (const [respId, turn] of Array.from(state.cartesiaTurnsByResponse.entries())) {
    if (turn.textDone) continue; // Fully translated: let it finish playing.
    clearSttHoldTimer(turn);
    turn.holdingForStt = false;
    turn.cancelled = true;
    turn.notify?.();
    state.cartesiaClient?.cancelContext(respId);
    state.cartesiaTurnsByResponse.delete(respId);
    state.cartesiaPlaybackQueue = state.cartesiaPlaybackQueue.filter(t => t !== turn);
    if (state.cartesiaActivePlaybackTurn === turn) {
      if (turn.playbackToken) state.ownerPlaybackTokens.delete(turn.playbackToken);
      state.cartesiaPlaybackAbortController?.abort();
    }
  }
  state.cloneSourceByResponse.clear();
  state.cloneTextByResponse.clear();
  state.digitHeldItems.clear();
}

/** Pair two independently-streamed Twilio legs with explicit asymmetric routing. */
export function handleTranslatorTwilioStream(
  ws: WebSocket,
  provider: RealtimeTranslationProvider = openaiRealtimeTranslationProvider,
) {
  let session: RealtimeTranslationSession | null = null;
  let streamSid = "", call: RegisteredTranslatorCall | undefined, leg: TranslatorLeg | undefined;
  let socketClosed = false;
  const persist = (snapshot?: BridgeState) => {
    if (!call) return;
    const state = snapshot || activeCalls.get(call.id);
    const turns = state?.turns || [];
    const transcript = turns.map(t => `${t.leg === "owner" ? "Owner" : "Guest"}: ${t.sourceTranscript || ""}\n${t.leg === "owner" ? "Guest" : "Owner"} (translation): ${t.translatedTranscript || ""}`).join("\n");
    void storage.updateCallTranscriptByCallSid(call.ownerCallSid, transcript);
    void storage.mergeCallMetadataByCallSid(call.ownerCallSid, {
      mode: "translator", direction: "ru_en_bidirectional", provider: "openai-realtime",
      model: MODEL, translatorTurns: turns, translatorErrors: state?.errors || [],
      ...(state?.guestStatuses?.length ? {
        translatorGuestStatus: state.lastGuestStatus,
        translatorGuestStatuses: state.guestStatuses,
      } : {}),
      ...(state?.cloneTimings?.length ? {
        translatorCloneTiming: {
          ...summarizeCloneTimings(state.cloneTimings),
          ...(state.cloneCancelledCount > 0 ? {
            cancelled: {
              total: state.cloneCancelledCount,
              duringPlayback: state.cloneCancelledDuringPlaybackCount,
            },
          } : {}),
        },
      } : {}),
      ...(state?.cloneCancelledCount ? {
        translatorCloneCancelled: {
          total: state.cloneCancelledCount,
          duringPlayback: state.cloneCancelledDuringPlaybackCount,
        },
      } : {}),
    });
  };
  const finishBridge = (failed: boolean, reason?: string) => {
    if (!call) return;
    const state = activeCalls.get(call.id);
    if (!state || state.finalized) return;
    state.finalized = true;
    state.failed = failed;
    state.ringback?.stop(true);
    if (state.digitDictation?.timer) {
      clearTimeout(state.digitDictation.timer);
      state.digitDictation.timer = null;
    }
    if (state.passthrough?.timer) {
      clearTimeout(state.passthrough.timer);
      state.passthrough.timer = null;
    }
    if (state.passthrough) state.passthrough.on = false;
    if (state.passthroughToggle?.deferred) clearTimeout(state.passthroughToggle.deferred);
    if (reason) state.errors.push(reason);
    state.cloneAbortController?.abort();
    state.cloneQueue = [];
    state.cartesiaPlaybackAbortController?.abort();
    state.cartesiaClient?.close();
    state.cartesiaClient = undefined;
    for (const turn of Array.from(state.cartesiaTurnsByResponse.values())) {
      clearSttHoldTimer(turn);
      turn.holdingForStt = false;
      turn.cancelled = true;
      turn.notify?.();
    }
    state.cartesiaPlaybackQueue = [];
    state.cartesiaTurnsByResponse.clear();
    if (failed && reason) {
      sendFeed(call.ownerId, { type: "error", callSid: call.ownerCallSid, message: reason, fatal: true });
    }
    for (const entry of Array.from(state.legs.values())) {
      entry.session?.cancel();
      try { entry.ws.close(failed ? 1011 : 1000, failed ? "translator failed" : "translator ended"); } catch {}
    }
    if (dialer?.hangup) {
      void dialer.hangup(call.ownerCallSid).catch(() => {});
      if (state.guestCallSid) void dialer.hangup(state.guestCallSid).catch(() => {});
    }
    persist(state);
    void storage.getCallByCallSid(call.ownerCallSid).then((record) => {
      if (record) {
        return storage.updateCall(record.id, {
          status: failed ? "failed" : "completed",
          endedAt: new Date(),
        });
      }
    });
    activeCalls.delete(call.id);
    terminationHandlers.delete(call.id);
    calls.delete(call.id);
  };
  ws.on("message", async (raw: Buffer) => {
    let msg: any; try { msg = JSON.parse(raw.toString()); } catch { return; }
    if (msg.event === "start") {
      streamSid = msg.start?.streamSid || "";
      const p = msg.start?.customParameters || {};
      call = getTranslatorCall(p.translatorCallId);
      leg = p.translatorLeg === "owner" || p.translatorLeg === "guest" ? p.translatorLeg : undefined;
      // Unknown/unpaired legs must receive neither audio nor a provider session.
      let state = call ? activeCalls.get(call.id) : undefined;
      const startCallSid = msg.start?.callSid as string | undefined;
      if (!call || !leg || !startCallSid ||
        (leg === "owner" && startCallSid !== call.ownerCallSid) ||
        (leg === "guest" && (!state?.guestCallSid || startCallSid !== state.guestCallSid)) ||
        state?.startedLegs.has(leg) || (state && state.expiresAt < Date.now())) {
        try { ws.close(1008, "unpaired translator leg"); } catch {} return;
      }
      if (!state) {
        state = { legs: new Map(), turns: [], errors: [], failed: false, finalized: false,
          expiresAt: Date.now() + CALL_TTL_MS, startedLegs: new Set(), guestStartRequested: false,
          guestStatuses: [], digitHeldItems: new Set(), digitBypassItems: new Set(), digitBypassResponses: new Set(), transcriptsByItem: new Map(),
          ownerPlaybackTokens: new Set(), translationPlaybackTokenByLeg: new Map(),
          guestOriginal: { speaking: false, preRoll: [] }, playbackSequence: 0,
          cloneQueue: [], cloneTimings: [], overflowDropped: [], cloneSynthesisActive: false, cloneTextByResponse: new Map(),
          cloneSourceByResponse: new Map(), cloneCancelledResponses: new Set(),
          clonePlaybackStarted: false, cloneCancelledCount: 0, cloneCancelledDuringPlaybackCount: 0,
          cloneMarkWaiters: new Map(),
          cartesiaTurnsByResponse: new Map(), cartesiaPlaybackQueue: [], cartesiaPlaybackActive: false };
        const bridgeState = state;
        bridgeState.ringback = createRingbackPlayer(() => bridgeState.legs.get("owner"));
        activeCalls.set(call.id, state);
      }
      if (leg === "owner" && useStreamingClone(call) && !state.cartesiaClient) {
        try {
          state.cartesiaClient = createStreamingCloneClient(call);
        } catch (err: any) {
          finishBridge(true, err?.message || "Cloned voice streaming client failed to initialize");
          try { ws.close(1011, "translator unavailable"); } catch {}
          return;
        }
      }
      if (!terminationHandlers.has(call.id)) {
        terminationHandlers.set(call.id, finishBridge);
      }
      state.startedLegs.add(leg);
      try {
        const sessionConfig: RealtimeTranslationConfig = {
          queuedResponses: true,
          languages: ["ru", "en"],
          sourceLangHint: leg === "owner" ? "ru" : "en",
          noiseReduction: leg === "owner" ? "none" : "far_field",
          serverVadThreshold: leg === "owner" ? 0.5 : 0.6,
          ...(leg === "owner" ? {
            transcriptionPrompt: RU_PHONE_SHORT_TRANSCRIPTION_PROMPT,
            turnDetectionMode: resolveTranslatorTurnDetectionMode(),
            semanticEagerness: "medium",
            serverVadSilenceMs: DEFAULT_SERVER_VAD_SILENCE_MS,
          } : {}),
          outputLanguage: leg === "owner" ? "en" : "ru",
          outputMode: leg === "owner" && call.cloneVoiceId
            ? "text"
            : leg === "guest" && call.playbackPreference === "text" ? "text" : "audio",
          voice: leg === "owner" && call.cloneVoiceId ? undefined : call.voices[leg],
          inputFormat: { encoding: "pcm16", sampleRateHz: RATE },
          outputFormat: { encoding: "pcm16", sampleRateHz: RATE },
        };
        session = await provider.startSession(sessionConfig);
        // The socket may have disappeared while provider startup was in
        // flight. Never resurrect a finalized bridge or originate a PSTN leg.
        if (socketClosed || ws.readyState !== ws.OPEN || activeCalls.get(call.id) !== state || state.finalized) {
          session.cancel();
          session = null;
          return;
        }
        const attachSession = (attached: RealtimeTranslationSession) => attached.onEvent(ev => {
          if (session !== attached) return;
          if (ev.type === "closed") {
            void recoverSession(attached);
            return;
          }
          const state = call ? activeCalls.get(call.id) : undefined;
          if (!state || state.failed || state.finalized) return;
          if (ev.type === "translated_audio" && call && leg) {
            if (leg === "owner" && call.cloneVoiceId) {
              finishBridge(true, "Unexpected OpenAI audio in owner cloned-voice mode");
              return;
            }
            if (leg === "guest" && call.playbackPreference === "text") {
              const message = "Text-only Translator received unexpected Guest audio";
              state.errors.push(message);
              persist();
              sendFeed(call.ownerId, { type: "error", callSid: call.ownerCallSid, message, fatal: true });
              finishBridge(true, message);
              return;
            }
            // Convert once, then fan out this exact output payload. Owner
            // monitoring never causes a second provider request/synthesis.
            const payload = pcm24ToMulaw(Buffer.from(ev.base64, "base64"));
            for (const destination of translatorAudioDestinations(leg, "translation")) {
              const target = state.legs.get(destination);
              if (!target || target.ws.readyState !== target.ws.OPEN) continue;
              target.ws.send(JSON.stringify({ event: "media", streamSid: target.streamSid, media: { payload } }));
              if (destination === "owner" && !state.translationPlaybackTokenByLeg.has(leg)) {
                const token = `translation-${leg}-${++state.playbackSequence}`;
                state.translationPlaybackTokenByLeg.set(leg, token);
                state.ownerPlaybackTokens.add(token);
              }
            }
          } else if (ev.type === "speech_started" && leg === "guest") {
            state.guestOriginal.speaking = true;
            const target = state.legs.get("owner");
            if (target && target.ws.readyState === target.ws.OPEN) {
              const token = `original-guest-${++state.playbackSequence}`;
              state.guestOriginal.playbackToken = token;
              state.ownerPlaybackTokens.add(token);
              for (const payload of state.guestOriginal.preRoll) {
                target.ws.send(JSON.stringify({ event: "media", streamSid: target.streamSid, media: { payload } }));
              }
            }
            state.guestOriginal.preRoll = [];
          } else if (ev.type === "speech_stopped" && leg === "owner") {
            state.ownerLastSpeechStoppedAtMs = typeof ev.ts === "number" && Number.isFinite(ev.ts) ? ev.ts : Date.now();
          } else if (ev.type === "speech_stopped" && leg === "guest") {
            state.guestOriginal.speaking = false;
            state.guestOriginal.preRoll = [];
            const token = state.guestOriginal.playbackToken;
            const target = state.legs.get("owner");
            if (token && target && target.ws.readyState === target.ws.OPEN) {
              target.ws.send(JSON.stringify({ event: "mark", streamSid: target.streamSid, mark: { name: token } }));
            }
            state.guestOriginal.playbackToken = undefined;
          } else if (ev.type === "response_created" && leg === "owner" && call?.cloneVoiceId && state) {
            if (ev.responseId && ev.sourceItemId && state.digitBypassItems.has(ev.sourceItemId)) {
              state.digitBypassResponses.add(ev.responseId);
              return;
            }
            if (ev.responseId && ev.sourceItemId && state.digitHeldItems.has(ev.sourceItemId)) {
              state.cloneSourceByResponse.set(ev.responseId, ev.sourceItemId);
              return;
            }
            if (ev.responseId && ev.sourceItemId) {
              if (!state.cloneSourceByResponse.has(ev.responseId) && state.cloneSourceByResponse.size >= 10) {
                const oldest = state.cloneSourceByResponse.keys().next().value;
                if (oldest) state.cloneSourceByResponse.delete(oldest);
              }
              state.cloneSourceByResponse.set(ev.responseId, ev.sourceItemId);
              if (useStreamingClone(call)) {
                if (!state.cartesiaClient) state.cartesiaClient = createStreamingCloneClient(call);
                const turn: CartesiaStreamTurn = {
                  responseId: ev.responseId,
                  sourceItemId: ev.sourceItemId,
                  speechStoppedAtMs: state.ownerLastSpeechStoppedAtMs ?? null,
                  firstDeltaAtMs: null,
                  firstByteAtMs: null,
                  firstTwilioPacketAtMs: null,
                  translationDoneAtMs: null,
                  pendingWord: "",
                  sentAnyText: false,
                  textDone: false,
                  audioDone: false,
                  cancelled: false,
                  playbackStarted: false,
                  audioChunks: [],
                  totalAudioBytes: 0,
                };
                state.cartesiaTurnsByResponse.set(ev.responseId, turn);
                state.cartesiaPlaybackQueue.push(turn);
                trimPlaybackQueue(call, state);
                state.cartesiaClient.openContext(ev.responseId, call.cloneVoiceId, {
                  onChunk: (ulaw, receivedAtMs) => {
                    if (turn.cancelled || state.finalized || state.failed) return;
                    if (turn.firstByteAtMs === null) turn.firstByteAtMs = receivedAtMs;
                    turn.totalAudioBytes += ulaw.length;
                    turn.audioChunks.push(ulaw);
                    turn.notify?.();
                    void drainCartesiaPlaybackQueue(call!, state);
                  },
                  onDone: () => {
                    turn.audioDone = true;
                    turn.notify?.();
                    void drainCartesiaPlaybackQueue(call!, state);
                  },
                  onError: (err) => {
                    turn.error = err;
                    turn.notify?.();
                    if (!turn.cancelled && !state.finalized && !state.failed && activeCalls.get(call!.id) === state) {
                      finishBridge(true, err.message || "Cartesia streaming synthesis failed");
                    }
                  },
                });
                void drainCartesiaPlaybackQueue(call, state);
              }
            }
          } else if (ev.type === "source_transcript" && call && leg) {
            let completed: (TranslationTurnMetrics & { leg: TranslatorLeg }) | undefined;
            if (ev.itemId) {
              state?.transcriptsByItem.set(ev.itemId, ev.text);
              completed = state?.turns.find(t => t.sourceItemId === ev.itemId);
              if (completed) { completed.sourceTranscript = ev.text; persist(); }
            }
            sendFeed(call.ownerId, {
              type: "source_transcript", callSid: call.ownerCallSid, leg, text: ev.text,
              translatedTranscript: completed?.translatedTranscript, itemId: ev.itemId,
            });
            // Release any streaming model turn that was held waiting for this item's STT.
            if (leg === "owner" && state && ev.itemId) {
              for (const heldTurn of Array.from(state.cartesiaTurnsByResponse.values())) {
                if (heldTurn.sourceItemId === ev.itemId && heldTurn.holdingForStt) {
                  resolveHeldStreamingNumericTurn(call, state, heldTurn, ev.text);
                }
              }
            }
            // Bypass model translation ONLY when the merged numeric buffer reaches 4+ digits.
            // For 1-3 digit utterances ("двадцать", "квартира 54"), queueDigitDictationFallback holds
            // the turn briefly (1.5s) and releases the model's normal translation if no more digits follow.
            if (leg === "owner" && call.cloneVoiceId && state && !isLikelyTranscriptionPromptHallucination(ev.text) && isNumericUtterance(ev.text)) {
              const digits = extractDigitsFromSpokenText(ev.text);
              if (digits && digits.length <= MAX_SPOKEN_DIGITS_FOR_BYPASS) {
                queueDigitDictationFallback(call, state, digits, ev.text, ev.itemId);
                return;
              }
            }
            // Text output can finish before asynchronous input transcription.
            // Replay completion after the coherent source+translation card so
            // iOS does not leave a late source card open indefinitely.
            if (completed) {
              sendFeed(call.ownerId, {
                type: "turn_completed", callSid: call.ownerCallSid, leg, metrics: completed,
              });
            }
          } else if ((ev.type === "translated_transcript_delta" || ev.type === "translated_transcript_done") && call && leg) {
            if (leg === "owner" && state && ev.responseId && state.digitBypassResponses.has(ev.responseId)) {
              return;
            }
            if (leg === "owner" && useStreamingClone(call)) {
              if (!ev.responseId) {
                finishBridge(true, "Owner cloned voice received text without a response ID");
                return;
              }
              const turn = state.cartesiaTurnsByResponse.get(ev.responseId);
              if (turn && !turn.cancelled && state.cartesiaClient) {
                if (ev.type === "translated_transcript_delta") {
                  if (ev.text && !isSafeEnglishDelta(ev.text)) {
                    turn.cancelled = true;
                    state.cartesiaClient.cancelContext(ev.responseId);
                    finishBridge(true, "Owner cloned voice received an invalid English translation");
                    return;
                  }
                  if (ev.text) {
                    if (turn.firstDeltaAtMs === null && ev.text.trim().length > 0) {
                      turn.firstDeltaAtMs = Date.now();
                    }
                    turn.pendingWord += ev.text;
                    // If the model starts outputting digits/numerals, hold flushing to TTS until
                    // translated_transcript_done so we can check for 4+ digits and wait for STT.
                    // Ordinary speech without digits flushes immediately with 0 ms added latency.
                    if (!turn.holdingForStt && textContainsPotentialDigits(turn.pendingWord)) {
                      turn.holdingForStt = true;
                    }
                    if (!turn.holdingForStt) {
                      flushCartesiaWordBoundary(turn, state.cartesiaClient);
                    }
                  }
                } else {
                  // translated_transcript_done: flush any remaining tail (or full text if no deltas arrived).
                  if (!turn.sentAnyText && !turn.pendingWord.trim() && ev.text) {
                    if (!isSafeEnglishTranslation(ev.text)) {
                      turn.cancelled = true;
                      state.cartesiaClient.cancelContext(ev.responseId);
                      finishBridge(true, "Owner cloned voice received an invalid English translation");
                      return;
                    }
                    if (turn.firstDeltaAtMs === null) turn.firstDeltaAtMs = Date.now();
                    turn.pendingWord = ev.text;
                  }
                  const bufferedText = turn.pendingWord;
                  if (hasFourOrMoreDigitsOrNumerals(bufferedText)) {
                    const existingStt = state.transcriptsByItem.get(turn.sourceItemId);
                    if (existingStt !== undefined) {
                      resolveHeldStreamingNumericTurn(call, state, turn, existingStt);
                    } else {
                      const activeCall = call;
                      turn.holdingForStt = true;
                      clearSttHoldTimer(turn);
                      turn.sttHoldTimer = setTimeout(() => {
                        resolveHeldStreamingNumericTurn(activeCall, state, turn, undefined);
                      }, DIGIT_STT_HOLD_MS);
                      turn.sttHoldTimer.unref?.();
                    }
                  } else {
                    turn.holdingForStt = false;
                    clearSttHoldTimer(turn);
                    if (turn.sentAnyText || turn.pendingWord.trim().length > 0) {
                      finishCartesiaTurnText(turn, state.cartesiaClient);
                    }
                  }
                }
              }
            } else if (leg === "owner" && call.cloneVoiceId && ev.type === "translated_transcript_done") {
              if (!ev.responseId) {
                finishBridge(true, "Owner cloned voice received completed text without a response ID");
                return;
              }
              if (ev.text && ev.text.length <= 1_500) {
                if (!state.cloneTextByResponse.has(ev.responseId) && state.cloneTextByResponse.size >= 10) {
                  const oldest = state.cloneTextByResponse.keys().next().value;
                  if (oldest) state.cloneTextByResponse.delete(oldest);
                }
                state.cloneTextByResponse.set(ev.responseId, ev.text);
              }
            }
            sendFeed(call.ownerId, { type: ev.type, callSid: call.ownerCallSid, leg, text: ev.text, responseId: ev.responseId });
          } else if (ev.type === "turn_completed" && leg && state && call) {
            if (leg === "owner" && (
              (ev.metrics.responseId && state.digitBypassResponses.has(ev.metrics.responseId)) ||
              (ev.metrics.sourceItemId && state.digitBypassItems.has(ev.metrics.sourceItemId))
            )) {
              if (ev.metrics.responseId) {
                state.digitBypassResponses.delete(ev.metrics.responseId);
                state.cloneTextByResponse.delete(ev.metrics.responseId);
                state.cloneSourceByResponse.delete(ev.metrics.responseId);
              }
              return;
            }
            // If this 1-3 digit utterance is currently held waiting for potential follow-up digits,
            // buffer the model's completed translation so flushDigitDictationFallback can either
            // release it as-is (< 4 total digits) or discard it in favor of digit-by-digit speech (4+ digits).
            if (leg === "owner" && call.cloneVoiceId && ev.metrics.sourceItemId && state.digitHeldItems.has(ev.metrics.sourceItemId)) {
              const rid = ev.metrics.responseId || `held-${Date.now()}`;
              const modelText = (state.cloneTextByResponse.get(rid) || ev.metrics.translatedTranscript || "").trim();
              state.cloneTextByResponse.delete(rid);
              state.cloneSourceByResponse.delete(rid);
              const existingTurn = state.cartesiaTurnsByResponse.get(rid);
              if (existingTurn && !existingTurn.playbackStarted) {
                existingTurn.cancelled = true;
                existingTurn.notify?.();
                state.cartesiaClient?.cancelContext(rid);
                state.cartesiaTurnsByResponse.delete(rid);
                state.cartesiaPlaybackQueue = state.cartesiaPlaybackQueue.filter(t => t.responseId !== rid);
              }
              if (modelText && state.digitDictation) {
                state.digitDictation.heldModelTurns.push({
                  responseId: rid,
                  sourceItemId: ev.metrics.sourceItemId,
                  text: modelText,
                  metrics: ev.metrics,
                });
              }
              return;
            }
            const playbackToken = state.translationPlaybackTokenByLeg.get(leg);
            const ownerTarget = state.legs.get("owner");
            if (!(leg === "owner" && call.cloneVoiceId) &&
              playbackToken && ownerTarget && ownerTarget.ws.readyState === ownerTarget.ws.OPEN) {
              ownerTarget.ws.send(JSON.stringify({ event: "mark", streamSid: ownerTarget.streamSid, mark: { name: playbackToken } }));
            }
            state.translationPlaybackTokenByLeg.delete(leg);
            if (ev.metrics.sourceItemId && state.transcriptsByItem.has(ev.metrics.sourceItemId)) {
              ev.metrics.sourceTranscript = state.transcriptsByItem.get(ev.metrics.sourceItemId);
            }
            state.turns.push({ ...ev.metrics, leg }); persist();
            sendFeed(call.ownerId, { type: "turn_completed", callSid: call.ownerCallSid, leg, metrics: ev.metrics });
            if (leg === "owner" && useStreamingClone(call)) {
              const metrics = ev.metrics;
              const responseId = metrics.responseId;
              const sourceItemId = metrics.sourceItemId;
              const responseSourceItemId = responseId ? state.cloneSourceByResponse.get(responseId) : undefined;
              if (responseId) state.cloneSourceByResponse.delete(responseId);
              if (responseId && (metrics.responseStatus === "cancelled" || metrics.cancelled)) {
                state.cloneCancelledResponses.delete(responseId);
                const src = metrics.sourceTranscript || "";
                if (isNumericUtterance(src)) {
                  const digits = extractDigitsFromSpokenText(src);
                  if (digits) queueDigitDictationFallback(call, state, digits);
                }
                return;
              }
              // Already dropped from a full playback queue: nothing left to voice.
              if (responseId && state.overflowDropped.includes(responseId)) return;
              const turn = responseId ? state.cartesiaTurnsByResponse.get(responseId) : undefined;
              if (metrics.responseStatus === "completed" && responseId && sourceItemId &&
                responseSourceItemId === sourceItemId && turn &&
                !turn.sentAnyText && !turn.pendingWord.trim() && !metrics.translatedTranscript?.trim()) {
                // Truly empty completed response (e.g. hold music, line click, IVR transfer):
                // clean up the unused streaming context without tearing down the call.
                turn.cancelled = true;
                turn.notify?.();
                state.cartesiaClient?.cancelContext(responseId);
                state.cartesiaTurnsByResponse.delete(responseId);
                state.cartesiaPlaybackQueue = state.cartesiaPlaybackQueue.filter(t => t.responseId !== responseId);
                const src = metrics.sourceTranscript || "";
                if (isNumericUtterance(src)) {
                  const digits = extractDigitsFromSpokenText(src);
                  if (digits) queueDigitDictationFallback(call, state, digits);
                }
                return;
              }
              if (metrics.responseStatus !== "completed" || !responseId || !sourceItemId ||
                responseSourceItemId !== sourceItemId || !turn ||
                (!turn.sentAnyText && !turn.pendingWord.trim())) {
                if (responseId) state.cartesiaClient?.cancelContext(responseId);
                finishBridge(true, "Owner cloned voice received an incomplete or non-English translation");
                return;
              }
              if (turn.holdingForStt) {
                // Waiting up to 1.5s for STT before voicing 4+ digit utterance.
                return;
              }
              if (!turn.textDone && state.cartesiaClient) {
                finishCartesiaTurnText(turn, state.cartesiaClient);
              }
              void drainCartesiaPlaybackQueue(call, state);
            } else if (leg === "owner" && call.cloneVoiceId) {
              const metrics = ev.metrics;
              const responseId = metrics.responseId;
              const sourceItemId = metrics.sourceItemId;
              if (responseId && (metrics.responseStatus === "cancelled" || metrics.cancelled)) {
                state.cloneTextByResponse.delete(responseId);
                state.cloneSourceByResponse.delete(responseId);
                state.cloneCancelledResponses.delete(responseId);
                const src = metrics.sourceTranscript || "";
                if (isNumericUtterance(src)) {
                  const digits = extractDigitsFromSpokenText(src);
                  if (digits) queueDigitDictationFallback(call, state, digits);
                }
                return;
              }
              const responseText = responseId ? state.cloneTextByResponse.get(responseId) : undefined;
              const responseSourceItemId = responseId ? state.cloneSourceByResponse.get(responseId) : undefined;
              if (responseId) {
                state.cloneTextByResponse.delete(responseId);
                state.cloneSourceByResponse.delete(responseId);
              }
              let text = mergeModelTextWithSttDigits((responseText || "").trim(), metrics.sourceTranscript);
              if (!text && isNumericUtterance(metrics.sourceTranscript || "")) {
                const digits = extractDigitsFromSpokenText(metrics.sourceTranscript || "");
                if (digits) {
                  queueDigitDictationFallback(call, state, digits);
                  return;
                }
              }
              if (state.digitDictation?.digits && isNumericUtterance(metrics.sourceTranscript || text)) {
                const moreDigits = extractDigitsFromSpokenText(metrics.sourceTranscript || text);
                if (moreDigits) {
                  if (state.digitDictation.timer) {
                    clearTimeout(state.digitDictation.timer);
                    state.digitDictation.timer = null;
                  }
                  const combined = `${state.digitDictation.digits}${moreDigits}`;
                  state.digitDictation.digits = "";
                  text = formatDigitsSpokenEnglish(combined);
                }
              }
              if (metrics.responseStatus !== "completed" || !responseId || !sourceItemId ||
                responseSourceItemId !== sourceItemId || !text || !isSafeEnglishTranslation(text)) {
                finishBridge(true, "Owner cloned voice received an incomplete or non-English translation");
                return;
              }
              enqueueClone(call, state, { responseId, sourceItemId, text, translationDoneAtMs: Date.now() });
              void drainCloneQueue(call, state);
            }
          } else if (ev.type === "response_cancelled" && ev.reason === "translate_timeout" &&
            !(leg === "owner" && call?.cloneVoiceId)) {
            // No turn_completed will follow: release the half-duplex playback mark here.
            const token = leg ? state?.translationPlaybackTokenByLeg.get(leg) : undefined;
            const target = state?.legs.get("owner");
            if (token && target && target.ws.readyState === target.ws.OPEN) {
              target.ws.send(JSON.stringify({ event: "mark", streamSid: target.streamSid, mark: { name: token } }));
            }
            if (leg) state?.translationPlaybackTokenByLeg.delete(leg);
          } else if (ev.type === "response_cancelled" && leg === "owner" && call?.cloneVoiceId && state) {
            state.cloneCancelledCount += 1;
            if (useStreamingClone(call)) {
              if (ev.responseId) {
                state.cloneSourceByResponse.delete(ev.responseId);
                state.cloneCancelledResponses.add(ev.responseId);
                state.cartesiaClient?.cancelContext(ev.responseId);
                const turn = state.cartesiaTurnsByResponse.get(ev.responseId);
                state.cartesiaTurnsByResponse.delete(ev.responseId);
                state.cartesiaPlaybackQueue = state.cartesiaPlaybackQueue.filter(t => t.responseId !== ev.responseId);
                if (turn) {
                  turn.cancelled = true;
                  turn.notify?.();
                  if (turn.playbackStarted) {
                    state.cloneCancelledDuringPlaybackCount += 1;
                    if (turn.playbackToken) {
                      state.ownerPlaybackTokens.delete(turn.playbackToken);
                      state.cloneMarkWaiters.delete(turn.playbackToken);
                    }
                    for (const destination of ["owner", "guest"] as const) {
                      const target = state.legs.get(destination);
                      if (target && target.ws.readyState === target.ws.OPEN) {
                        target.ws.send(JSON.stringify({ event: "clear", streamSid: target.streamSid }));
                      }
                    }
                  }
                  if (state.cartesiaActivePlaybackTurn === turn) {
                    state.cartesiaPlaybackAbortController?.abort();
                  }
                }
              }
            } else {
              state.cloneQueue = state.cloneQueue.filter(turn => turn.responseId !== ev.responseId);
              if (ev.responseId) {
                state.cloneTextByResponse.delete(ev.responseId);
                state.cloneSourceByResponse.delete(ev.responseId);
                state.cloneCancelledResponses.add(ev.responseId);
                if (state.cloneCancelledResponses.size > 100) {
                  const oldest = state.cloneCancelledResponses.values().next().value;
                  if (oldest) state.cloneCancelledResponses.delete(oldest);
                }
              }
              if (state.cloneAbortController && state.cloneCurrentResponseId === ev.responseId) {
                if (state.clonePlaybackStarted) {
                  state.cloneCancelledDuringPlaybackCount += 1;
                  if (state.cloneCurrentPlaybackToken) {
                    state.ownerPlaybackTokens.delete(state.cloneCurrentPlaybackToken);
                    state.cloneMarkWaiters.delete(state.cloneCurrentPlaybackToken);
                  }
                  for (const destination of ["owner", "guest"] as const) {
                    const target = state.legs.get(destination);
                    if (target && target.ws.readyState === target.ws.OPEN) {
                      target.ws.send(JSON.stringify({ event: "clear", streamSid: target.streamSid }));
                    }
                  }
                }
                state.cloneAbortController.abort();
              }
            }
            persist();
          } else if (ev.type === "invariant_violation" && call) {
            finishBridge(true, `Translator invariant violation: ${ev.code}`);
          } else if (ev.type === "error" && call) {
            if (ev.fatal) {
              state?.errors.push(ev.message);
              persist();
              sendFeed(call.ownerId, { type: "error", callSid: call.ownerCallSid, message: ev.message, fatal: true });
              finishBridge(true, ev.message);
            }
            else { state?.errors.push(ev.message); persist(); sendFeed(call.ownerId, { type: "error", callSid: call.ownerCallSid, message: ev.message, fatal: false }); }
          }
        });
        // The provider connection died mid-call: reconnect once, then tell the owner.
        let reconnected = false;
        const recoverSession = async (lost: RealtimeTranslationSession) => {
          const current = call && leg ? activeCalls.get(call.id) : undefined;
          if (!call || !leg || !current || current.failed || current.finalized || socketClosed || session !== lost) return;
          const tag = `leg=${leg} callSid=${call.ownerCallSid}`;
          const giveUp = (why: string) => {
            tlog(`[Translator] reconnect failed ${tag}: ${why}`, "translator");
            const message = leg === "owner"
              ? "Перевод вашей речи отключился и не восстановился. Положите трубку и позвоните снова."
              : "Перевод речи собеседника отключился и не восстановился. Положите трубку и позвоните снова.";
            current.errors.push(`Translator connection lost (${leg}): ${why}`);
            persist();
            sendFeed(call!.ownerId, { type: "error", callSid: call!.ownerCallSid, message, fatal: false });
          };
          abandonTurns(current, leg);
          if (reconnected) return giveUp("closed again after one reconnect");
          reconnected = true;
          tlog(`[Translator] connection closed unexpectedly, reconnecting ${tag}`, "translator");
          current.errors.push(`Translator connection closed unexpectedly (${leg}); reconnecting`);
          persist();
          try {
            const next = await provider.startSession(sessionConfig);
            if (socketClosed || activeCalls.get(call.id) !== current || current.finalized) {
              next.cancel();
              return;
            }
            session = next;
            const entry = current.legs.get(leg);
            if (entry) entry.session = next;
            attachSession(next);
            tlog(`[Translator] reconnected ${tag}`, "translator");
          } catch (error: any) {
            giveUp(error?.message || "connect failed");
          }
        };
        attachSession(session);
        state.legs.set(leg, { ws, streamSid, session });
        if (leg === "guest") {
          recordGuestStatus(call, state, "answered", "stream_started");
        }
        if (useStreamingClone(call) && state.cartesiaPlaybackQueue.length) {
          void drainCartesiaPlaybackQueue(call, state);
        } else if (call.cloneVoiceId && state.cloneQueue.length) {
          void drainCloneQueue(call, state);
        }
        if (leg === "owner" && !state.guestStartRequested) {
          state.guestStartRequested = true;
          if (!dialer) throw new Error("Translator PSTN dialer is not configured");
          recordGuestStatus(call, state, "dialing", "initiated");
          const guest = await dialer.createGuestLeg(call);
          if (socketClosed || ws.readyState !== ws.OPEN || activeCalls.get(call.id) !== state || state.finalized) {
            if (dialer.hangup) void dialer.hangup(guest.sid).catch(() => {});
            return;
          }
          state.guestCallSid = guest.sid;
          void storage.mergeCallMetadataByCallSid(call.ownerCallSid, { mode: "translator", guestCallSid: guest.sid });
        }
      } catch (error: any) {
        // Fail closed: teardown instead of ever falling through to Hint/Deepgram.
        const reason = error?.message || "bridge start failed";
        if (call && activeCalls.has(call.id)) {
          finishBridge(true, reason);
          try { ws.close(1011, "translator unavailable"); } catch {}
        }
        else {
          if (call) void storage.mergeCallMetadataByCallSid(call.ownerCallSid, {
            mode: "translator",
            translatorErrors: [reason],
          });
          try { ws.close(1011, "translator unavailable"); } catch {}
        }
      }
    } else if (msg.event === "media" && session && msg.media?.payload && call && leg) {
      const state = activeCalls.get(call.id);
      if (!state) return;
      // Live voice passthrough ("Говорю сам"): forward owner's raw 8 kHz μ-law 20 ms
      // frames directly to guest without feeding the translation model or clone TTS.
      if (leg === "owner" && state.passthrough?.on) {
        const guest = state.legs.get("guest");
        if (guest && guest.ws.readyState === guest.ws.OPEN && guest.streamSid) {
          guest.ws.send(JSON.stringify({ event: "media", streamSid: guest.streamSid, media: { payload: msg.media.payload } }));
          state.passthrough.framesForwarded++;
        }
        return;
      }
      // Owner-bound playback is output-only. While Twilio has not acknowledged
      // its playback marks, discard Owner inbound media so acoustic speaker
      // bleed cannot create a false source turn or re-enter either provider.
      if (leg !== "owner" || state.ownerPlaybackTokens.size === 0) {
        session.sendAudio(mulawToPcm24(msg.media.payload));
      }
      if (leg === "guest") {
        if (state.guestOriginal.speaking) {
          const target = state.legs.get("owner");
          if (target && target.ws.readyState === target.ws.OPEN) {
            target.ws.send(JSON.stringify({ event: "media", streamSid: target.streamSid, media: { payload: msg.media.payload } }));
          }
        } else {
          // Match provider VAD's 300 ms prefix window (20 ms Twilio frames).
          state.guestOriginal.preRoll.push(msg.media.payload);
          if (state.guestOriginal.preRoll.length > 15) state.guestOriginal.preRoll.shift();
        }
      }
    } else if (msg.event === "mark" && call && leg === "owner" && msg.mark?.name) {
      const state = activeCalls.get(call.id);
      state?.ownerPlaybackTokens.delete(msg.mark.name);
      state?.cloneMarkWaiters.get(msg.mark.name)?.();
    }
  });
  ws.on("close", () => {
    socketClosed = true;
    session?.cancel();
    // Either media leg ending means the conversation is over. Tear down the
    // peer and both PSTN calls exactly once; never leave an orphan paid leg.
    if (call && leg) finishBridge(false);
  });
}