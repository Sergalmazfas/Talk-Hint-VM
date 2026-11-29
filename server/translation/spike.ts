import { copilotEnabled, COPILOT_UNAVAILABLE } from "../copilotFreeze";
// Translator Realtime Spike — dev-only developer test stand.
//
// Purpose: prove realtime voice translation capability on an isolated bench
// BEFORE any iPhone / TranslatorViewController / telephony integration.
// The stand talks ONLY to the RealtimeTranslationProvider boundary
// (provider.ts) — it has no knowledge of OpenAI specifics.
//
// Hardening + Run #2 (spec: attached_assets Translator Spike v2):
// - experimental language controls (Input Auto/RU/EN/ES → Output EN/RU/ES);
// - voice selector (female "marin" / male "cedar", same provider);
// - per-turn evidence: source → translation chain, cancellation forensics
//   (VALID_BARGE_IN / FALSE_PREMATURE_CANCEL / PLAYBACK_FEEDBACK / UNKNOWN)
//   with client playback state captured at the moment of cancellation;
// - lost-translation tracking (completed source utterances w/o translation);
// - semantic review (FAITHFUL / ADDED_CONTENT / UNSOLICITED_RESPONSE /
//   UNCERTAIN) via a server-side judge endpoint;
// - Export report JSON includes the full scorecard.
//
// Security model: the page and the WS channel are hard-disabled in
// production (404 / upgrade rejected). In dev the WS and the review endpoint
// require a random per-boot token that is only embedded in the served page.
//
// NOT part of this spike (by explicit task scope): TranslatorViewController
// integration, tab bar changes, Hint↔Translator switching, Twilio/telephony.

import crypto from "crypto";
import type { Express } from "express";
import type WebSocket from "ws";
import { tlog as log } from "./logger";
import { openaiRealtimeTranslationProvider } from "./openaiRealtimeTranslator";
import { openaiLiveTranslationProvider, LIVE_TRANSLATOR_CAPABILITIES } from "./openaiLiveTranslator";
import { devLiveBudget } from "../secretaryLab/liveBudget";
import {
  openaiRealtimeTranslateProvider,
  TRANSLATE_CAPABILITIES,
  TRANSLATE_USD_PER_AUDIO_MINUTE,
} from "./openaiRealtimeTranslateAdapter";
import { runSemanticReview } from "./reviewJudge";
import { analyzeForensicLog, type ForensicLogEntry } from "./forensics";
import type { RealtimeTranslationSession } from "./provider";
import { buildCopilotBenchPage, handleCopilotBenchStream } from "./copilotBench";
export { handleCopilotBenchStream };

const SPIKE_TOKEN = crypto.randomBytes(24).toString("hex");
const SAMPLE_RATE = 24000;

// Experimental controls allowlists (spec Section 8/10). Voices are from the
// SAME realtime provider — marin (female, Run #1 baseline) and cedar (male).
const INPUT_LANGS = ["auto", "ru", "en", "es"] as const;
const OUTPUT_LANGS = ["en", "ru", "es"] as const;
const VOICES: Record<string, { name: string; gender: string }> = {
  marin: { name: "Marin", gender: "female" },
  cedar: { name: "Cedar", gender: "male" },
};

// Provider selector (task #286): the conversational realtime adapter vs the
// purpose-built translation model. Capabilities are provider FACTS from the
// verified API contract — the page adapts its controls to them instead of
// showing dead selectors.
export const SPIKE_PROVIDERS: Record<
  string,
  {
    label: string;
    capabilities: {
      voiceSelection: boolean;
      customPrompt: boolean;
      sourceTranscriptBuiltIn: boolean;
      /** Provider emits stable item/response ids (turn lifecycle). Without
       * them, item-id-based lost-translation correlation is UNAVAILABLE —
       * the scorecard must say so instead of counting everything lost. */
      turnLifecycle: boolean;
      /** Duration-based billing (USD per audio minute, silence included).
       * When set, wall-clock cost = wall minutes × this price — per-turn
       * token/segment estimates UNDERCOUNT billable silence. */
      audioMinutePriceUsd: number | null;
    };
  }
> = {
  "openai-realtime": {
    label: "Current realtime translator (gpt-realtime)",
    capabilities: {
      voiceSelection: true,
      customPrompt: true,
      sourceTranscriptBuiltIn: true,
      turnLifecycle: true,
      audioMinutePriceUsd: null,
    },
  },
  "openai-realtime-translate": {
    label: "OpenAI gpt-realtime-translate",
    capabilities: {
      voiceSelection: TRANSLATE_CAPABILITIES.voiceSelection,
      customPrompt: TRANSLATE_CAPABILITIES.customPrompt,
      sourceTranscriptBuiltIn: TRANSLATE_CAPABILITIES.sourceTranscriptBuiltIn,
      turnLifecycle: TRANSLATE_CAPABILITIES.turnLifecycle,
      audioMinutePriceUsd: TRANSLATE_USD_PER_AUDIO_MINUTE,
    },
  },
  "openai-live-1.1": {
    label: "GPT-Live-1.1 · Live API · $0.05/min · shared $20 Dev series",
    capabilities: LIVE_TRANSLATOR_CAPABILITIES,
  },
};

/** Echo tail after playback ends during which the mic stays gated (ms). */
export const MIC_GATE_TAIL_MS = 350;

/**
 * Half-duplex microphone gate: while translated audio is playing (plus a
 * short echo tail) microphone frames must NOT reach the provider, so a gated
 * interval can never produce a committed source turn (the Run #2 feedback
 * loop). Written as a self-contained factory so the spike page embeds the
 * EXACT same implementation via toString() that the unit tests exercise.
 */
export function createMicGate(opts: { tailMs: number }) {
  let gated = false;
  let gateStartTs = 0;
  return {
    feed(input: {
      playbackActive: boolean;
      msSinceLastPlaybackEnd: number | null;
      now: number;
    }): { send: boolean; transition: "gate_start" | "gate_end" | null; gatedMs?: number } {
      // msSinceLastPlaybackEnd may be NEGATIVE: the caller derives it from
      // the SCHEDULED playback end (audio queued but not finished), which
      // must gate just like audible playback. Anything below tailMs —
      // negative (still playing) or small positive (echo tail) — stays
      // gated, so there is no leak window between "almost done" and the
      // actual end-of-audio callback.
      const inTail =
        input.msSinceLastPlaybackEnd != null &&
        input.msSinceLastPlaybackEnd < opts.tailMs;
      const shouldGate = input.playbackActive || inTail;
      let transition: "gate_start" | "gate_end" | null = null;
      let gatedMs: number | undefined;
      if (shouldGate && !gated) {
        gated = true;
        gateStartTs = input.now;
        transition = "gate_start";
      } else if (!shouldGate && gated) {
        gated = false;
        transition = "gate_end";
        gatedMs = input.now - gateStartTs;
      }
      return { send: !shouldGate, transition, gatedMs };
    },
  };
}

/**
 * Frame policy at the mic gate. Continuous-input providers
 * (gpt-realtime-translate) require an UNBROKEN audio timeline including
 * silence — a gated frame must be replaced by a same-size zeroed frame,
 * never dropped (gaps change native model behavior). Turn-based providers
 * keep the original drop behavior (their server VAD would otherwise commit
 * silence turns). Embedded into the page via toString() so the unit tests
 * exercise the EXACT logic the stand runs.
 */
export function gatedFrameAction(input: {
  send: boolean;
  continuousInput: boolean;
}): "send" | "silence" | "drop" {
  if (input.send) return "send";
  return input.continuousInput ? "silence" : "drop";
}

export function isSpikeEnabled(): boolean {
  return process.env.NODE_ENV !== "production";
}

export function isValidSpikeToken(token: string | null): boolean {
  if (!isSpikeEnabled() || !token) return false;
  const a = Buffer.from(token);
  const b = Buffer.from(SPIKE_TOKEN);
  return a.length === b.length && crypto.timingSafeEqual(a, b);
}

/** Validate experimental control values from the page (fail-closed to defaults). */
export function sanitizeSpikeControls(msg: any): {
  inputLang: string;
  outputLang: string;
  voice: string;
  provider: string;
} {
  const inputLang = INPUT_LANGS.includes(msg?.inputLang) ? msg.inputLang : "auto";
  const outputLang = OUTPUT_LANGS.includes(msg?.outputLang) ? msg.outputLang : "en";
  const voice = Object.prototype.hasOwnProperty.call(VOICES, msg?.voice) ? msg.voice : "marin";
  const provider = Object.prototype.hasOwnProperty.call(SPIKE_PROVIDERS, msg?.provider)
    ? msg.provider
    : "openai-realtime";
  return { inputLang, outputLang, voice, provider };
}

