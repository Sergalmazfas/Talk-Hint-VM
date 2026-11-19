import React, { useCallback, useEffect, useRef, useState } from "react";
import { RetellClient } from "retell-client-js-sdk";
import { AlertTriangle, Check, CircleAlert, Download, Mic, RefreshCw, Square, Volume2 } from "lucide-react";
import type { LiveSessionReport, LiveStatus, LiveVariant } from "../../../shared/agataVoiceLive";
import { AGATA_LIVE_BASE, SERIES_CAP_USD, MAX_LAB_CAP_USD, LAB_MAX_SECONDS, liveEndReason } from "../../../shared/agataVoiceLive";
import ReportHistory from "@/components/agata-voice-lab/ReportHistory";
import { BrowserSignalProbe, type ProbeState, type SignalEvent } from "@/lib/agata-voice-measurement";
import { uniqueSpeechMeasurements } from "@/lib/agata-voice-live-pairing";
import { savedRetellAdmission, retellError } from "@/lib/secretary-lab-retell";
import {
  boundedSignals,
  boundedTurns,
  MAX_BUFFERED_TURNS,
  pairUniqueMeasurements,
  type LiveTurnAnchor,
  type VoiceMeasurementMark,
  type UniqueMeasurementPair,
} from "@/lib/agata-voice-live-pairing";
import "./agata-voice-lab.css";

const initialProbeState: ProbeState = {
  state: "idle",
  inputDbfs: null,
  estimatedSpeechEnds: 0,
  sdkOutputAttached: false,
  localToneObserved: false,
};

const terminalStates = new Set(["ended", "failed", "stopped", "cancelled"]);
const isTerminal = (report: LiveSessionReport | null) => !report || terminalStates.has(report.state);
const livePostHeaders = {
  Accept: "application/json",
  "Content-Type": "application/json",
  "X-Agata-Voice-Lab": "1",
};

async function readJson<T>(response: Response): Promise<T> {
  const body = await response.json().catch(() => null);
  if (!response.ok) {
    const code = body?.error ?? body?.code;
    const explanations:Record<string,string> = {
      AGATA_LAB_LIMIT_BELOW_COMMITTED:"Новый лимит меньше уже учтённых расходов и резервов. Укажите большую сумму.",
      AGATA_LAB_LIMIT_CHANGED:"Лимит изменился в другой вкладке. Нажмите «Обновить».",
      AGATA_LAB_BUDGET_REACHED:"Остатка недостаточно для новой пробы и резерва модели. Можно увеличить и подтвердить дневной лимит.",
      AGATA_DAILY_BUDGET_REACHED:"Дневной лимит стенда достигнут. После остановки пробы можно выбрать и подтвердить новый лимит.",
      AGATA_SESSION_UNRECONCILED:"Предыдущая проба ещё активна или её расход не подтверждён. Остановите её и обновите отчёт.",
      AGATA_LAB_SPEND_UNRECONCILED:"Retell ещё не подтвердил расход предыдущей пробы. Обновите её отчёт в истории; платный вызов автоматически не повторяется.",
    };
    const message = explanations[code] ?? code ?? `HTTP ${response.status}`;
    throw Object.assign(new Error(String(message)), { status: response.status, code: body?.error ?? body?.code });
  }
  return body as T;
}

function money(value: unknown) {
  return typeof value === "number" && Number.isFinite(value) ? `$${value.toFixed(2)}` : "неизвестно";
}

function exportReport(report: LiveSessionReport) {
  const { lastReply: _ephemeralText, ...metadata } = report;
  const blob = new Blob([JSON.stringify(metadata, null, 2)], { type: "application/json" });
  const url = URL.createObjectURL(blob);
  const anchor = document.createElement("a");
  anchor.href = url;
  anchor.download = `talkhint-agata-live-${report.id}.json`;
  document.body.appendChild(anchor);
  anchor.click();
  anchor.remove();
  window.setTimeout(() => URL.revokeObjectURL(url), 1000);
}