/** Direction is separate from the legacy output-language controls. */
export function sanitizeSpikeDirection(msg: any): "directed" | "bidirectional" {
  return msg?.direction === "bidirectional" ? "bidirectional" : "directed";
}

type ScorecardTurn = {
  cancelled?: boolean;
  latencyMs?: number | null;
  estimatedCostUsd?: number | null;
  audioInMs?: number | null;
  audioOutMs?: number | null;
  translatedTranscript?: string | null;
  sourceItemId?: string | null;
};

type ScorecardSourceUtterance = {
  index: number;
  itemId?: string | null;
  text: string;
  meaningful: boolean;
};

type ScorecardCancellation = {
  index: number;
  sourceItemId?: string | null;
  classification: string;
};

type ScorecardReview = {
  results: Record<string, { classification?: string }>;
  ranAt?: string | null;
};

export type SpikeScorecardState = {
  turns: ScorecardTurn[];
  sourceUtterances: ScorecardSourceUtterance[];
  cancellations: ScorecardCancellation[];
  review: ScorecardReview;
  sessionConfig: {
    capabilities?: {
      turnLifecycle?: boolean;
      audioMinutePriceUsd?: number | null;
      measurementBoundary?: string;
    } | null;
    liveUsage?: { usageSeconds: number | null; estimatedCostUsd: number | null } | null;
    provider?: string;
  } | null;
  sessionStartTs: number;
  now: number;
  errors: string[];
  invariantViolations: unknown[];
  suppressedMicroturnsCount: number;
  gatedIntervals: number;
  totalGatedMs: number;
};

/**
 * Compute a run scorecard from an explicit state snapshot.
 *
 * The browser stand embeds this function with toString(), so tests and the
 * live export exercise the same capability-aware rules. In particular, a
 * missing capabilities object is the legacy scorecard mode, while the
 * translate provider opts into unavailable item-id correlation and
 * wall-clock duration billing.
 */
export function computeScorecard(state: SpikeScorecardState) {
  const completed = state.turns.filter((t) => !t.cancelled);
  const lat = completed
    .map((t) => t.latencyMs)
    .filter((v): v is number => v != null)
    .sort((a, b) => a - b);
  const cost = state.turns.reduce((s, t) => s + (t.estimatedCostUsd || 0), 0);
  const audioMs = state.turns.reduce(
    (s, t) => s + (t.audioInMs || 0) + (t.audioOutMs || 0),
    0,
  );
  const wallMin = state.sessionStartTs
    ? (state.now - state.sessionStartTs) / 60000
    : 0;
  const caps = state.sessionConfig?.capabilities || null;
  const isLive = state.sessionConfig?.provider === "openai-live-1.1";
  const liveUsage = state.sessionConfig?.liveUsage;
  const hasItemIds = !caps || caps.turnLifecycle !== false;
  const audioMinPrice =
    caps && caps.audioMinutePriceUsd != null ? caps.audioMinutePriceUsd : null;
  const pct = (sorted: number[], p: number) =>
    sorted.length
      ? sorted[Math.min(sorted.length - 1, Math.ceil((p / 100) * sorted.length) - 1)]
      : null;
  const cxBy = (cls: string) =>
    state.cancellations.filter((c) => c.classification === cls).length;
  const completedSrc = state.sourceUtterances.filter((u) => u.meaningful);
  const isTranslated = (u: ScorecardSourceUtterance) =>
    u.itemId != null &&
    state.turns.some(
      (t) =>
        t.sourceItemId === u.itemId &&
        !t.cancelled &&
        !!t.translatedTranscript,
    );
  const cancellationFor = (u: ScorecardSourceUtterance) =>
    u.itemId != null
      ? state.cancellations.find((c) => c.sourceItemId === u.itemId)
      : undefined;
  const translatedSrc = completedSrc.filter(isTranslated);
  const lost = completedSrc.filter((u) => {
    if (isTranslated(u)) return false;
    const cx = cancellationFor(u);
    return !(cx && cx.classification === "VALID_BARGE_IN");
  });
  const rev = Object.values(state.review.results);
  const cnt = (cls: string) =>
    rev.filter((r) => r.classification === cls).length;

  return {
    total_turns: completed.length,
    latency_median_ms: pct(lat, 50),
    latency_p95_ms: pct(lat, 95),
    total_cancellations: state.cancellations.length,
    valid_barge_ins: cxBy("VALID_BARGE_IN"),
    false_premature_cancellations: cxBy("FALSE_PREMATURE_CANCEL"),
    playback_feedback_cancellations: cxBy("PLAYBACK_FEEDBACK"),
    unknown_cancellations: cxBy("UNKNOWN"),
    completed_source_turns: completedSrc.length,
    successfully_translated_turns: hasItemIds
      ? translatedSrc.length
      : completed.filter((t) => t.translatedTranscript).length,
    lost_completed_translations: hasItemIds ? lost.length : null,
    lost_translation_rate: hasItemIds
      ? completedSrc.length
        ? +(lost.length / completedSrc.length).toFixed(4)
        : 0
      : null,
    lost_turns_evidence: hasItemIds
      ? lost.map((u) => ({
          index: u.index,
          itemId: u.itemId,
          text: u.text,
          cancellation: cancellationFor(u)?.index ?? null,
        }))
      : null,
    correlation_methodology: hasItemIds
      ? "provider item ids"
      : "UNAVAILABLE — provider has no turn lifecycle/item ids; turns are local FIFO segments (translated count = completed segments with a translation transcript)",
    semantic_review_ran: !!state.review.ranAt,
    added_content_count: cnt("ADDED_CONTENT"),
    unsolicited_response_count: cnt("UNSOLICITED_RESPONSE"),
    uncertain_translation_count: cnt("UNCERTAIN"),
    faithful_count: cnt("FAITHFUL"),
    total_estimated_cost_usd: isLive ? liveUsage?.estimatedCostUsd ?? null :
      audioMinPrice != null && wallMin > 0
        ? +(wallMin * audioMinPrice).toFixed(4)
        : +cost.toFixed(4),
    cost_per_active_audio_minute:
      audioMs > 0 ? +(cost / (audioMs / 60000)).toFixed(4) : null,
    cost_per_wall_clock_minute:
      audioMinPrice != null
        ? audioMinPrice
        : wallMin > 0.2
          ? +(cost / wallMin).toFixed(4)
          : null,
    cost_methodology: isLive ? "Final session.closed usage.seconds × frozen $0.05/min; missing usage is UNKNOWN, not zero; shared Dev budget blocks retry." :
      audioMinPrice != null
        ? "duration-billed: total = wall-clock minutes × $" +
          audioMinPrice +
          " (silence bills too); per-turn values are PARTIAL estimates of speech segments only"
        : "token-based per-turn estimates summed",
    measurement_boundary: caps?.measurementBoundary ?? "Provider speech-end to server audio receipt, not audible playback",
    errors: state.errors.length,
    invariant_violations: state.invariantViolations.length,
    suppressed_microturns: state.suppressedMicroturnsCount,
    feedback_suspect_source_turns: state.sourceUtterances.filter(
      (u) => (u as ScorecardSourceUtterance & { suspectedFeedback?: boolean }).suspectedFeedback,
    ).length,
    mic_gate_intervals: state.gatedIntervals,
    mic_gate_total_ms: state.totalGatedMs,
  };
}

export type SpikeArchiveState = SpikeScorecardState & {
  session: unknown;
  eventLog: unknown[];
  eventLogDropped: number;
  invariantViolations: unknown[];
};

/**
 * Create an immutable completed-run export from one run's state.
 *
 * Config and capabilities are copied before the next provider can start. The
 * scorecard is computed from that same copied config, never from a later
 * session's mutable state.
 */
export function archiveCurrentRun(
  state: SpikeArchiveState,
  reason: string,
  archivedAt = new Date().toISOString(),
) {
  if (
    !state.turns.length &&
    !state.sourceUtterances.length &&
    !state.cancellations.length && state.sessionConfig?.provider !== "openai-live-1.1"
  ) {
    return null;
  }
  const sessionConfig = state.sessionConfig
    ? JSON.parse(JSON.stringify(state.sessionConfig))
    : null;
  const snapshotState = { ...state, sessionConfig };
  return {
    reason,
    archivedAt,
    session: state.session == null ? null : JSON.parse(JSON.stringify(state.session)),
    sessionConfig,
    capabilities: sessionConfig?.capabilities || null,
    scorecard: computeScorecard(snapshotState),
    turns: state.turns.slice(),
    sourceUtterances: state.sourceUtterances.slice(),
    cancellations: state.cancellations.slice(),
    semanticReview: JSON.parse(JSON.stringify(state.review)),
    errors: state.errors.slice(),
    eventLog: state.eventLog.slice(),
    eventLogDropped: state.eventLogDropped,
    invariantViolations: state.invariantViolations.slice(),
  };
}

export function handleTranslatorSpikeStream(ws: WebSocket) {
  let session: RealtimeTranslationSession | null = null;
  let starting = false;
  let closed = false;
  let stopping = false;
  const pendingStart = new AbortController();

  const send = (obj: object) => {
    if (ws.readyState === ws.OPEN) ws.send(JSON.stringify(obj));
  };

  ws.on("message", async (data: Buffer, isBinary: boolean) => {
    if (isBinary) {
      session?.sendAudio(data);
      return;
    }
    let msg: any;
    try {
      msg = JSON.parse(data.toString());
    } catch {
      return;
    }
    if (msg.type === "start") {
      // Guard against concurrent starts AND against the browser socket
      // closing while startSession is in flight — every opened provider
      // session must be cancelled exactly once, never leaked.
      if (session || starting || stopping || closed) return;
      starting = true;
      const { inputLang, outputLang, voice, provider } = sanitizeSpikeControls(msg);
      const direction = sanitizeSpikeDirection(msg);
      if (provider === "openai-live-1.1" && msg.consent !== true) {
        starting = false; send({ type: "error", message: "Confirm paid Live processing ($0.05/min, five minutes maximum)", fatal: true }); return;
      }
      if (direction === "bidirectional" && provider !== "openai-realtime" && provider !== "openai-live-1.1") {
        starting = false;
        send({
          type: "error",
          message: "Bidirectional mode is available only for the current gpt-realtime translator",
          fatal: true,
        });
        return;
      }
      // Directed mode: everything → outputLang. The language pair drives
      // auto-detection hints; use the fixed input when given, else the pair
      // most likely to appear (ru/en/es minus the output language).
      const otherLang =
        inputLang !== "auto" ? inputLang : outputLang === "ru" ? "en" : "ru";
      const providerImpl =
        provider === "openai-live-1.1" ? openaiLiveTranslationProvider :
        provider === "openai-realtime-translate"
          ? openaiRealtimeTranslateProvider
          : openaiRealtimeTranslationProvider;
      const caps = SPIKE_PROVIDERS[provider].capabilities;
      if (provider === "openai-live-1.1") send({
        type: "session_config", provider, inputLang, outputLang, direction, capabilities: caps,
        requestedModel: "gpt-live-1.1", actualModel: null, protocol: "live", transport: "websocket",
        liveUsage: { usageSeconds: null, estimatedCostUsd: null },
      });
      let started: RealtimeTranslationSession;
      const languages: [string, string] =
        direction === "bidirectional" ? ["ru", "en"] : [otherLang, outputLang];
      const effectiveInputLang = direction === "bidirectional" ? "auto" : inputLang;
      log(
        `[TranslatorSpike] starting session provider=${provider} direction=${direction} in=${effectiveInputLang} out=${direction === "bidirectional" ? "pair" : outputLang}`,
        "translator",
      );
      try {
        started = await providerImpl.startSession({
          signal: pendingStart.signal,
          languages,
          sourceLangHint: effectiveInputLang,
          outputLanguage: direction === "bidirectional" ? undefined : outputLang,
          // Voice is a capability, not a universal control: the translation
          // model has dynamic voice adaptation and accepts no voice param.
          voice: caps.voiceSelection ? voice : undefined,
          inputFormat: { encoding: "pcm16", sampleRateHz: SAMPLE_RATE },
          outputFormat: { encoding: "pcm16", sampleRateHz: SAMPLE_RATE },
        });
      } catch (e) {
        starting = false;
        log(`[TranslatorSpike] startSession FAILED provider=${provider}: ${(e as Error).message}`, "translator");
        send({ type: "error", message: (e as Error).message, fatal: true });
        return;
      }
      starting = false;
      if (closed || stopping || ws.readyState !== ws.OPEN) {
        started.cancel();
        return;
      }
      session = started;
      send({
        type: "session_config",
        inputLang,
        outputLang,
        direction,
        languages,
        voice_id: caps.voiceSelection ? voice : null,
        voice_name: caps.voiceSelection ? VOICES[voice]?.name || voice : "(dynamic voice adaptation)",
        voice_gender: caps.voiceSelection ? VOICES[voice]?.gender || "unknown" : "n/a",
        provider,
        capabilities: caps,
        ...(provider === "openai-live-1.1" ? {
          requestedModel: "gpt-live-1.1", actualModel: null, protocol: "live", transport: "websocket",
          liveUsage: { usageSeconds: null, estimatedCostUsd: null },
        } : {}),
      });
      session.onEvent((ev) => {
        // Provider events map 1:1 onto the stand's wire protocol.
        if (ev.type === "translated_audio") send({ type: "audio", data: ev.base64, responseId: ev.responseId });
        else send(ev);
        if (ev.type === "closed" && !closed && !stopping) {
          // Provider side dropped — tell the page honestly.
          send({ type: "error", message: "provider session closed", fatal: true });
        }
      });
    } else if (msg.type === "stop") {
      stopping = true;
      pendingStart.abort();
      await session?.stop();
      send({ type: "stopped" });
      session = null;
    }
  });

  ws.on("close", () => {
    closed = true;
    pendingStart.abort();
    session?.cancel();
    session = null;
    log("[TranslatorSpike] stand disconnected", "translator");
  });
}

export function registerTranslatorSpike(app: Express) {
  app.get("/translator-spike/copilot", (_req, res) => {
    if (!copilotEnabled()) return res.status(410).set("Cache-Control", "no-store").send(COPILOT_UNAVAILABLE);
    if (!isSpikeEnabled()) return res.status(404).send("Not found");
    res.setHeader("Cache-Control", "no-store");
    res.type("html").send(buildCopilotBenchPage(SPIKE_TOKEN));
  });
  app.get("/translator-spike/live-budget", async (_req, res) => {
    if (process.env.NODE_ENV !== "development" || process.env.REPLIT_DEPLOYMENT === "1") return res.sendStatus(404);
    try { res.set("Cache-Control", "no-store").json(await devLiveBudget.state()); }
    catch { res.status(503).json({ error: "Live budget unavailable; no start" }); }
  });
  app.get("/translator-spike", (_req, res) => {
    if (!isSpikeEnabled()) return res.status(404).send("Not found");
    res.setHeader("Cache-Control", "no-store");
    res.type("html").send(buildSpikePageHtml());
  });

  // Semantic review judge (spec Section 2) — dev-only, token-protected.
  app.post("/translator-spike/review", async (req, res) => {
    if (!isSpikeEnabled()) return res.status(404).send("Not found");
    const token = req.headers["x-spike-token"];
    if (!isValidSpikeToken(typeof token === "string" ? token : null)) {
      return res.status(403).json({ error: "invalid token" });
    }
    const turns = Array.isArray(req.body?.turns) ? req.body.turns : [];
    const inputs = turns
      .filter((t: any) => typeof t?.turnIndex === "number")
      .slice(0, 200)
      .map((t: any) => ({
        turnIndex: t.turnIndex,
        // Cap per-field text so a token holder cannot submit unbounded
        // billable judge payloads (real spike utterances are far shorter).
        source: String(t.source || "").slice(0, 2000),
        translation: String(t.translation || "").slice(0, 2000),
      }));
    try {
      const results = await runSemanticReview(inputs);
      res.json({ results });
    } catch (e) {
      res.status(502).json({ error: (e as Error).message });
    }
  });

  // Run #2 forensic analyzer — replays the stand's full event log through the
  // pure analyzer (5 suspicions + first 1→1 break). Dev-only, token-protected.
  app.post("/translator-spike/analyze", (req, res) => {
    if (!isSpikeEnabled()) return res.status(404).send("Not found");
    const token = req.headers["x-spike-token"];
    if (!isValidSpikeToken(typeof token === "string" ? token : null)) {
      return res.status(403).json({ error: "invalid token" });
    }
    const raw = Array.isArray(req.body?.entries) ? req.body.entries : [];
    const clientDropped = Number(req.body?.droppedEntries) || 0;
    const { entries, truncated, droppedEntries } = prepareForensicEntries(raw, clientDropped);
    try {
      res.json({ forensics: analyzeForensicLog(entries, { truncated, droppedEntries }) });
    } catch (e) {
      res.status(500).json({ error: (e as Error).message });
    }
  });
}