export default function AgataVoiceLab() {
  const [status, setStatus] = useState<LiveStatus | null>(null);
  const [report, setReport] = useState<LiveSessionReport | null>(null);
  const [seriesId, setSeriesId] = useState("");
  const [capInput, setCapInput] = useState(String(SERIES_CAP_USD));
  const [variant, setVariant] = useState<LiveVariant>("A");
  const [consent, setConsent] = useState(false);
  const [probeState, setProbeState] = useState<ProbeState>(initialProbeState);
  const [voiceState, setVoiceState] = useState<"idle" | "connecting" | "listening" | "speaking">("idle");
  const [loading, setLoading] = useState(true);
  const [approving, setApproving] = useState(false);
  const [starting, setStarting] = useState(false);
  const [stopping, setStopping] = useState(false);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");

  const mountedRef = useRef(false);
  const probeRef = useRef<BrowserSignalProbe | null>(null);
  const probeStateRef = useRef<ProbeState>(initialProbeState);
  const localSignalsRef = useRef<SignalEvent[]>([]);
  const localEpochRef = useRef<number | null>(null);
  const sessionStartedAtRef = useRef<number | null>(null);
  const lastAnchorReceivedAtRef = useRef<number | null>(null);
  const latestAnchorKeyRef = useRef<string | null>(null);
  const seenTurnKeysRef = useRef<string[]>([]);
  const joinedSentRef = useRef(false);
  const turnAnchorsRef = useRef<LiveTurnAnchor[]>([]);
  const sentSpeechIdsRef = useRef(new Set<string>());
  const sessionRef = useRef<any>(null);
  const sessionIdRef = useRef<string | null>(null);
  const eventSourceRef = useRef<EventSource | null>(null);
  const pollTimerRef = useRef<number | null>(null);
  const requestIdRef = useRef<string | null>(null);
  const admissionUncertainRef = useRef(false);
  const seriesRequestIdRef = useRef<string | null>(null);
  const approvingRef = useRef(false);
  const sentTurnIdsRef = useRef<Set<string>>(new Set());
  const stoppingRef = useRef(false);
  const startLockRef = useRef(false);
  const sdkLiveRef = useRef(false);

  const updateReport = useCallback((next: LiveSessionReport) => {
    if (mountedRef.current) {
      setReport(next);
      if (isTerminal(next) && ["daily_budget_reached", "silence_30s", "silence_10m", "session_limit", "lab_runtime_restarted"].includes(next.endReason ?? ""))
        setError("");
      if (next.seriesBudget) setStatus(current => current ? { ...current, series: next.seriesBudget } : current);
    }
  }, []);

  const loadStatus = useCallback(async () => {
    setLoading(true);
    setError("");
    try {
      const next = await readJson<LiveStatus>(await fetch(`${AGATA_LIVE_BASE}/status`, {
        credentials: "include",
        headers: { Accept: "application/json" },
      }));
      if (!mountedRef.current) return;
      setStatus(next);
      setSeriesId(next.series?.id ?? "");
      setCapInput(String(next.series?.capUsd ?? SERIES_CAP_USD));
      if (next.session) {
        updateReport(next.session);
        sessionIdRef.current = next.session.id;
      }
    } catch (cause) {
      if (mountedRef.current) setError(cause instanceof Error ? cause.message : "Не удалось получить live-статус.");
    } finally {
      if (mountedRef.current) setLoading(false);
    }
  }, [updateReport]);

  const stopLocal = useCallback((reason: string) => {
    try {
      const ending = sessionRef.current?.end?.();
      if (ending?.catch) void ending.catch(() => undefined);
    } catch { /* SDK shutdown is best-effort here. */ }
    sessionRef.current = null;
    sdkLiveRef.current = false;
    if (mountedRef.current) setVoiceState("idle");
    probeRef.current?.stop(reason);
    eventSourceRef.current?.close();
    eventSourceRef.current = null;
    if (pollTimerRef.current !== null) window.clearTimeout(pollTimerRef.current);
    pollTimerRef.current = null;
  }, []);

  const requestCloudStop = useCallback((sessionId: string) => {
    return fetch(`${AGATA_LIVE_BASE}/sessions/${encodeURIComponent(sessionId)}/stop`, {
      method: "POST",
      credentials: "include",
      headers: livePostHeaders,
      body: "{}",
      keepalive: true,
    }).then(readJson<LiveSessionReport>);
  }, []);

  useEffect(() => {
    mountedRef.current = true;
    void loadStatus();
    const onVisibilityChange = () => {
      if (document.visibilityState !== "hidden") return;
      const id = sessionIdRef.current;
      stopLocal("hidden");
      if (!id) return;
      void requestCloudStop(id).then((next) => {
        if (!mountedRef.current) return;
        updateReport(next);
        if (isTerminal(next)) sessionIdRef.current = null;
        else setError("Страница скрыта; сервер пока не подтвердил завершение. Микрофон и SDK автоматически не возобновятся.");
      }).catch((cause) => {
        if (mountedRef.current) setError(`Страница скрыта; остановка сервера не подтверждена: ${cause instanceof Error ? cause.message : "ошибка запроса"}`);
      });
    };
    const pagehide = () => {
      const id = sessionIdRef.current;
      sessionIdRef.current = null;
      stopLocal("pagehide");
      if (id) void requestCloudStop(id).catch(() => undefined);
    };
    document.addEventListener("visibilitychange", onVisibilityChange);
    window.addEventListener("pagehide", pagehide);
    return () => {
      mountedRef.current = false;
      document.removeEventListener("visibilitychange", onVisibilityChange);
      window.removeEventListener("pagehide", pagehide);
      const id = sessionIdRef.current;
      stopLocal("unmount");
      if (id) {
        void fetch(`${AGATA_LIVE_BASE}/sessions/${encodeURIComponent(id)}/stop`, {
          method: "POST",
          credentials: "include",
          headers: livePostHeaders,
          body: "{}",
          keepalive: true,
        }).catch(() => undefined);
      }
    };
  }, [loadStatus, requestCloudStop, stopLocal]);

  const sendNewMarks = useCallback(() => {
    const now = performance.now();
    turnAnchorsRef.current = turnAnchorsRef.current.filter((anchor) => now - anchor.receivedAtMs <= 31_000);
    localSignalsRef.current = localSignalsRef.current.filter((event) => now - event.atMs <= 31_000);
    for (const mark of uniqueSpeechMeasurements(turnAnchorsRef.current, localSignalsRef.current)) {
      const key = `${sessionIdRef.current}:${mark.turn}:${mark.responseId}:${mark.epoch}`;
      if (!sessionIdRef.current || sentSpeechIdsRef.current.has(key)) continue;
      sentSpeechIdsRef.current.add(key);
      void fetch(`${AGATA_LIVE_BASE}/sessions/${encodeURIComponent(sessionIdRef.current)}/marks`, {
        method: "POST", credentials: "include", headers: livePostHeaders, body: JSON.stringify({ marks: [mark] }),
      }).then(response => readJson<unknown>(response)).catch(() => { sentSpeechIdsRef.current.delete(key); });
    }
    const pairs = pairUniqueMeasurements(turnAnchorsRef.current, localSignalsRef.current);
    pairs.forEach(({ marks, localEpoch }: UniqueMeasurementPair) => {
      const key = `${marks[0].turn}:${marks[0].responseId}:${marks[0].epoch}`;
      if (sentTurnIdsRef.current.has(key)) return;
      sentTurnIdsRef.current.add(key);
      const consumedSignals = new Set<string>();
      consumedSignals.add(`speech_end:${localEpoch}:${marks[0].milliseconds}:${marks[0].uncertaintyMs}`);
      consumedSignals.add(`output_start:${localEpoch}:${marks[1].milliseconds}:${marks[1].uncertaintyMs}`);
      const sessionId = sessionIdRef.current;
      if (!sessionId) return;
      void fetch(`${AGATA_LIVE_BASE}/sessions/${encodeURIComponent(sessionId)}/marks`, {
        method: "POST",
        credentials: "include",
        headers: livePostHeaders,
        body: JSON.stringify({ marks: marks as VoiceMeasurementMark[] }),
      }).then((response) => readJson<unknown>(response)).then(() => {
        // Remove measurements only after the server acknowledged them.
        localSignalsRef.current = localSignalsRef.current.filter(event =>
          !consumedSignals.has(`${event.kind}:${event.epoch}:${event.atMs}:${event.samplingUncertaintyMs}`));
        turnAnchorsRef.current = turnAnchorsRef.current.filter(anchor =>
          `${anchor.turn}:${anchor.responseId}:${anchor.epoch}` !== key);
      }).catch((cause) => {
        sentTurnIdsRef.current.delete(key);
        if (mountedRef.current) setError(cause instanceof Error ? `Измерение не принято сервером: ${cause.message}` : "Измерение не принято сервером.");
      });
    });
  }, [updateReport]);

  const receiveSignal = useCallback((event: SignalEvent) => {
    if (event.kind === "invalidated") {
      localSignalsRef.current = localSignalsRef.current.filter((item) => item.epoch === event.epoch);
      turnAnchorsRef.current = turnAnchorsRef.current.filter((item) => item.localEpoch === event.epoch);
    }
    localEpochRef.current = event.epoch;
    localSignalsRef.current = boundedSignals([...localSignalsRef.current, event]);
    sendNewMarks();
  }, [sendNewMarks]);

  const approveSeries = async () => {
    const capUsd = Number(capInput);
    if (!consent || approvingRef.current) return;
    if (!Number.isFinite(capUsd) || capUsd < 0.01 || capUsd > MAX_LAB_CAP_USD ||
      Math.abs(capUsd * 100 - Math.round(capUsd * 100)) > 0.000001) {
      setError("Укажите положительный лимит в долларах, не более двух знаков после запятой."); return;
    }
    approvingRef.current = true;
    setApproving(true);
    setError("");
    setNotice("");
    const requestId = seriesRequestIdRef.current ?? crypto.randomUUID();
    seriesRequestIdRef.current = requestId;
    try {
      const result = await readJson<{ seriesId: string; status: LiveStatus }>(
        await fetch(`${AGATA_LIVE_BASE}/series`, {
          method: "POST",
          credentials: "include",
          headers: livePostHeaders,
          body: JSON.stringify({ clientRequestId: requestId, capUsd, consent: true }),
        })
      );
      seriesRequestIdRef.current = null;
      setSeriesId(result.status.series?.id ?? result.seriesId);
      setStatus(result.status);
      setCapInput(String(result.status.series?.capUsd ?? capUsd));
      setConsent(false);
      setNotice("Дневной лимит стенда подтверждён. Разговор начнётся только по кнопке «Начать».");
    } catch (cause) {
      // This operation NEVER calls a paid provider. Reusing its request ID is
      // safe even when the response was lost; keep the paid admission guard.
      if (cause && typeof cause === "object" && "status" in cause && Number(cause.status) < 500)
        seriesRequestIdRef.current = null;
      setError(`${cause instanceof Error ? cause.message : "Ответ сервера не получен."} Подтверждение лимита можно повторить: оно бесплатное и не запускает разговор.`);
    } finally {
      approvingRef.current = false;
      setApproving(false);
    }
  };

  const pollSession = useCallback((sessionId: string) => {
    let cancelled = false;
    const poll = async () => {
      if (cancelled || !mountedRef.current || sessionIdRef.current !== sessionId) return;
      try {
        const next = await readJson<LiveSessionReport>(await fetch(
          `${AGATA_LIVE_BASE}/sessions/${encodeURIComponent(sessionId)}`,
          { credentials: "include", headers: { Accept: "application/json" } }
        ));
        if (!cancelled && mountedRef.current && sessionIdRef.current === sessionId) {
          updateReport(next);
          if (isTerminal(next)) {
            sessionIdRef.current = null;
            requestIdRef.current = null;
            stopLocal("session_ended");
            return;
          }
        }
      } catch (cause) {
        if (mountedRef.current && !cancelled) setError(cause instanceof Error ? cause.message : "Не удалось обновить отчёт сессии.");
      }
      if (!cancelled && mountedRef.current) pollTimerRef.current = window.setTimeout(() => void poll(), 750);
    };
    void poll();
    return () => {
      cancelled = true;
      if (pollTimerRef.current !== null) window.clearTimeout(pollTimerRef.current);
      pollTimerRef.current = null;
    };
  }, [stopLocal, updateReport]);

  const startCall = async () => {
    if (!status?.ready || !seriesId || starting || startLockRef.current || !isTerminal(report) ||
        admissionUncertainRef.current || report?.requestOutcomeUnknown) return;
    startLockRef.current = true;
    sdkLiveRef.current = false;
    setVoiceState("connecting");
    setStarting(true);
    setError("");
    setNotice("");
    let createdSessionId: string | null = null;
    let admissionAttempted = false;
    let probe = probeRef.current;
    if (!probe || probeStateRef.current.state !== "running") {
      localSignalsRef.current = [];
      turnAnchorsRef.current = [];
      sentTurnIdsRef.current = new Set();
      localEpochRef.current = null;
      lastAnchorReceivedAtRef.current = null;
      latestAnchorKeyRef.current = null;
      seenTurnKeysRef.current = [];
      probe = new BrowserSignalProbe((next) => {
        probeStateRef.current = next;
        if (mountedRef.current) setProbeState(next);
      }, receiveSignal);
      probeRef.current = probe;
      try {
        await probe.start(LAB_MAX_SECONDS * 1000);
      } catch (cause) {
        setVoiceState("idle");
        setError(cause instanceof Error ? cause.message : "Не удалось начать локальное измерение.");
        startLockRef.current = false;
        setStarting(false);
        return;
      }
    }
    if (probeStateRef.current.state !== "running") {
      setVoiceState("idle");
      setError(probeStateRef.current.error || "Локальная проверка сигнала должна работать перед платным запуском.");
      startLockRef.current = false;
      setStarting(false);
      return;
    }

    const requestId = requestIdRef.current ?? crypto.randomUUID();
    requestIdRef.current = requestId;
    sessionStartedAtRef.current = performance.now();
    try {
      admissionAttempted = true;
      const created = await readJson<{
        id: string;
        call: Record<string, unknown>;
        agentId: string;
        maxSeconds: number;
        report: LiveSessionReport;
      }>(await fetch(`${AGATA_LIVE_BASE}/sessions`, {
        method: "POST",
        credentials: "include",
        headers: livePostHeaders,
        body: JSON.stringify({ seriesId, variant, clientRequestId: requestId }),
      }));

      createdSessionId = created.id;
      sessionIdRef.current = created.id;
      requestIdRef.current = null;
      admissionUncertainRef.current = false;
      sentTurnIdsRef.current = new Set();
      turnAnchorsRef.current = [];
      joinedSentRef.current = false;
      updateReport(created.report);

      // Server event stream is opened before SDK starts; same-origin cookies only.
      const stream = new EventSource(`${AGATA_LIVE_BASE}/sessions/${encodeURIComponent(created.id)}/events`, { withCredentials: true });
      eventSourceRef.current = stream;
      stream.addEventListener("turn", (rawEvent) => {
        try {
          const data = JSON.parse((rawEvent as MessageEvent<string>).data) as {
            turn?: unknown; responseId?: unknown; epoch?: unknown;
          };
          if (typeof data.turn !== "string" || data.turn.length > 80 ||
              !Number.isSafeInteger(data.responseId) || !Number.isSafeInteger(data.epoch)) return;
          const turnKey = `${data.turn}:${data.responseId}:${data.epoch}`;
          if (seenTurnKeysRef.current.includes(turnKey)) return;
          seenTurnKeysRef.current = [...seenTurnKeysRef.current, turnKey].slice(-64);
          const receivedAtMs = performance.now();
          const previousAnchorReceivedAtMs = lastAnchorReceivedAtRef.current;
          if (latestAnchorKeyRef.current) {
            turnAnchorsRef.current = turnAnchorsRef.current.map((item) =>
              `${item.turn}:${item.responseId}:${item.epoch}` === latestAnchorKeyRef.current
                ? { ...item, nextAnchorReceivedAtMs: receivedAtMs }
                : item
            );
          }
          const anchor: LiveTurnAnchor = {
            turn: data.turn,
            responseId: data.responseId as number,
            epoch: data.epoch as number,
            receivedAtMs,
            localEpoch: localEpochRef.current,
            sessionStartedAtMs: sessionStartedAtRef.current,
            previousAnchorReceivedAtMs,
          };
          lastAnchorReceivedAtRef.current = receivedAtMs;
          latestAnchorKeyRef.current = `${anchor.turn}:${anchor.responseId}:${anchor.epoch}`;
          turnAnchorsRef.current = boundedTurns([...turnAnchorsRef.current, anchor]).slice(-MAX_BUFFERED_TURNS);
          sendNewMarks();
        } catch { /* Malformed or private event data is discarded. */ }
      });
      stream.onerror = () => {
        if (mountedRef.current) setNotice("События временно недоступны; серверный отчёт продолжает обновляться.");
      };

      pollSession(created.id);
      const client = new RetellClient({ key: "", fetch: savedRetellAdmission(created.call) });
      const attachSdkAnalyzer = () => {
        if (probeStateRef.current.sdkOutputAttached || probeStateRef.current.state !== "running") return;
        const analyzer = sessionRef.current?.analyzerComponent?.analyser;
        if (!analyzer || typeof analyzer.getFloatTimeDomainData !== "function") return;
        try { probeRef.current?.attachSdkOutput(analyzer); } catch { /* Only a live analyser may establish a new signal epoch. */ }
      };
      const session: any = client.createWebCall({
        agent_id: created.agentId,
        transcript: false,
        audio: { emitRawAudioSamples: true },
        hooks: {
          onStatus: (sdkStatus: string) => {
            if (!mountedRef.current) return;
            if (sdkStatus === "live") {
              sdkLiveRef.current = true;
              setVoiceState("listening");
              if (!joinedSentRef.current) {
                joinedSentRef.current = true;
                void fetch(`${AGATA_LIVE_BASE}/sessions/${encodeURIComponent(created.id)}/joined`, {
                  method: "POST",
                  credentials: "include",
                  headers: livePostHeaders,
                  body: "{}",
                }).then((response) => readJson<{ joined: boolean }>(response)).catch(() => undefined);
              }
            }
            if (sdkStatus === "ended") {
              sdkLiveRef.current = false;
              setVoiceState("idle");
              if (!stoppingRef.current) void stopCall();
            }
          },
          onError: (cause: unknown) => {
            if (!mountedRef.current || stoppingRef.current || !sessionIdRef.current) return;
            sdkLiveRef.current = false;
            setVoiceState("idle");
            setError(retellError(cause));
            if (!stoppingRef.current) void stopCall();
          },
          onAgentStartTalking: () => { attachSdkAnalyzer(); if (mountedRef.current && sdkLiveRef.current) setVoiceState("speaking"); },
          onAgentStopTalking: () => { if (mountedRef.current && sdkLiveRef.current) setVoiceState("listening"); },
          onAudio: () => attachSdkAnalyzer(),
        },
      });
      sessionRef.current = session;
      await session.ready;
      attachSdkAnalyzer();
      try {
        if (typeof session.startAudioPlayback !== "function") throw new Error("PLAYBACK_CONTROL_UNAVAILABLE");
        await session.startAudioPlayback();
        setNotice(`Сессия ${created.id} создана. Реплики, если доступны, остаются только в памяти этой страницы.`);
      } catch {
        setNotice(`Сессия ${created.id} подключена. Нажмите «Включить звук», чтобы разрешить воспроизведение.`);
      }
    } catch (cause) {
      const isKnownAdmission = createdSessionId !== null;
      const failure = cause as { status?: number; code?: string };
      const definitelyRejected = admissionAttempted && !isKnownAdmission &&
        (failure.code === "AGATA_LAB_ADMISSION_REJECTED" ||
          (failure.status !== undefined && failure.status >= 400 && failure.status < 500 &&
            failure.code !== "AGATA_LAB_ADMISSION_ALREADY_ATTEMPTED"));
      if (definitelyRejected) {
        admissionUncertainRef.current = false; requestIdRef.current = null;
        stopLocal("error");
        setError(cause instanceof Error ? cause.message : "Запуск отклонён сервером до нового разговора.");
      } else if (admissionAttempted && !isKnownAdmission) {
        admissionUncertainRef.current = true;
        setVoiceState("idle");
        stopLocal("error");
        setError(`${cause instanceof Error ? cause.message : "Запрос сессии не подтверждён."} Неизвестный результат платного допуска; повтор заблокирован.`);
      } else {
        setVoiceState("idle");
        setError(cause instanceof Error ? cause.message : retellError(cause));
        if (createdSessionId) {
          try {
            const stoppedReport = await requestCloudStop(createdSessionId);
            updateReport(stoppedReport);
            if (isTerminal(stoppedReport)) sessionIdRef.current = null;
          } catch {
            setError((current) => `${current} Серверную остановку подтвердить не удалось.`);
          }
          stopLocal("error");
        }
      }
    } finally {
      startLockRef.current = false;
      if (mountedRef.current) setStarting(false);
    }
  };

  const stopCall = useCallback(async () => {
    const id = sessionIdRef.current;
    if (!id || stoppingRef.current) return;
    stoppingRef.current = true;
    setStopping(true);
    setError("");
    eventSourceRef.current?.close();
    eventSourceRef.current = null;
    sdkLiveRef.current = false;
    setVoiceState("idle");
    const sdkSession = sessionRef.current;
    sessionRef.current = null;
    try { await sdkSession?.end?.(); } catch { /* Continue with authoritative cloud stop. */ }
    probeRef.current?.stop("owner_stop");
    try {
      const stoppedReport = await requestCloudStop(id);
      updateReport(stoppedReport);
      if (isTerminal(stoppedReport)) {
        sessionIdRef.current = null;
        requestIdRef.current = null;
        setNotice("Сервер подтвердил остановку.");
      } else {
        setError("Сервер ещё не подтвердил завершение. Остановка остаётся доступной для повтора.");
      }
    } catch (cause) {
      setError(`Остановка не подтверждена: ${cause instanceof Error ? cause.message : "ошибка запроса"}`);
    } finally {
      stoppingRef.current = false;
      if (mountedRef.current) setStopping(false);
    }
  }, [requestCloudStop, updateReport]);

  const playAudio = () => {
    try {
      const play = sessionRef.current?.startAudioPlayback;
      if (typeof play !== "function") {
        setError("SDK не предоставляет включение воспроизведения в текущем состоянии.");
        return;
      }
      const result = play.call(sessionRef.current);
      if (result?.then) void result.then(() => setNotice("Воспроизведение включено.")).catch((cause: unknown) => setError(retellError(cause)));
      else setNotice("Команда включения воспроизведения отправлена.");
    } catch (cause) {
      setError(retellError(cause));
    }
  };

  const active = !isTerminal(report);
  const allTurns = report?.turns ?? [];
  const selectedStatistics = Array.isArray(report?.statistics)
    ? (report.statistics as Array<{
      variant: LiveVariant;
      attempted: number;
      measured: number;
      warmups: number;
      failed: number;
      unmeasured: number;
      mixedMethods?: boolean;
      medianMs: number | null;
      worstMs: number | null;
      p95: null;
      enoughForPlannedSample: boolean;
    }>).find((item) => item.variant === report?.variant)
    : undefined;
  const budget = status?.commonBudget;
  const committed = status?.series?.committedUsd ?? budget?.committedUsd;
  const available = status?.series?.availableUsd ?? budget?.availableUsd;

  if (loading) return <main className="agata-lab"><div className="al-shell"><header className="al-masthead"><div className="al-brand"><span className="al-brand-mark">TH</span> TALKHINT <span className="al-brand-sep">/</span> LIVE VOICE LAB</div><span className="al-dev-tag"><i /> DEV · LIVE A/B</span></header><div className="al-loading" aria-label="Загрузка live-статуса"><div className="al-skeleton" /><div className="al-skeleton large" /></div></div></main>;

  return (
    <main className="agata-lab">
      <div className="al-shell">
        <header className="al-masthead">
          <div className="al-brand"><span className="al-brand-mark">TH</span> TALKHINT <span className="al-brand-sep">/</span> LIVE VOICE LAB</div>
          <div className="al-top-actions">
            <span className="al-dev-tag"><i /> DEV · OWNER ONLY</span>
            <button className="al-button small" type="button" onClick={() => void loadStatus()}><RefreshCw size={14} /> Обновить</button>
          </div>
        </header>

        {error && <div className="al-error" role="alert"><CircleAlert size={17} /><span>{error}</span></div>}
        {notice && <p className="al-notice" role="status">{notice}</p>}

        {!status?.ready && (
          <section className="al-alert" aria-live="polite" style={{ marginTop: 20 }}>
            <AlertTriangle className="al-alert-icon" size={19} />
            <div>
              <strong>Live-запуск пока не готов.</strong>
              <p>{status?.error === "AGATA_LAB_PRODUCTION_BASELINE_CHANGED"
                ? "Рабочие настройки production-Агаты отличаются от сохранённого эталона. Запуск остановлен, чтобы не сравнивать разные конфигурации; требуется проверка различий."
                : status?.error || "Сервер не сообщил причину готовности."} Настройка выполняется отдельно; эта страница не меняет конфигурацию.</p>
              <button className="al-button" type="button" onClick={() => void loadStatus()}><RefreshCw size={14} /> Обновить готовность</button>
            </div>
          </section>
        )}

        <section className="al-hero">
          <div>
            <p className="al-eyebrow">TalkHint · живая проверка голоса</p>
            <h1>Сравните на слух.<br />Без лишней подготовки.</h1>
            <p className="al-hero-copy">A — исходная Агата. B — быстрая передача ответа, меньше инструментов для приветствия и другая чувствительность перебивания. Модель и голос те же. Инструменты работают на тестовых данных: реальных поручений и изменений памяти не будет. Результат сравниваем на слух.</p>
          </div>
          <aside className="al-hero-aside">
            <span className="al-aside-label">Что проверяем</span>
            <strong className="al-aside-value">{status?.scene?.length ? status.scene.join(" · ") : "Не сообщена"}</strong>
            <span className="al-aside-note">{status?.model || "Модель не сообщена"} · {status?.voice || "голос не сообщён"}</span>
          </aside>
        </section>

        <div className="al-main-grid">
          <section className="al-card" aria-label="Запуск live A/B">
            <div className="al-card-head">
              <div><span className="al-section-number">LIVE · ВЫЗОВЫ</span><h2>Выберите следующий вариант</h2><p>Переключение применяется только к следующему вызову. Во время активной сессии выбор заблокирован.</p></div>
              <Mic size={19} color="#68836e" />
            </div>
            <div className="al-card-content">
              <div className="al-variants" role="radiogroup" aria-label="Вариант следующего вызова">
                {(["A", "B"] as const).map((choice) => (
                  <button key={choice} type="button" role="radio" aria-checked={variant === choice} aria-pressed={variant === choice}
                    className="al-variant" disabled={active || starting} onClick={() => setVariant(choice)}>
                    <span className="al-variant-label">{choice}<small>{choice === "A" ? "ЭТАЛОН" : "КОРОТКИЙ ПРОМПТ"}</small></span>
                    <span className="al-variant-name">{choice === "A" ? "Текущий baseline · Retell sensitivity 0.85" : "Low reasoning · delivery, prompt и Retell test"}</span>
                  </button>
                ))}
              </div>

              {seriesId && <div className="al-snapshot" style={{ marginTop: 14 }}>
                <div className="al-snapshot-cell"><label>Подтверждённый лимит стенда на сегодня</label><strong>{seriesId ? money(status?.series?.capUsd) : "Не подтверждён"}</strong></div>
                <div className="al-snapshot-cell"><label>Одна непрерывная проба</label><strong>До 60 минут в пределах остатка; повторных запусков сколько нужно</strong></div>
                <div className="al-snapshot-cell"><label>Учтено и зарезервировано</label><strong>{money(committed)}</strong></div>
                <div className="al-snapshot-cell"><label>Остаток на сегодня</label><strong>{money(available)}</strong></div>
                <div className="al-snapshot-cell"><label>Резерв / модель</label><strong>{report ? `Ожидает подтверждения: ${money(report.modelUnknownUsd)} (не счёт)` : "Вызов ещё не запущен"}</strong></div>
              </div>}

              <label className="al-local-note" style={{fontSize:14,flexWrap:"wrap",color:"#42594a"}}>
                Лимит Dev-стенда на сегодня, $
                <input aria-label="Дневной лимит стенда в долларах" type="number" inputMode="decimal" min="0.01" max={MAX_LAB_CAP_USD} step="0.01"
                  style={{fontSize:16,width:140,padding:8,border:"1px solid #9eafa4",borderRadius:8,background:"white"}}
                  value={capInput} disabled={active || approving || starting}
                  onChange={event => {setCapInput(event.target.value);setConsent(false);seriesRequestIdRef.current=null;}} />
              </label>
              <label className="al-local-note" style={{ alignItems: "flex-start", color: "#596c60", fontSize: 13 }}>
                <input type="checkbox" checked={consent} onChange={(event) => setConsent(event.target.checked)} disabled={active || approving || starting} />
                <span>Разрешаю расходы Retell + модели до {money(Number(capInput))} за сегодня на стенде A+B.
                  Это потолок, а не списание сразу. Уже учтённые расходы не обнуляются. Production-лимит не меняется.</span>
              </label>

              <div className="al-probe-status" role="status" aria-live="polite" style={{ marginTop: 14 }}>
                <span className="al-probe-status-dot" />
                <strong>Звонок:</strong>
                <span>{voiceState === "speaking" ? "собеседник говорит" : voiceState === "listening" ? "слушает" : voiceState === "connecting" ? "подключение" : "не активен"}</span>
                <span aria-hidden="true">·</span>
                <strong>Локальный анализ без записи:</strong>
                <span>{probeState.state === "running" ? "работает" : probeState.state === "requesting" ? "запрашивает микрофон" : probeState.state === "error" ? probeState.error : "запустится перед платным вызовом"}</span>
                {probeState.inputDbfs !== null && <span>{probeState.inputDbfs.toFixed(1)} dBFS</span>}
              </div>
              <div className="al-probe-controls">
                <button className="al-button" type="button" onClick={() => void approveSeries()} disabled={!status?.ready || !consent || approving || active || starting}>
                  <Check size={15} />{approving ? "Фиксируем лимит…" : `Подтвердить лимит ${money(Number(capInput))}`}
                </button>
                {seriesId && (
                  <button className="al-button primary" type="button" onClick={() => void startCall()} disabled={!status?.ready || active || starting || Number(capInput) !== status?.series?.capUsd || admissionUncertainRef.current || report?.requestOutcomeUnknown || available !== undefined && available <= 0}>
                    <Mic size={15} />{starting ? "Подключаем…" : `Начать вариант ${variant}`}
                  </button>
                )}
                {active && <button className="al-button" type="button" onClick={() => void stopCall()} disabled={stopping}><Square size={14} />{stopping ? "Останавливаем…" : "Остановить"}</button>}
                {active && <button className="al-button" type="button" onClick={playAudio}><Volume2 size={15} />Включить звук</button>}
              </div>
              {admissionUncertainRef.current && <p className="al-probe-error">Результат платного допуска неизвестен. Повторный вызов заблокирован; сначала обновите страницу и проверьте серверное состояние.</p>}
              {report?.requestOutcomeUnknown && <p className="al-probe-error">Сервер сообщил о неопределённом результате платного запроса. Новый допуск заблокирован.</p>}
              <p className="al-footer-copy">Локальный измеритель не записывает и не отправляет аудио. Разговорный аудиопоток передаётся Retell, текст — чат-модели. T0/T5 — приблизительные сигнальные оценки, не физическая задержка первого слышимого слова.</p>
            </div>
          </section>

          <section className="al-card" aria-label="Отчёт live-сессии">
            <div className="al-card-head">
              <div><span className="al-section-number">ОТЧЁТ СЕРВЕРА</span><h2>{report ? `Вариант ${report.variant} · ${report.state}` : "Пока нет вызова"}</h2><p>Текст ответа показывается только в памяти этой страницы и не входит в локальные измерения.</p></div>
              {report && <button className="al-button small" type="button" onClick={() => exportReport(report)} aria-label="Скачать отчёт"><Download size={14} /> JSON</button>}
            </div>
            <div className="al-card-content">
              {report ? <>
                {isTerminal(report) && report.endReason && <p role="status">{liveEndReason(report.endReason)}</p>}
                <div className="al-snapshot">
                  <div className="al-snapshot-cell"><label>Сессия</label><strong>{report.id}</strong></div>
                  <div className="al-snapshot-cell"><label>Учтено: расходы + резервы</label><strong>{money(report.committedUsd)}</strong></div>
                  <div className="al-snapshot-cell"><label>Предел этой пробы</label><strong>{Math.floor(report.maxSeconds / 60)} мин {report.maxSeconds % 60} с</strong></div>
                  {report.budgetReservation && <div className="al-snapshot-cell"><label>На ответы при старте, включая резервы</label><strong>{money(report.budgetReservation.modelRoomAtStartUsd)}</strong></div>}
                  <div className="al-snapshot-cell"><label>Неизвестная стоимость модели</label><strong>{money(report.modelUnknownUsd)}</strong></div>
                  <div className="al-snapshot-cell"><label>Худший T0 → T5</label><strong>{typeof selectedStatistics?.worstMs === "number" ? `${selectedStatistics.worstMs.toFixed(0)} мс · приблизительно` : "нет измерения"}</strong></div>
                  <div className="al-snapshot-cell"><label>Медиана T0 → T5</label><strong>{typeof selectedStatistics?.medianMs === "number" ? `${selectedStatistics.medianMs.toFixed(0)} мс · приблизительно` : "нет измерения"}</strong></div>
                  <div className="al-snapshot-cell"><label>Выборка варианта</label><strong>{selectedStatistics ? `${selectedStatistics.measured}/${selectedStatistics.attempted} измерено · ${selectedStatistics.warmups} warmup` : "статистика не сообщена"}</strong></div>
                  <div className="al-snapshot-cell"><label>Без измерения / сбои</label><strong>{selectedStatistics ? `${selectedStatistics.unmeasured} без пары · ${selectedStatistics.failed} сбоев` : "не сообщено"}</strong></div>
                </div>
                {report.lastReply && <div className="al-session-empty" style={{ marginTop: 12 }}><strong>Последний ответ · только временно</strong><p>{report.lastReply}</p></div>}
                {report.turns.length === 0 && <div className="al-session-empty">Сервер ещё не сообщил реплики.</div>}
                {report.turns.map((turn) => (
                  <div className="al-baseline" key={`${turn.turn}-${turn.responseId}`} style={{ marginTop: 9 }}>
                    <span><strong>{turn.outcome}{turn.warmup ? " · warmup" : ""}</strong> · реплика {turn.turn} · T0/T5: {turn.marks.some((mark) => mark.point === "T0") ? "T0 " : "— "} / {turn.marks.some((mark) => mark.point === "T5") ? "T5" : "—"}</span>
                    {turn.cancellationReason && <small>Причина отмены: {turn.cancellationReason}</small>}
                    {turn.tools.map((round, index) => <small key={index}>
                      {round.route ?? "прежний отчёт"} · {round.names.length} инструментов ({round.bytes} байт) · промпт {round.instructionCharacters} символов
                    </small>)}
                  </div>
                ))}
              </> : <div className="al-session-empty">Подтвердите лимит серии, затем выберите A или B и начните вызов.</div>}
            </div>
          </section>
        </div>
        <ReportHistory refreshKey={`${report?.id ?? ""}:${report?.state ?? ""}`} onDownload={exportReport} />
      </div>
    </main>
  );
}