/**
 * Sanitize + cap the submitted forensic log HONESTLY: if the payload exceeds
 * the cap, or the client reports it already dropped entries, the analysis is
 * marked truncated so the analyzer fail-closes (all INCONCLUSIVE, no
 * first-break claim from partial evidence). Exported for tests.
 */
export const FORENSIC_ENTRY_CAP = 50000;
export function prepareForensicEntries(
  raw: any[],
  clientDroppedEntries = 0,
): { entries: ForensicLogEntry[]; truncated: boolean; droppedEntries: number } {
  const overflow = Math.max(0, raw.length - FORENSIC_ENTRY_CAP);
  const droppedEntries = overflow + Math.max(0, clientDroppedEntries);
  const entries: ForensicLogEntry[] = raw.slice(0, FORENSIC_ENTRY_CAP).map((e: any, i: number) => ({
      seq: typeof e?.seq === "number" ? e.seq : i,
      ts: typeof e?.ts === "number" ? e.ts : 0,
      type: String(e?.type || ""),
      playbackActive: typeof e?.playbackActive === "boolean" ? e.playbackActive : undefined,
      playbackActiveAtSpeechStart:
        typeof e?.playbackActiveAtSpeechStart === "boolean" ? e.playbackActiveAtSpeechStart : undefined,
      itemId: typeof e?.itemId === "string" ? e.itemId : undefined,
      responseId: typeof e?.responseId === "string" ? e.responseId : undefined,
      sourceItemId: typeof e?.sourceItemId === "string" ? e.sourceItemId : undefined,
      text: typeof e?.text === "string" ? e.text.slice(0, 2000) : undefined,
      reason: typeof e?.reason === "string" ? e.reason : undefined,
      code: typeof e?.code === "string" ? e.code : undefined,
      detail: typeof e?.detail === "string" ? e.detail : undefined,
    }));
  return { entries, truncated: droppedEntries > 0, droppedEntries };
}

function buildSpikePageHtml(): string {
  return `<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>Translator Realtime Spike (dev)</title>
<style>
  :root { --bg:#f6f6f8; --card:#fff; --sub:#6b7280; --accent:#6d28d9; --err:#dc2626; --ok:#059669; }
  body { font-family: -apple-system, system-ui, sans-serif; background:var(--bg); margin:0; padding:16px; color:#111; }
  h1 { font-size:18px; margin:0 0 4px; }
  .sub { color:var(--sub); font-size:13px; margin-bottom:12px; }
  .row { display:flex; gap:8px; align-items:center; flex-wrap:wrap; margin-bottom:12px; }
  button { padding:10px 18px; border:0; border-radius:10px; font-size:15px; cursor:pointer; }
  select { padding:6px 8px; border-radius:8px; border:1px solid #d1d5db; font-size:14px; }
  label { font-size:13px; color:var(--sub); }
  #startBtn { background:var(--accent); color:#fff; }
  #stopBtn { background:#e5e7eb; }
  #status { font-size:13px; color:var(--sub); }
  .cols { display:grid; grid-template-columns: 1fr 1fr; gap:12px; }
  @media (max-width:800px){ .cols { grid-template-columns:1fr; } }
  .card { background:var(--card); border-radius:14px; padding:12px; box-shadow:0 1px 3px rgba(0,0,0,.06); margin-bottom:12px; }
  .card h2 { font-size:14px; margin:0 0 8px; }
  #feed { max-height:340px; overflow-y:auto; font-size:14px; }
  .turn { border-bottom:1px solid #eee; padding:6px 0; }
  .src { color:#111; }
  .dst { color:var(--accent); }
  .err { color:var(--err); font-size:13px; }
  .cx { color:#b45309; font-size:13px; }
  table { border-collapse:collapse; width:100%; font-size:12px; }
  th,td { border-bottom:1px solid #eee; padding:4px 6px; text-align:right; }
  th:first-child, td:first-child { text-align:left; }
  #summary { font-size:13px; line-height:1.7; }
  .lag-ok { color:var(--ok); } .lag-warn { color:#d97706; } .lag-bad { color:var(--err); }
  .smallbtn { background:#e5e7eb; font-size:13px; padding:6px 12px; }
  #exportStatus { min-height:18px; margin-top:6px; }
  .cls-FAITHFUL { color:var(--ok); } .cls-ADDED_CONTENT,.cls-UNSOLICITED_RESPONSE { color:var(--err); font-weight:600; }
  .cls-UNCERTAIN { color:#d97706; }
  .evrow { font-size:12px; border-bottom:1px solid #eee; padding:5px 0; }
  .evrow select { font-size:12px; padding:2px 4px; }
</style>
</head>
<body>
<h1>Translator Realtime Spike — Run #2 stand</h1>
<!-- Copilot comparison entry frozen; retained implementation is not exposed. -->
<div class="sub">Dev-only, no telephony or iOS. Use headphones. Realtime has server VAD; Live has continuous audio, no VAD/turn IDs and no measured turn-end latency. Live: $0.05/min, max 5 minutes, shared $20 Dev series, no backend/tools/recording. For Live, stop first, change controls, then explicitly Start; no automatic paid restart.</div>
<div class="row">
  <label>Provider <select id="providerSel"><option value="openai-realtime" selected>Current realtime translator</option><option value="openai-realtime-translate">OpenAI gpt-realtime-translate</option><option value="openai-live-1.1">GPT-Live-1.1 · Live API · $0.05/min · max 5 min</option></select></label>
  <label>Mode <select id="directionSel"><option value="bidirectional" selected>Bidirectional Russian ↔ English</option><option value="directed">One-way output language</option></select></label>
  <label>Input <select id="inLang"><option value="auto" selected>Auto</option><option value="ru">Russian</option><option value="en">English</option><option value="es">Spanish</option></select></label>
  <label>Output <select id="outLang"><option value="en" selected>English</option><option value="ru">Russian</option><option value="es">Spanish</option></select></label>
  <label>Voice <select id="voiceSel"><option value="marin" selected>Marin (female)</option><option value="cedar">Cedar (male)</option></select></label>
</div>
<div class="row">
  <button id="startBtn">Start session</button>
  <button id="stopBtn" disabled>Stop</button>
  <span id="status">idle</span>
</div>
<div class="cols">
  <div>
    <div class="card"><h2>Transcript</h2><div id="feed"></div></div>
    <div class="card"><h2>Cancellation forensics <span class="sub" id="cxCount"></span></h2><div id="cxList" class="sub">no cancellations yet</div></div>
  </div>
  <div>
    <div class="card">
      <h2>Per-turn metrics
        <button id="reviewBtn" class="smallbtn">Run semantic review</button>
        <button id="exportBtn" class="smallbtn">Export report JSON</button>
      </h2>
      <div id="exportStatus" class="sub" aria-live="polite"></div>
      <table id="mtable"><thead><tr>
        <th>#</th><th>latency ms</th><th>in ms</th><th>out ms</th><th>cost $</th><th>review</th>
      </tr></thead><tbody></tbody></table>
      <h2 style="margin-top:10px">Scorecard</h2>
      <div id="summary">—</div>
    </div>
  </div>
</div>
<script>
const TOKEN = ${JSON.stringify(SPIKE_TOKEN)};
const RATE = ${SAMPLE_RATE};
let ws=null, ctx=null, workletNode=null, mediaStream=null;
let playhead=0, running=false, restarting=false, starting=false, startEpoch=0;
let pendingConfig=null, stopWaitTimer=null;
// Continuous-output providers (gpt-realtime-translate) stream audio the whole
// session INCLUDING silence between phrases. Gating the mic on "any queued
// playback" therefore gates it FOREVER (the Run: «он вообще не реагирует»).
// The gate must key off the last AUDIBLE (voiced) chunk instead — silence
// chunks keep the playhead moving but must not silence the microphone.
let voicedPlayhead=0;
const VOICED_RMS=0.004; // normalized float RMS; digital/near silence is far below
const turns=[];              // per-turn metrics from provider (completed + cancelled)
const sourceUtterances=[];   // evidence: every recognized source utterance
const cancellations=[];      // forensic records
let review={ results:{}, ranAt:null };  // turnIndex -> {classification, reason}
// Half-duplex mic gate (task: stop the playback→mic feedback loop): while
// translated audio is audibly playing — plus a short echo tail — microphone
// frames are NOT sent to the provider. The gate sits BEFORE the websocket
// send, so a gated interval can never produce a committed source turn.
const GATE_TAIL_MS=${MIC_GATE_TAIL_MS};
const micGate=(${createMicGate.toString()})({tailMs:GATE_TAIL_MS});
const gatedFrameAction=${gatedFrameAction.toString()};
// Continuous-input providers (no turn lifecycle) require an unbroken audio
// timeline: capabilities from session_config are authoritative; before the
// config arrives, fall back to the selected provider.
function continuousInput(){
  if(sessionConfig&&sessionConfig.capabilities) return sessionConfig.capabilities.turnLifecycle===false;
  return document.getElementById('providerSel').value==='openai-realtime-translate';
}
let gatedIntervals=0, totalGatedMs=0;
// FULL forensic event log (Run #2 spec): every provider event + client-side
// mic/playback lifecycle entries, each stamped with seq, client ts and
// the
// playback state AT THAT MOMENT. Exported verbatim in the JSON report and
// replayed through the server analyzer for the 5-suspicion verdict.
const eventLog=[]; let evSeq=0;
// Honest capture-completeness accounting: if the in-memory cap is ever hit,
// dropped entries are COUNTED (never silently discarded) and the analyzer
// fail-closes on the truncated log.
let eventLogDropped=0;
const invariantViolations=[];
let suppressedMicroturnsCount=0;
let lastSpeechStartHadPlayback=false;
const feedbackByItem={};   // itemId -> speech_started fired during playback
function logEv(entry){
  entry.seq=evSeq++; entry.ts=Date.now(); entry.playbackActive=playbackActive();
  eventLog.push(entry);
  if(eventLog.length>200000){ eventLog.shift(); eventLogDropped++; }
  return entry;
}
let sessionMeta=null, sessionConfig=null, sessionStartTs=0, errors=[];
// Finished runs (each with its own immutable config + evidence). A control
// change archives the current run so one scorecard never mixes configs.
const completedRuns=[];
const computeScorecard=${computeScorecard.toString()};
const archiveRunSnapshot=${archiveCurrentRun.toString()};
function currentRunState(now){
  return {
    session:sessionMeta, sessionConfig, turns, sourceUtterances, cancellations,
    review, sessionStartTs, now, errors, invariantViolations,
    suppressedMicroturnsCount, gatedIntervals, totalGatedMs, eventLog,
    eventLogDropped
  };
}
function computeCurrentScorecard(){ return computeScorecard(currentRunState(Date.now())); }
function archiveCurrentRun(reason){
  // Close an in-progress gate interval INTO the run being archived, so its
  // duration is charged to the correct scorecard and the next run never
  // starts with an unpaired gate_end.
  const now=Date.now();
  const gClose=micGate.feed({playbackActive:false,msSinceLastPlaybackEnd:Number.MAX_SAFE_INTEGER,now});
  if(gClose.transition==='gate_end'){ totalGatedMs+=gClose.gatedMs||0; logEv({type:'gate_end', gatedMs:gClose.gatedMs, closedBy:'run_boundary'}); }
  const archived=archiveRunSnapshot(currentRunState(now),reason,new Date(now).toISOString());
  if(archived) completedRuns.push(archived);
  turns.length=0; sourceUtterances.length=0; cancellations.length=0;
  review={ results:{}, ranAt:null }; errors=[];
  sessionMeta=null; sessionConfig=null; sessionStartTs=0;
  eventLog.length=0; eventLogDropped=0; invariantViolations.length=0; evSeq=0;
  gatedIntervals=0; totalGatedMs=0; lastPlaybackEndTs=0; lastMicLogTs=0;
  suppressedMicroturnsCount=0;
  for(const k in feedbackByItem) delete feedbackByItem[k];
}
let lastSpeechStartTs=0, lastSpeechStopTs=0, lastPlaybackEndTs=0, lastMicLogTs=0;
const feed=document.getElementById('feed');
const statusEl=document.getElementById('status');
const startBtn=document.getElementById('startBtn');
const stopBtn=document.getElementById('stopBtn');

function setStatus(s){ statusEl.textContent=s; }
function addLine(cls, text){
  const d=document.createElement('div'); d.className='turn '+cls; d.textContent=text;
  feed.appendChild(d); feed.scrollTop=feed.scrollHeight;
  return d;
}
function playbackActive(){ return !!ctx && voicedPlayhead > ctx.currentTime + 0.05; }
function isMeaningful(t){ return !!t && t.replace(/[^\\p{L}\\p{N}]/gu,'').length >= 3; }

const WORKLET = \`
class CaptureProcessor extends AudioWorkletProcessor {
  constructor(){
    super();
    this.pending=new Float32Array(0);
    this.readPos=0;
    this.out=[];
    this.step=sampleRate/${SAMPLE_RATE};
  }
  process(inputs){
    const ch = inputs[0] && inputs[0][0];
    if (ch){
      // Safari commonly ignores AudioContext({sampleRate:24000}) and runs at
      // the device rate (usually 48 kHz). Resample the continuous microphone
      // timeline here so the provider always receives honest 24 kHz PCM.
      const all=new Float32Array(this.pending.length+ch.length);
      all.set(this.pending); all.set(ch,this.pending.length);
      while(this.readPos+1<all.length){
        const left=Math.floor(this.readPos), frac=this.readPos-left;
        this.out.push(all[left]+(all[left+1]-all[left])*frac);
        this.readPos+=this.step;
      }
      const consumed=Math.floor(this.readPos);
      this.pending=all.slice(consumed);
      this.readPos-=consumed;
      while (this.out.length >= 960){ // exactly 40 ms @24 kHz
        const frame=this.out.splice(0,960);
        const pcm = new Int16Array(frame.length);
        for (let i=0;i<frame.length;i++){ const s=Math.max(-1,Math.min(1,frame[i])); pcm[i]=s<0?s*0x8000:s*0x7FFF; }
        this.port.postMessage(pcm.buffer,[pcm.buffer]);
      }
    }
    return true;
  }
}
registerProcessor('capture-processor', CaptureProcessor);\`;

function resamplePcmFloat32(input,fromRate,toRate){
  if(fromRate===toRate) return input;
  const outLen=Math.max(1,Math.round(input.length*toRate/fromRate));
  const out=new Float32Array(outLen);
  const step=fromRate/toRate;
  for(let i=0;i<outLen;i++){
    const pos=i*step, left=Math.floor(pos), frac=pos-left;
    const a=input[Math.min(left,input.length-1)];
    const b=input[Math.min(left+1,input.length-1)];
    out[i]=a+(b-a)*frac;
  }
  return out;
}

function playChunk(b64){
  const bin=atob(b64); const n=bin.length/2;
  const f=new Float32Array(n);
  for(let i=0;i<n;i++){
    let v=bin.charCodeAt(2*i)|(bin.charCodeAt(2*i+1)<<8);
    if(v>=0x8000)v-=0x10000;
    f[i]=v/0x8000;
  }
  // The provider returns 24 kHz PCM. Resample for the device AudioContext so
  // iPhone playback keeps the correct speed, pitch and gate duration.
  const playback=resamplePcmFloat32(f,RATE,ctx.sampleRate);
  const buf=ctx.createBuffer(1,playback.length,ctx.sampleRate); buf.getChannelData(0).set(playback);
  const src=ctx.createBufferSource(); src.buffer=buf; src.connect(ctx.destination);
  const wasActive=playbackActive();
  const t=Math.max(ctx.currentTime+0.02, playhead);
  src.start(t); playhead=t+buf.duration;
  // Track the scheduled end of the last AUDIBLE chunk — this (not the raw
  // playhead) drives the mic gate, so a continuous silence stream never
  // gates the microphone.
  let sq=0; for(let i=0;i<n;i++) sq+=f[i]*f[i];
  if(Math.sqrt(sq/Math.max(1,n))>VOICED_RMS) voicedPlayhead=Math.max(voicedPlayhead, t+buf.duration);
  if(!wasActive) logEv({type:'playback_start'});
  src.onended=()=>{ if(!playbackActive()){ lastPlaybackEndTs=Date.now(); logEv({type:'playback_end'}); } };
}

let curSrcEl=null, curDstEl=null, dstAccum='';
function onMsg(ev){
  let m; try{ m=JSON.parse(ev.data); }catch{ return; }
  if(m.type==='session_usage'){
    sessionConfig=sessionConfig||{provider:'openai-live-1.1',capabilities:{turnLifecycle:false}};
    sessionConfig.liveUsage=m;
    logEv({type:'session_usage',usageSeconds:m.usageSeconds,model:m.actualModel});
    renderMetrics(); return;
  }
  if(m.type==='stopped'){
    clearTimeout(stopWaitTimer); stopWaitTimer=null;
    const socket=ws;ws=null;try{socket&&socket.close();}catch{}
    pendingConfig=null; setControlsLocked(false);
    startBtn.disabled=false; renderMetrics(); return;
  }
  if(m.type==='audio'){ logEv({type:'translated_audio', responseId:m.responseId||null, bytes:m.data?m.data.length:0}); playChunk(m.data); return; }
  if(m.type==='session_config'){ sessionConfig=m; logEv({type:'session_config'}); return; }
  if(m.type==='ready'){ sessionMeta=m; if(sessionConfig)sessionConfig.actualModel=m.model; logEv({type:'ready'}); setStatus('live — speak ('+m.model+', voice '+(m.voice||'?')+', mic '+(ctx?ctx.sampleRate:'?')+' Hz → '+RATE+' Hz)'); return; }
  if(m.type==='speech_started'){
    lastSpeechStartTs=Date.now();
    // THE feedback flag from the spec: was our own translated audio still
    // audibly playing when VAD opened a new input turn?
    lastSpeechStartHadPlayback=playbackActive();
    logEv({type:'speech_started', playbackActiveAtSpeechStart:lastSpeechStartHadPlayback});
    if(lastSpeechStartHadPlayback) addLine('cx','⚠ speech_started while translated audio was still playing (possible playback feedback)');
    setStatus('listening…'); curSrcEl=null; curDstEl=null; dstAccum='';
    return;
  }
  if(m.type==='speech_stopped'){ lastSpeechStopTs=Date.now(); logEv({type:'speech_stopped'}); setStatus('translating…'); return; }
  if(m.type==='input_committed'){
    feedbackByItem[m.itemId]=lastSpeechStartHadPlayback;
    logEv({type:'input_committed', itemId:m.itemId, speechStartedDuringPlayback:lastSpeechStartHadPlayback});
    return;
  }
  if(m.type==='response_created'){
    logEv({type:'response_created', responseId:m.responseId||null, sourceItemId:m.sourceItemId||null});
    return;
  }
  if(m.type==='invariant_violation'){
    const rec={seq:evSeq, ts:Date.now(), code:m.code, detail:m.detail, itemId:m.itemId||null, responseId:m.responseId||null};
    invariantViolations.push(rec);
    logEv({type:'invariant_violation', code:m.code, detail:m.detail, itemId:m.itemId||null, responseId:m.responseId||null});
    addLine('err','⛔ INVARIANT BROKEN: '+m.code+' — '+m.detail);
    renderMetrics();
    return;
  }
  if(m.type==='source_transcript'){
    // Keyed by the provider's stable item id — association with translations
    // and cancellations happens at scorecard time via sourceItemId matching,
    // never by event arrival order (transcription events arrive async).
    const suspectedFeedback=m.itemId?!!feedbackByItem[m.itemId]:false;
    sourceUtterances.push({ index:sourceUtterances.length, itemId:m.itemId||null, ts:Date.now(), text:m.text, meaningful:isMeaningful(m.text), suspectedFeedback });
    logEv({type:'source_transcript', itemId:m.itemId||null, text:m.text, startMs:m.startMs, endMs:m.endMs});
    curSrcEl=addLine('src','🎙 '+m.text+(suspectedFeedback?'  ⚠ (turn opened during playback)':''));
    return;
  }
  if(m.type==='translated_transcript_delta'){
    logEv({type:'translated_transcript_delta', responseId:m.responseId||null, text:m.text, startMs:m.startMs, endMs:m.endMs});
    dstAccum+=m.text;
    if(!curDstEl) curDstEl=addLine('dst','→ ');
    curDstEl.textContent='→ '+dstAccum; return;
  }
  if(m.type==='translated_transcript_done'){
    logEv({type:'translated_transcript_done', responseId:m.responseId||null, text:m.text});
    if(!curDstEl) curDstEl=addLine('dst','');
    curDstEl.textContent='→ '+m.text; dstAccum='';
    return;
  }
  if(m.type==='response_cancelled'){
    // Forensic evidence captured at the moment of cancellation. The
    // sourceItemId comes from the provider's FIFO attribution — stable
    // even during barge-in, unlike "newest untranslated" guessing.
    logEv({type:'response_cancelled', responseId:m.responseId||null, sourceItemId:m.sourceItemId||null, reason:m.reason});
    const rec={
      index:cancellations.length, ts:m.ts, reason:m.reason,
      sourceItemId:m.sourceItemId||null, responseId:m.responseId||null,
      playbackActiveAtCancel:playbackActive(),
      msSinceLastPlaybackEnd:lastPlaybackEndTs?Date.now()-lastPlaybackEndTs:null,
      msSinceSpeechStart:lastSpeechStartTs?Date.now()-lastSpeechStartTs:null,
      classification:'UNKNOWN',
      heuristic: playbackActive() ? 'playback was active — check PLAYBACK_FEEDBACK vs intentional barge-in' : 'no playback active — check FALSE_PREMATURE_CANCEL vs new utterance',
    };
    cancellations.push(rec);
    addLine('cx','✂ response cancelled ('+m.reason+') — classify below');
    renderCancellations(); renderMetrics();
    return;
  }
  if(m.type==='suppressed_microturn'){
    suppressedMicroturnsCount++;
    logEv({type:'suppressed_microturn', itemId:m.itemId||null, responseId:m.responseId||null, reason:m.reason, audioMs:m.audioMs??null});
    addLine('cx','🔇 micro-turn suppressed ('+m.reason+(m.audioMs!=null?' '+m.audioMs+'ms':'')+') — no translation produced');
    renderMetrics();
    return;
  }
  if(m.type==='turn_completed'){ logEv({type:'turn_completed', itemId:m.metrics.sourceItemId||null, responseId:m.metrics.responseId||null, cancelled:!!m.metrics.cancelled}); turns.push(m.metrics); renderMetrics(); setStatus('live — speak'); return; }
  if(m.type==='error'){ logEv({type:'error', text:m.message}); errors.push(m.message); addLine('err','⚠ '+m.message); if(m.fatal){ stopAll('provider error'); } return; }
}

const CX_CLASSES=['UNKNOWN','VALID_BARGE_IN','FALSE_PREMATURE_CANCEL','PLAYBACK_FEEDBACK'];
function renderCancellations(){
  document.getElementById('cxCount').textContent='('+cancellations.length+')';
  const box=document.getElementById('cxList');
  if(!cancellations.length){ box.textContent='no cancellations yet'; return; }
  box.innerHTML='';
  for(const c of cancellations){
    const d=document.createElement('div'); d.className='evrow';
    const sel=document.createElement('select');
    for(const cls of CX_CLASSES){ const o=document.createElement('option'); o.value=cls; o.textContent=cls; if(cls===c.classification)o.selected=true; sel.appendChild(o); }
    sel.onchange=()=>{ c.classification=sel.value; renderMetrics(); };
    const srcU=c.sourceItemId?sourceUtterances.find(u=>u.itemId===c.sourceItemId):null;
    d.append('#'+c.index+' '+new Date(c.ts).toLocaleTimeString()+' reason='+c.reason+' | playback@cancel='+c.playbackActiveAtCancel+' | src: '+(srcU?('«'+srcU.text.slice(0,60)+'»'):'(transcript pending/unknown)')+' | '+c.heuristic+' ');
    d.appendChild(sel);
    box.appendChild(d);
  }
}

function renderMetrics(){
  const tb=document.querySelector('#mtable tbody'); tb.innerHTML='';
  for(const t of turns){
    const tr=document.createElement('tr');
    const lag=t.cancelled?null:t.latencyMs;
    const cls=lag==null?'':(lag<=1200?'lag-ok':lag<=2000?'lag-warn':'lag-bad');
    const r=review.results[t.turnIndex];
    const rlabel=t.cancelled?'✂ cancelled':(r?('<span class="cls-'+r.classification+'" title="'+(r.reason||'')+'">'+r.classification+'</span>'):'—');
    tr.innerHTML='<td>'+t.turnIndex+'</td><td class="'+cls+'">'+(lag??'—')+'</td><td>'+(t.audioInMs??'—')+'</td><td>'+(t.audioOutMs??'—')+'</td><td>'+(t.estimatedCostUsd!=null?t.estimatedCostUsd.toFixed(4):'—')+'</td><td>'+rlabel+'</td>';
    tb.appendChild(tr);
  }
  const sc=computeCurrentScorecard();
  document.getElementById('summary').innerHTML=
    'turns: <b>'+sc.total_turns+'</b> (cancelled: '+sc.total_cancellations+')<br>'+
    'latency: median <b>'+(sc.latency_median_ms??'—')+'</b> ms, p95 <b>'+(sc.latency_p95_ms??'—')+'</b> ms<br>'+
    'cancellations — barge-in: '+sc.valid_barge_ins+', false/premature: <b class="'+(sc.false_premature_cancellations?'err':'')+'">'+sc.false_premature_cancellations+'</b>, feedback: <b class="'+(sc.playback_feedback_cancellations?'err':'')+'">'+sc.playback_feedback_cancellations+'</b>, unknown: '+sc.unknown_cancellations+'<br>'+
    'source turns: '+sc.completed_source_turns+', translated: '+sc.successfully_translated_turns+', '+(sc.lost_completed_translations==null?'lost: n/a (no provider item ids — local FIFO segments)':('<b class="'+(sc.lost_completed_translations?'err':'')+'">lost: '+sc.lost_completed_translations+'</b> (rate '+sc.lost_translation_rate+')'))+'<br>'+
    'semantic review: '+(sc.semantic_review_ran?('faithful '+sc.faithful_count+', added <b class="'+(sc.added_content_count?'err':'')+'">'+sc.added_content_count+'</b>, unsolicited <b class="'+(sc.unsolicited_response_count?'err':'')+'">'+sc.unsolicited_response_count+'</b>, uncertain '+sc.uncertain_translation_count):'not run')+'<br>'+
    'total est. cost: <b>'+(sc.total_estimated_cost_usd==null?'UNKNOWN':('$'+sc.total_estimated_cost_usd.toFixed(4)))+'</b>, per active-audio min: '+(sc.cost_per_active_audio_minute!=null?('$'+sc.cost_per_active_audio_minute):'—')+', per wall-clock min: '+(sc.cost_per_wall_clock_minute!=null?('$'+sc.cost_per_wall_clock_minute):'—')+'<br>'+
    'invariant violations (1→1 rule): <b class="'+(sc.invariant_violations?'err':'')+'">'+sc.invariant_violations+'</b>, feedback-suspect source turns: <b class="'+(sc.feedback_suspect_source_turns?'err':'')+'">'+sc.feedback_suspect_source_turns+'</b><br>'+
    'mic gate (half-duplex): '+sc.mic_gate_intervals+' intervals, '+(sc.mic_gate_total_ms/1000).toFixed(1)+' s gated; feedback-suspect turns: <b class="'+(sc.feedback_suspect_source_turns?'err':'')+'">'+sc.feedback_suspect_source_turns+'</b>, invariant violations: <b class="'+(sc.invariant_violations?'err':'')+'">'+sc.invariant_violations+'</b><br>'+
    'suppressed micro-turns (noise/too-short): <b class="'+(sc.suppressed_microturns?'err':'')+'">'+sc.suppressed_microturns+'</b><br>'+
    'errors: '+sc.errors;
}

document.getElementById('reviewBtn').onclick=async()=>{
  const btn=document.getElementById('reviewBtn');
  // Source text reconciled by stable item id (handles input transcription
  // arriving after its response); adapter transcript is only a fallback for
  // unattributed turns.
  const srcFor=t=>{ const u=t.sourceItemId?sourceUtterances.find(u=>u.itemId===t.sourceItemId):null; return (u&&u.text)||t.sourceTranscript||''; };
  const payload=turns.filter(t=>!t.cancelled&&(srcFor(t)||t.translatedTranscript)).map(t=>({turnIndex:t.turnIndex,source:srcFor(t),translation:t.translatedTranscript||''}));
  if(!payload.length){ alert('no completed turns to review yet'); return; }
  btn.disabled=true; btn.textContent='reviewing…';
  try{
    const r=await fetch('/translator-spike/review',{method:'POST',headers:{'Content-Type':'application/json','x-spike-token':TOKEN},body:JSON.stringify({turns:payload})});
    if(!r.ok){ throw new Error('review failed: '+r.status+' '+await r.text()); }
    const data=await r.json();
    for(const res of data.results){ review.results[res.turnIndex]=res; }
    review.ranAt=new Date().toISOString();
    renderMetrics();
  }catch(e){ alert(e.message); }
  btn.disabled=false; btn.textContent='Run semantic review';
};

document.getElementById('exportBtn').onclick=()=>{
  const exportStatus=document.getElementById('exportStatus');
  exportStatus.className='sub';
  exportStatus.textContent='Preparing JSON…';
  try{
    // Raw evidence is already included and can be analyzed from the export.
    // Keep analysis out of the user gesture and out of the save path.
    const forensics={
      status:'DEFERRED_TO_REPORT_ANALYSIS',
      reason:'Browser export intentionally does not wait for forensic analysis'
    };
    const report={ generatedAt:new Date().toISOString(),
      currentRun:{ session:sessionMeta, sessionConfig, scorecard:computeCurrentScorecard(),
        turns, sourceUtterances, cancellations,
        semanticReview:review, errors,
        invariantViolations, forensics, eventLog, eventLogDropped,
        eventLogComplete: eventLogDropped===0 },
      completedRuns };
    const json=JSON.stringify(report);
    const filename='translator-spike-run2-report.json';
    const blob=new Blob([json],{type:'application/json'});
    const url=URL.createObjectURL(blob);
    const hint=document.createElement('span');
    hint.textContent='JSON готов — нажми ссылку: ';
    const a=document.createElement('a');
    a.href=url; a.download=filename; a.target='_blank'; a.rel='noopener';
    a.textContent='Open / save JSON report';
    a.className='smallbtn'; a.style.display='inline-block'; a.style.marginTop='4px';
    // The visible link is the primary iOS fallback. If Safari ignores the
    // download attribute, it opens the JSON and the user can use Safari Share.
    exportStatus.replaceChildren(hint,a);
    exportStatus.className='lag-ok';

    // Best-effort native Share, deliberately not awaited: a stalled or
    // unsupported Share implementation must never hide the working link.
    const file=new File([json],filename,{type:'application/json'});
    const canShareFiles=!!navigator.share && (!navigator.canShare || navigator.canShare({files:[file]}));
    if(canShareFiles){
      navigator.share({title:'TalkHint translator report',files:[file]}).catch(()=>{});
    }
  }catch(e){
    exportStatus.className='err';
    exportStatus.textContent='Export failed: '+(e&&e.message?e.message:String(e));
    addLine('err','⚠ JSON export failed: '+(e&&e.message?e.message:String(e)));
  }
};

function controlsMsg(){
  return { type:'start',
    consent:false,
    provider:document.getElementById('providerSel').value,
    direction:document.getElementById('directionSel').value,
    inputLang:document.getElementById('inLang').value,
    outputLang:document.getElementById('outLang').value,
    voice:document.getElementById('voiceSel').value };
}

function setControlsLocked(locked){
  for(const id of ['providerSel','directionSel','inLang','outLang','voiceSel']){
    document.getElementById(id).disabled=locked;
  }
  if(!locked) syncProviderControls();
}

// Capabilities-aware controls (task #286): gpt-realtime-translate has NO
// fixed voice selection (dynamic voice adaptation) — hide the dead selector
// instead of pretending it works. Provider limitation, not a bug.
function syncProviderControls(){
  const p=document.getElementById('providerSel').value;
  const directionSel=document.getElementById('directionSel');
  const pairOption=directionSel.querySelector('option[value="bidirectional"]');
  const inputSel=document.getElementById('inLang');
  const outputSel=document.getElementById('outLang');
  const voiceLabel=document.getElementById('voiceSel').parentElement;
  voiceLabel.style.display = (p==='openai-realtime-translate') ? 'none' : '';
  pairOption.disabled = p!=='openai-realtime' && p!=='openai-live-1.1';
  if(p==='openai-realtime-translate' && directionSel.value==='bidirectional'){
    directionSel.value='directed';
  }
  const pair=directionSel.value==='bidirectional';
  if(pair) inputSel.value='auto';
  inputSel.disabled=pair;
  outputSel.disabled=pair;
}

async function start(){
  if(starting||running||ws) return;
  // Read every selector exactly once, before the first await. Consent belongs
  // to THIS snapshot, never to a later mutable provider selector.
  const selected=Object.freeze(controlsMsg());
  const epoch=++startEpoch, current=()=>epoch===startEpoch;
  starting=true; pendingConfig=selected;
  startBtn.disabled=true;
  stopBtn.disabled=false;
  setControlsLocked(true);
  try{
    if(sessionConfig) archiveCurrentRun('manual new run');
    let liveConsent=false;
    if(selected.provider==='openai-live-1.1'){
      const r=await fetch('/translator-spike/live-budget');
      if(!current())return;
      if(!r.ok)throw new Error('Live budget unavailable');
      const b=await r.json();
      if(!current())return;
      if(b.remainingMicroUsd<500000||!b.runs||Object.values(b.runs).some(r=>r.state!=='settled')){
        throw new Error('Live budget blocked: active or UNKNOWN usage, or insufficient remaining budget. No retry.');
      }
      liveConsent=confirm('Paid GPT-Live-1.1: $0.05/min, max 5 minutes. Shared Dev series $20; remaining $'+(b.remainingMicroUsd/1e6).toFixed(2)+
        '. Mode '+selected.direction+', input '+selected.inputLang+', output '+selected.outputLang+', voice '+selected.voice+
        '. Unknown usage blocks the next run. Start?');
      if(!liveConsent){stopAll('Live confirmation declined');return;}
    }
    const startRequest=Object.freeze({...selected,consent:liveConsent});
    pendingConfig=startRequest;
    const captured=await navigator.mediaDevices.getUserMedia({audio:{channelCount:1, echoCancellation:true, noiseSuppression:true}});
    if(!current()){captured.getTracks().forEach(t=>t.stop());return;}
    mediaStream=captured;
    const context=new (window.AudioContext||window.webkitAudioContext)({sampleRate:RATE});
    ctx=context;
    await context.resume();
    if(!current())return;
    const blobUrl=URL.createObjectURL(new Blob([WORKLET],{type:'application/javascript'}));
    try{await context.audioWorklet.addModule(blobUrl);}finally{URL.revokeObjectURL(blobUrl);}
    if(!current())return;
    const srcNode=context.createMediaStreamSource(captured);
    workletNode=new AudioWorkletNode(ctx,'capture-processor');
    srcNode.connect(workletNode);
    const proto=location.protocol==='https:'?'wss:':'ws:';
    const ticketResponse=await fetch('/api/admin/websocket-ticket',{method:'POST',headers:{'Content-Type':'application/json'},body:'{}'});
    if(!current())return;
    if(!ticketResponse.ok)throw new Error('Administrator session required');
    const adminTicket=(await ticketResponse.json()).ticket;
    if(!current())return;
    const socket=new WebSocket(proto+'//'+location.host+'/translator-spike-stream?token='+encodeURIComponent(TOKEN)+'&adminTicket='+encodeURIComponent(adminTicket));
    ws=socket;
    socket.binaryType='arraybuffer';
    socket.onopen=()=>{
      if(!current()||ws!==socket||socket.readyState!==1)return;
      socket.send(JSON.stringify(startRequest));
      starting=false;running=true;
      setControlsLocked(startRequest.provider==='openai-live-1.1');
      setStatus('connecting to provider…'); if(!sessionStartTs) sessionStartTs=Date.now();
    };
    socket.onmessage=event=>{if(ws===socket)onMsg(event);};
    socket.onclose=()=>{
      if(ws!==socket)return;
      ws=null;
      stopAll(startRequest.provider==='openai-live-1.1'
        ? 'connection closed; final Live usage may be UNKNOWN; no automatic retry' : 'connection closed');
    };
    socket.onerror=()=>{if(ws===socket)addLine('err','⚠ websocket error');};
    workletNode.port.onmessage=(e)=>{
      const now=Date.now();
      // Half-duplex gate: never send mic audio while our own translation is
      // playing (plus GATE_TAIL_MS echo tail). Gated intervals are logged as
      // first-class forensic events.
      // Gate decision uses the SCHEDULED playback end (playhead), not the
      // onended callback: audio plays until playhead by construction, so
      // (currentTime - playhead) is negative while ANY queued audio remains
      // and counts the echo tail from the true end — no leak window around
      // the last chunk.
      const schedMs=(ctx&&voicedPlayhead>0)?((ctx.currentTime-voicedPlayhead)*1000):(lastPlaybackEndTs?now-lastPlaybackEndTs:null);
      const g=micGate.feed({
        playbackActive:playbackActive(),
        msSinceLastPlaybackEnd:schedMs,
        now });
      if(g.transition==='gate_start'){ gatedIntervals++; logEv({type:'gate_start'}); }
      if(g.transition==='gate_end'){ totalGatedMs+=g.gatedMs||0; logEv({type:'gate_end', gatedMs:g.gatedMs}); }
      // Coarse microphone timeline: one mic_audio log entry per second keeps
      // the export readable while still proving when the mic was capturing,
      // whether playback was active and whether the frame was gated.
      if(now-lastMicLogTs>=1000){ lastMicLogTs=now; logEv({type:'mic_audio', chunkMs:40, gated:!g.send}); }
      if(ws && ws.readyState===1){
        const action=gatedFrameAction({send:g.send, continuousInput:continuousInput()});
        if(action==='send'){ ws.send(e.data); }
        else if(action==='silence'){ ws.send(new ArrayBuffer(e.data.byteLength)); }
      }
    };
    stopBtn.disabled=false; playhead=0; voicedPlayhead=0;
  }catch(e){
    if(!current())return;
    addLine('err','⚠ '+e.message); stopAll('startup failed');
  }
}

function stopAll(reason){
  const live=(sessionConfig||pendingConfig)?.provider==='openai-live-1.1';
  ++startEpoch;starting=false;running=false;
  clearTimeout(stopWaitTimer);stopWaitTimer=null;
  const socket=ws, wait=!!(live&&socket&&socket.readyState===1);
  try{socket&&socket.readyState===1&&socket.send(JSON.stringify({type:'stop'}));}catch{}
  if(!wait){ws=null;try{socket&&socket.close();}catch{} pendingConfig=null;}
  else stopWaitTimer=setTimeout(()=>{
    if(ws!==socket)return;
    ws=null;pendingConfig=null;
    try{socket.close();}catch{}
    setControlsLocked(false);startBtn.disabled=false;
    setStatus('stopped; final Live usage UNKNOWN. No automatic retry; server budget remains authoritative.');
  },7000);
  try{ workletNode&&workletNode.disconnect(); }catch{}
  workletNode=null;
  try{ mediaStream&&mediaStream.getTracks().forEach(t=>t.stop()); }catch{}
  mediaStream=null;
  try{ ctx&&ctx.close(); }catch{} ctx=null;
  setStatus('stopped'+(reason?' ('+reason+')':''));
  setControlsLocked(wait);
  startBtn.disabled=wait; stopBtn.disabled=true;
  renderMetrics();
}

// Changing an experimental control while live = clean restart with the new
// config (spec: switching controls must never break the session).
async function restartWithControls(){
  if(starting){
    if(pendingConfig){
      for(const [id,key] of [['providerSel','provider'],['directionSel','direction'],['inLang','inputLang'],['outLang','outputLang'],['voiceSel','voice']]){
        document.getElementById(id).value=pendingConfig[key];
      }
    }
    setControlsLocked(true);return;
  }
  if(!running) return;
  if((sessionConfig&&sessionConfig.provider==='openai-live-1.1')||document.getElementById('providerSel').value==='openai-live-1.1'){
    addLine('cx','Stop Live first; choose settings and press Start explicitly. No automatic paid restart.');
    syncProviderControls(); return;
  }
  restarting=true;
  addLine('cx','↻ controls changed — archiving run, restarting session with new config');
  stopAll('controls changed');
  archiveCurrentRun('controls changed');
  renderMetrics(); renderCancellations();
  await new Promise(r=>setTimeout(r,300));
  restarting=false;
  if(document.getElementById('providerSel').value==='openai-live-1.1'){
    addLine('cx','Live requires explicit Start and confirmation. No automatic paid restart.');
    return;
  }
  start();
}
document.getElementById('inLang').onchange=restartWithControls;
document.getElementById('outLang').onchange=restartWithControls;
document.getElementById('voiceSel').onchange=restartWithControls;
document.getElementById('directionSel').onchange=()=>{ syncProviderControls(); restartWithControls(); };
document.getElementById('providerSel').onchange=()=>{ syncProviderControls(); restartWithControls(); };
syncProviderControls();

startBtn.onclick=start;
stopBtn.onclick=()=>stopAll('');
</script>
</body>
</html>`;
}
