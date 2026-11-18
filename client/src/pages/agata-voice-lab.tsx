import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Activity, AlertTriangle, Check, CircleAlert, Download, FileCheck2, Headphones, Mic, RefreshCw, ShieldCheck, SlidersHorizontal, Square, Volume2 } from "lucide-react";
import { BrowserSignalProbe, MEASUREMENT_METHOD, type ProbeState } from "@/lib/agata-voice-measurement";
import "./agata-voice-lab.css";

type Variant = { id: "A" | "B" | string; label?: string; switches?: Record<string, unknown> };
type CompileManifest = {
  commit?: string;
  closureHash?: string;
  codeHash?: string;
  bytes?: number;
  files?: { path: string; hash: string }[];
  packages?: { path: string; version: string }[];
  executionInstalled?: boolean;
  productionEquivalent?: boolean;
  note?: string;
};
type LabStatus = {
  production?: { commit?: string; sourceHash?: string; agentId?: string; configHash?: string; verifiedAt?: string | null };
  baseline?: {
    ready?: boolean;
    issues?: string[];
    compilation?: { manifest: CompileManifest | null; compiling: boolean; error: string | null };
  };
  paidEnabled?: boolean;
  model?: string;
  voice?: string;
  variants?: Variant[];
  measurement?: { firstAudible?: string; recording?: boolean };
  sessions?: unknown[];
  blockers?: string[];
};

const SWITCHES = [
  { key: "firstPhraseDelivery", label: "Доставка первой фразы", note: "Только способ передать первую реплику" },
  { key: "sameModelReasoning", label: "Та же модель рассуждения", note: "Модель остаётся общей для A и B" },
  { key: "compactPromptTools", label: "Компактный prompt и tools", note: "Отдельный локальный переключатель" },
  { key: "retellTuning", label: "Настройка Retell", note: "Параметры голоса — без применения к production" },
] as const;

const SWITCH_ALIASES: Record<string, string[]> = {
  firstPhraseDelivery: ["firstPhraseDelivery", "first_phrase_delivery", "firstPhrase"],
  sameModelReasoning: ["simpleReasoning"],
  compactPromptTools: ["compactInstructions"],
  retellTuning: ["retellTuning", "retell_tuning", "retell"],
};

async function readJson(response: Response) {
  const payload = await response.json().catch(() => null);
  if (!response.ok) {
    const code = payload?.code ?? payload?.error ?? `HTTP_${response.status}`;
    throw new Error(String(code));
  }
  return payload;
}

function display(value: unknown) {
  return typeof value === "string" && value.trim() ? value : "не подтверждено";
}

function timeLabel(value?: string | null) {
  if (!value) return "не подтверждено";
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? value : date.toLocaleString("ru-RU", { dateStyle: "medium", timeStyle: "short" });
}

function formatJson(value: unknown) {
  return JSON.stringify(value ?? {}, null, 2);
}

function readSwitch(switches: Record<string, unknown> | undefined, key: string) {
  const aliases = SWITCH_ALIASES[key] ?? [key];
  const match = aliases.find((alias) => switches && Object.prototype.hasOwnProperty.call(switches, alias));
  return match ? Boolean(switches?.[match]) : false;
}

const INITIAL_PROBE_STATE: ProbeState = {
  state: "idle",
  inputDbfs: null,
  estimatedSpeechEnds: 0,
  sdkOutputAttached: false,
  localToneObserved: false,
};

const PROBE_STATE_LABELS: Record<ProbeState["state"], string> = {
  idle: "Не запущено",
  requesting: "Ожидает разрешение микрофона",
  running: "Проверка идёт",
  stopped: "Остановлено",
  error: "Ошибка",
};

const STOP_REASON_LABELS: Record<string, string> = {
  owner_stop: "остановлено вручную",
  timeout_12s: "автоматически остановлено через 12 секунд",
  hidden: "остановлено: вкладка скрыта",
  pagehide: "остановлено при закрытии или уходе со страницы",
  devicechange: "остановлено: изменилось устройство аудио",
  microphone_ended: "остановлено: микрофон отключён",
  browser_suspended: "остановлено: браузер приостановил аудиоконтекст",
  output_suspended: "остановлено: аудиовыход приостановлен",
  unmount: "остановлено при закрытии панели",
  error: "остановлено из-за ошибки",
};

function LocalSignalPreflight() {
  const [probeState, setProbeState] = useState<ProbeState>(INITIAL_PROBE_STATE);
  const [actionError, setActionError] = useState("");
  const probeRef = useRef<BrowserSignalProbe | null>(null);
  const mountedRef = useRef(false);
  const currentStateRef = useRef<ProbeState["state"]>("idle");
  const isRunning = probeState.state === "running";
  const isRequesting = probeState.state === "requesting";
  const level = probeState.inputDbfs;
  const meterPercent = level === null ? 0 : Math.max(0, Math.min(100, ((level + 60) / 60) * 100));

  useEffect(() => {
    mountedRef.current = true;
    if (window.location.hash === "#al-preflight-title")
      document.getElementById("al-preflight-title")?.scrollIntoView?.({ block: "start" });
    const stop = (reason: string) => probeRef.current?.stop(reason);
    const onVisibilityChange = () => {
      if (document.visibilityState === "hidden") stop("hidden");
    };
    const onPageHide = () => stop("pagehide");
    const onDeviceChange = () => stop("devicechange");

    document.addEventListener("visibilitychange", onVisibilityChange);
    window.addEventListener("pagehide", onPageHide);
    navigator.mediaDevices?.addEventListener?.("devicechange", onDeviceChange);
    return () => {
      mountedRef.current = false;
      document.removeEventListener("visibilitychange", onVisibilityChange);
      window.removeEventListener("pagehide", onPageHide);
      navigator.mediaDevices?.removeEventListener?.("devicechange", onDeviceChange);
      probeRef.current?.stop("unmount");
      probeRef.current = null;
    };
  }, []);

  const startProbe = () => {
    if (["requesting", "running"].includes(currentStateRef.current)) return;
    setActionError("");
    currentStateRef.current = "requesting";
    setProbeState(INITIAL_PROBE_STATE);
    let createdProbe: BrowserSignalProbe | null = null;
    const probe = new BrowserSignalProbe((nextState) => {
      if (!mountedRef.current || probeRef.current !== createdProbe) return;
      currentStateRef.current = nextState.state;
      setProbeState(nextState);
    });
    createdProbe = probe;
    probeRef.current = probe;
    void probe.start();
  };

  const stopProbe = () => {
    probeRef.current?.stop("owner_stop");
  };

  const playTone = () => {
    setActionError("");
    try {
      probeRef.current?.playLocalTone();
    } catch {
      setActionError("Не удалось воспроизвести локальный тестовый сигнал. Проверка микрофона не изменена.");
    }
  };

  return (
    <section className="al-card al-preflight" aria-labelledby="al-preflight-title">
      <div className="al-card-head">
        <div>
          <span className="al-section-number">05 / ЛОКАЛЬНЫЙ СИГНАЛ</span>
          <h2 id="al-preflight-title">Микрофонная проверка без записи</h2>
          <p>Только примерный уровень входного сигнала и оценка речевой активности в этом браузере. Никакого аудиосохранения, отправки, SDK или сетевого вызова.</p>
        </div>
        <Mic size={19} color="#68836e" />
      </div>
      <div className="al-card-content">
        <div className={`al-probe-status ${probeState.state}`} role="status" aria-live="polite">
          <span className="al-probe-status-dot" />
          <strong>{PROBE_STATE_LABELS[probeState.state]}</strong>
          {probeState.stopReason && <span>{STOP_REASON_LABELS[probeState.stopReason] ?? probeState.stopReason}</span>}
          {probeState.error && <span className="al-probe-error">{probeState.error}</span>}
        </div>

        <div className="al-probe-meter-block">
          <div className="al-probe-readout">
            <span>Уровень микрофона</span>
            <strong>{level === null ? "— dBFS" : `${level.toFixed(1)} dBFS`}</strong>
          </div>
          <div className="al-probe-meter" role="meter" aria-label="Оценочный уровень микрофонного сигнала" aria-valuemin={-60} aria-valuemax={0} aria-valuenow={Math.max(-60, Math.min(0, level ?? -60))}>
            <span style={{ transform: `scaleX(${meterPercent / 100})` }} />
          </div>
          <div className="al-probe-counters">
            <div><span>Оценённые окончания речи</span><strong>{probeState.estimatedSpeechEnds}</strong></div>
            <div><span>SDK-аудиовыход подключён</span><strong>{probeState.sdkOutputAttached ? "Да" : "Нет"}</strong></div>
          </div>
        </div>

        <div className="al-probe-controls">
          <button className="al-button primary" type="button" onClick={startProbe} disabled={isRequesting || isRunning}>
            <Mic size={15} />{isRequesting ? "Ожидаем доступ…" : isRunning ? "Проверка идёт" : "Начать · максимум 12 секунд"}
          </button>
          <button className="al-button" type="button" onClick={stopProbe} disabled={!isRequesting && !isRunning}>
            <Square size={13} />Остановить
          </button>
          <button className="al-button" type="button" onClick={playTone} disabled={!isRunning}>
            <Volume2 size={15} />Тихий тестовый тон · 0,2 с
          </button>
        </div>
        {actionError && <p className="al-probe-error" role="alert">{actionError}</p>}
        <div className="al-tone-note">
          {probeState.localToneObserved ? <Check size={15} /> : <Activity size={15} />}
          <p>
            {probeState.localToneObserved
              ? "Браузер зарегистрировал тестовый сигнал внутри локального аудиотракта. Это не подтверждает, что вы услышали его: проверьте слухом."
              : "Тон запускается только отдельным нажатием, не автоматически. Если тестируете воспроизведение, владелец должен услышать сигнал; отметка браузера сама по себе этого не доказывает."}
          </p>
        </div>
        <details className="al-method-details">
          <summary>Метод и ограничения оценки</summary>
          <p>{MEASUREMENT_METHOD.uncertaintyScope}</p>
          <p>Оценённое окончание речи — только сигнал, который держался выше порога {MEASUREMENT_METHOD.speechThresholdDbfs} dBFS не менее {MEASUREMENT_METHOD.speechHoldMs} мс, а затем ниже порога в течение {MEASUREMENT_METHOD.silenceMs} мс; кадры анализируются примерно каждые {MEASUREMENT_METHOD.frameMs} мс. Слова не распознаются и не транскрибируются.</p>
          <p>Это настройки локального измерителя, а не пауза распознавания или endpointing Retell. Рабочие настройки Агаты не меняются.</p>
          <p>Браузер применяет echo cancellation, noise suppression и auto gain control; dBFS здесь не калиброванное акустическое измерение. Это не момент первого физически услышанного слова, не доказательство задержки ответа и не A/B-результат. Физическая задержка неизвестна. Локальная проверка не меняет серверное measurement.firstAudible: оно остаётся not_verified; выбор владельца не является доказательством.</p>
        </details>
      </div>
    </section>
  );
}

export default function AgataVoiceLab() {
  const [status, setStatus] = useState<LabStatus | null>(null);
  const [protocol, setProtocol] = useState<unknown>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const [protocolError, setProtocolError] = useState("");
  const [selectedVariant, setSelectedVariant] = useState<"A" | "B">("A");
  const [switchDraft, setSwitchDraft] = useState<Record<string, boolean>>({});
  const [notice, setNotice] = useState("");
  const [downloading, setDownloading] = useState(false);
  const [preparingBaseline, setPreparingBaseline] = useState(false);
  const [preparedManifest, setPreparedManifest] = useState<CompileManifest | null>(null);

  const load = useCallback(async () => {
    setLoading(true);
    setError("");
    setProtocolError("");
    try {
      const [statusResult, protocolResult] = await Promise.allSettled([
        fetch("/api/admin/agata-voice-lab/status", { credentials: "include", headers: { Accept: "application/json" } }).then(readJson),
        fetch("/api/admin/agata-voice-lab/protocol", { credentials: "include", headers: { Accept: "application/json" } }).then(readJson),
      ]);
      if (statusResult.status === "rejected") throw statusResult.reason;
      const nextStatus = statusResult.value;
      setStatus(nextStatus);
      if (protocolResult.status === "fulfilled") {
        setProtocol(protocolResult.value);
      } else {
        setProtocol(null);
        setProtocolError(protocolResult.reason instanceof Error ? protocolResult.reason.message : "ошибка запроса");
      }
      const bVariant = (nextStatus?.variants ?? []).find((variant: Variant) => variant.id === "B");
      setSwitchDraft(Object.fromEntries(SWITCHES.map(({ key }) => [key, readSwitch(bVariant?.switches, key)])));
    } catch (cause) {
      const message = cause instanceof Error ? cause.message : "Не удалось загрузить данные лаборатории.";
      setError(message);
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => { void load(); }, [load]);

  const baselineReady = status?.baseline?.ready === true;
  const compilation = status?.baseline?.compilation;
  const compilationManifest = compilation?.manifest ?? preparedManifest;
  const compilationBusy = preparingBaseline || compilation?.compiling === true;
  const paidEnabled = status?.paidEnabled === true;
  const recordingEnabled = status?.measurement?.recording === true;
  const blockers = status?.blockers ?? [];
  const baselineIssues = status?.baseline?.issues ?? [];
  const variants = status?.variants ?? [];
  const variantA = variants.find((variant) => variant.id === "A");
  const variantB = variants.find((variant) => variant.id === "B");
  const sessions = status?.sessions ?? [];
  const canStart = false;

  const protocolSteps = useMemo(() => [
    "Зафиксировать production commit, source hash, agent ID и config hash; сверить snapshot перед любым измерением.",
    "Проверить baseline и сохранить список расхождений. Изменения B пока остаются локальным черновиком.",
    "До отдельного согласования бюджета не включать платные вызовы и не обращаться к production.",
    "Для будущей серии отдельно определить одинаковые условия A/B и измерять момент первой слышимой реплики на реальном аудиовыходе.",
    "Сохранять исходные времена, конфигурации и ошибки; не подменять отсутствие измерения расчётной задержкой.",
  ], []);

  const toggleDraft = (key: string) => {
    setSwitchDraft((current) => ({ ...current, [key]: !current[key] }));
    setNotice("Изменён только локальный черновик B. На сервер и в production он не отправлен.");
  };

  const prepareBaseline = async () => {
    if (compilationBusy) return;
    setPreparingBaseline(true);
    setNotice("");
    setStatus((current) => current ? {
      ...current,
      baseline: {
        ...current.baseline,
        compilation: { manifest: current.baseline?.compilation?.manifest ?? preparedManifest, compiling: true, error: null },
      },
    } : current);
    try {
      const response = await fetch("/api/admin/agata-voice-lab/prepare-baseline", {
        method: "POST",
        credentials: "include",
        headers: {
          Accept: "application/json",
          "Content-Type": "application/json",
          "X-Agata-Voice-Lab": "1",
        },
        body: "{}",
      });
      const result = await readJson(response);
      if (!result?.manifest) throw new Error("В ответе сервера нет manifest.");
      const manifest = result.manifest as CompileManifest;
      setPreparedManifest(manifest);
      setStatus((current) => current ? {
        ...current,
        baseline: {
          ...current.baseline,
          compilation: { manifest, compiling: false, error: null },
        },
      } : current);
      setNotice("Компиляция завершена. Это не установка исполнения и не подтверждение готовности baseline.");

      try {
        const refreshed = await readJson(await fetch("/api/admin/agata-voice-lab/status", {
          credentials: "include",
          headers: { Accept: "application/json" },
        }));
        setStatus((current) => {
          if (!current) return refreshed;
          const serverCompilation = refreshed?.baseline?.compilation;
          return {
            ...refreshed,
            baseline: {
              ...refreshed?.baseline,
              compilation: {
                manifest: serverCompilation?.manifest ?? manifest,
                compiling: serverCompilation?.compiling ?? false,
                error: serverCompilation?.error ?? null,
              },
            },
          };
        });
      } catch (refreshError) {
        setNotice(`Компиляция выполнена; обновить статус не удалось: ${refreshError instanceof Error ? refreshError.message : "ошибка запроса"}. Manifest получен из ответа операции.`);
      }
    } catch (cause) {
      const message = cause instanceof Error ? cause.message : "Не удалось подготовить baseline.";
      setStatus((current) => current ? {
        ...current,
        baseline: {
          ...current.baseline,
          compilation: {
            manifest: current.baseline?.compilation?.manifest ?? preparedManifest,
            compiling: false,
            error: message,
          },
        },
      } : current);
      setNotice("Подготовка baseline не выполнена.");
    } finally {
      setPreparingBaseline(false);
    }
  };

  const downloadReport = async () => {
    setDownloading(true);
    setNotice("");
    try {
      const response = await fetch("/api/admin/agata-voice-lab/report", {
        credentials: "include",
        headers: { Accept: "application/json" },
      });
      const report = await readJson(response);
      const blob = new Blob([formatJson(report)], { type: "application/json" });
      const url = URL.createObjectURL(blob);
      const anchor = document.createElement("a");
      anchor.href = url;
      anchor.download = "talkhint-agata-voice-lab-report.json";
      document.body.appendChild(anchor);
      anchor.click();
      anchor.remove();
      URL.revokeObjectURL(url);
      setNotice("Скачан фактический JSON-отчёт сервера.");
    } catch (cause) {
      setNotice(`Отчёт не скачан: ${cause instanceof Error ? cause.message : "ошибка запроса"}`);
    } finally {
      setDownloading(false);
    }
  };

  if (loading) {
    return <main className="agata-lab"><div className="al-shell"><div className="al-masthead"><div className="al-brand"><span className="al-brand-mark">TH</span> TALKHINT <span className="al-brand-sep">/</span> ГОЛОСОВАЯ ЛАБОРАТОРИЯ</div><span className="al-dev-tag"><i /> DEV · ПОДГОТОВКА</span></div><div className="al-loading" aria-label="Загружаем статус"><div className="al-skeleton" /><div className="al-skeleton large" /><div className="al-skeleton" /></div></div></main>;
  }

  if (error || !status) {
    return <main className="agata-lab"><div className="al-shell"><div className="al-masthead"><div className="al-brand"><span className="al-brand-mark">TH</span> TALKHINT <span className="al-brand-sep">/</span> ГОЛОСОВАЯ ЛАБОРАТОРИЯ</div><span className="al-dev-tag"><i /> DEV · ПОДГОТОВКА</span></div><div className="al-error" role="alert"><CircleAlert size={17} /><span>Не удалось получить данные voice bench: {error || "ответ сервера пустой"}.</span></div><button className="al-button" onClick={() => void load()}><RefreshCw size={14} /> Повторить</button></div></main>;
  }

  return (
    <main className="agata-lab">
      <div className="al-shell">
        <header className="al-masthead">
          <div className="al-brand"><span className="al-brand-mark">TH</span> TALKHINT <span className="al-brand-sep">/</span> ГОЛОСОВАЯ ЛАБОРАТОРИЯ</div>
          <div className="al-top-actions">
            <span className="al-dev-tag"><i /> DEV · ПОДГОТОВКА</span>
            <button className="al-button small" onClick={() => void load()} aria-label="Обновить статус"><RefreshCw size={14} /> Обновить</button>
          </div>
        </header>

        <section className="al-hero">
          <div>
            <p className="al-eyebrow">Подготовка к независимой проверке</p>
            <h1>Сначала доказательства.<br />Потом сравнение.</h1>
            <p className="al-hero-copy">Бесплатный этап подготовки для будущего A/B voice bench. Здесь проверяется снимок конфигурации и собирается протокол — реальных звонков и измерений задержки пока нет.</p>
          </div>
          <aside className="al-hero-aside">
            <span className="al-aside-label">Текущий этап</span>
            <strong className="al-aside-value">Офлайн-подготовка</strong>
            <span className="al-aside-note">Платный запуск закрыт. Настройки B — только локальный черновик.</span>
          </aside>
        </section>

        <section className="al-alert" aria-label="Запуск недоступен">
          <AlertTriangle className="al-alert-icon" size={19} />
          <div>
            <strong>Запуск сейчас недоступен — и не имитируется.</strong>
            <p>Нужны исполняемый эталон A, отдельно утверждённый бюджет и подключение выбранного приблизительного аудиозамера к живой сессии. Проверка микрофона ниже не заменяет эти шаги. До этого live-сессии не создаются; экран не запускает SDK и не обращается к production.</p>
          </div>
        </section>

        <div className="al-main-grid">
          <section className="al-card">
            <div className="al-card-head">
              <div><span className="al-section-number">01 / СНИМОК</span><h2>Что именно будет проверяться</h2><p>Значения ниже получены из текущего статуса сервера. Пустые или отсутствующие данные не заменяются предположениями.</p></div>
              <FileCheck2 size={19} color="#68836e" />
            </div>
            <div className="al-card-content">
              <div className="al-snapshot">
                <div className="al-snapshot-cell"><label>Production commit</label><strong>{display(status.production?.commit)}</strong></div>
                <div className="al-snapshot-cell"><label>Source hash</label><strong>{display(status.production?.sourceHash)}</strong></div>
                <div className="al-snapshot-cell"><label>Agent ID</label><strong>{display(status.production?.agentId)}</strong></div>
                <div className="al-snapshot-cell"><label>Config hash</label><strong>{display(status.production?.configHash)}</strong></div>
                <div className="al-snapshot-cell"><label>Snapshot проверен</label><strong>{timeLabel(status.production?.verifiedAt)}</strong></div>
                <div className="al-snapshot-cell"><label>Модель / голос</label><strong>{display(status.model)} / {display(status.voice)}</strong></div>
              </div>
              <div className={`al-baseline ${baselineReady ? "" : "pending"}`}>
                {baselineReady ? <ShieldCheck size={16} /> : <CircleAlert size={16} />}
                <span><strong>Baseline {baselineReady ? "подтверждён" : "ещё не подтверждён"}</strong>{baselineReady ? " — по ответу сервера." : " — сначала устраните расхождения ниже."}</span>
              </div>
              {baselineIssues.length > 0 && <ul className="al-issues">{baselineIssues.map((issue, index) => <li key={`${index}-${issue}`}>{issue}</li>)}</ul>}
              <div className="al-compile-prep">
                <div className="al-compile-copy">
                  <span className="al-section-number">БЕСПЛАТНО · БЕЗ ИСПОЛНЕНИЯ</span>
                  <strong>Подготовить снимок baseline</strong>
                  <p>Компилирует provider + bridge из зафиксированного опубликованного Git commit. Исходник не исполняется; провайдеры не вызываются, рабочее дерево не меняется.</p>
                </div>
                <button className="al-button primary" type="button" onClick={() => void prepareBaseline()} disabled={compilationBusy}>
                  <FileCheck2 size={15} />{compilationBusy ? "Компилируем…" : "Подготовить бесплатно"}
                </button>
                {(compilation?.compiling || preparingBaseline) && <div className="al-compile-progress" role="status">Сборка замороженного исходника. Выполнение, установка агента и платные вызовы не производятся.</div>}
                {compilation?.error && !preparingBaseline && <div className="al-compile-error" role="alert"><CircleAlert size={15} />{compilation.error}</div>}
                {compilationManifest && (
                  <div className="al-manifest">
                    <div className="al-manifest-heading"><strong>Результат компиляции</strong><span>не является baseline-ready</span></div>
                    <div className="al-manifest-grid">
                      <div><label>Frozen commit</label><strong>{display(compilationManifest.commit)}</strong></div>
                      <div><label>Closure hash</label><strong>{display(compilationManifest.closureHash)}</strong></div>
                      <div><label>Code hash</label><strong>{display(compilationManifest.codeHash)}</strong></div>
                      <div><label>Размер</label><strong>{typeof compilationManifest.bytes === "number" ? `${compilationManifest.bytes.toLocaleString("ru-RU")} байт` : "не подтверждено"}</strong></div>
                      <div><label>Файлы</label><strong>{compilationManifest.files?.length ?? 0}</strong></div>
                      <div><label>Пакеты</label><strong>{compilationManifest.packages?.length ?? 0}</strong></div>
                      <div><label>Исполнение установлено</label><strong>{String(compilationManifest.executionInstalled ?? "не подтверждено")}</strong></div>
                      <div><label>Эквивалент production</label><strong>{String(compilationManifest.productionEquivalent ?? "не подтверждено")}</strong></div>
                    </div>
                    {compilationManifest.note && <p className="al-manifest-note">{compilationManifest.note}</p>}
                    <details className="al-method-details">
                      <summary>Полный manifest</summary>
                      <pre className="al-manifest-json">{formatJson(compilationManifest)}</pre>
                    </details>
                    <p className="al-compile-boundary">Компиляция — только подготовка. Она не подтверждает live baseline, не устанавливает изолированное исполнение и не означает настройку production-агента или одобрение оплаты.</p>
                  </div>
                )}
              </div>
            </div>
          </section>

          <section className="al-card">
            <div className="al-card-head">
              <div><span className="al-section-number">02 / ВАРИАНТЫ</span><h2>Выберите A или B</h2><p>Выбор влияет только на выделение в этом браузере. Не меняет серверную конфигурацию.</p></div>
              <SlidersHorizontal size={18} color="#68836e" />
            </div>
            <div className="al-card-content">
              <div className="al-variants" role="group" aria-label="Локальный выбор варианта">
                <button type="button" className="al-variant" aria-pressed={selectedVariant === "A"} onClick={() => setSelectedVariant("A")}>
                  <span className="al-variant-label">Вариант A <small>{variantA?.id ?? "нет данных"}</small></span>
                  <span className="al-variant-name">{variantA?.label ?? "Baseline из ответа сервера"}</span>
                </button>
                <button type="button" className="al-variant" aria-pressed={selectedVariant === "B"} onClick={() => setSelectedVariant("B")}>
                  <span className="al-variant-label">Вариант B <small>{variantB?.id ?? "нет данных"}</small></span>
                  <span className="al-variant-name">{variantB?.label ?? "Кандидат · черновик переключателей"}</span>
                </button>
              </div>
              <div className="al-switch-list" aria-label="Переключатели варианта B">
                {SWITCHES.map((item) => (
                  <div className="al-switch-row" key={item.key}>
                    <div><strong>{item.label}</strong><small>{item.note}</small></div>
                    <button
                      type="button"
                      className="al-toggle"
                      role="switch"
                      aria-checked={!!switchDraft[item.key]}
                      aria-label={`${item.label}: ${switchDraft[item.key] ? "включён" : "выключен"} в локальном черновике`}
                      onClick={() => toggleDraft(item.key)}
                    />
                  </div>
                ))}
              </div>
              <div className="al-local-note"><ShieldCheck size={14} /> Черновик B сохранён только в состоянии страницы; не применён к серверу или production.</div>
              <p className="al-notice" role="status">{notice}</p>
            </div>
          </section>
        </div>

        <div className="al-lower-grid">
          <section className="al-card">
            <div className="al-card-head"><div><span className="al-section-number">03 / ПРОТОКОЛ</span><h2>Как не получить оптимистичные цифры</h2><p>Подготовительные условия для воспроизводимого и независимого измерения.</p></div><Headphones size={19} color="#68836e" /></div>
            <div className="al-card-content">
              <ol className="al-protocol-list">{protocolSteps.map((step) => <li key={step}>{step}</li>)}</ol>
              {protocolError ? <div className="al-error" role="status"><CircleAlert size={16} /> Протокол сервера недоступен: {protocolError}.</div> : (
                <details className="al-protocol-raw"><summary>Посмотреть JSON протокола с сервера</summary><pre>{formatJson(protocol)}</pre></details>
              )}
            </div>
          </section>

          <section className="al-card">
            <div className="al-card-head"><div><span className="al-section-number">04 / ГОТОВНОСТЬ</span><h2>Измерения ещё не проводились</h2><p>Состояние и ограничения — фактические поля текущего серверного ответа.</p></div><ShieldCheck size={19} color="#68836e" /></div>
            <div className="al-card-content">
              <div className="al-readiness">
                <div className={`al-ready-line ${baselineReady ? "ready" : ""}`}><CircleAlert size={15} /><div><strong>Baseline</strong><span>{baselineReady ? "Сервер сообщил готовность." : "Не подтверждён."}</span></div></div>
                <div className={`al-ready-line ${paidEnabled ? "ready" : ""}`}><CircleAlert size={15} /><div><strong>Платный бюджет</strong><span>{paidEnabled ? "Флаг сервера разрешает paid-сценарий; это не является отдельным одобрением бюджета." : "Отключён серверным флагом; требуется отдельное одобрение бюджета."}</span></div></div>
                <div className="al-ready-line"><CircleAlert size={15} /><div><strong>Первая слышимая реплика</strong><span>Серверный статус: {status.measurement?.firstAudible ?? "не подтверждено"}. Локальная проба его не меняет; выбор владельца не является доказательством.</span></div></div>
                <div className={`al-ready-line ${!recordingEnabled ? "ready" : ""}`}><CircleAlert size={15} /><div><strong>Запись</strong><span>{recordingEnabled ? "Сервер сообщает recording=true; эта страница запись не запускает. Выбранный локальный метод — без записи." : "Сервер сообщает recording=false. Локальный метод также не записывает и не сохраняет аудио."}</span></div></div>
              </div>
              <div className="al-no-results"><Headphones size={17} /><div><strong>Live latency results: нет</strong><p>Не отображаем выдуманные задержки, транскрипты или сессии. Достоверные результаты появятся только после отдельного согласования и завершённой измерительной серии.</p></div></div>
              <div className="al-session-empty">Сессий в ответе сервера: {sessions.length}. Никакие аудиосессии не запускаются автоматически.</div>
              <button className="al-button primary" type="button" disabled={!canStart} title="Недоступно до одобрения baseline, бюджета и измерения первой слышимой реплики">
                Запуск недоступен до одобрения
              </button>
            </div>
          </section>
        </div>

        <LocalSignalPreflight />

        <section className="al-card al-blockers">
          <div className="al-card-head"><div><span className="al-section-number">06 / БЛОКИРУЮЩИЕ УСЛОВИЯ</span><h2>Что мешает перейти к серии</h2></div><span className="al-stage-tag">{blockers.length} из статуса</span></div>
          {blockers.length ? <ul className="al-blocker-list">{blockers.map((blocker, index) => <li key={`${index}-${blocker}`}><AlertTriangle size={14} />{blocker}</li>)}</ul> : <div className="al-blockers-clear">Сервер не вернул blockers. Это само по себе не подтверждает бюджет, baseline или измерение первой слышимой реплики.</div>}
        </section>

        <footer className="al-footer">
          <p className="al-footer-copy">Это бесплатная подготовка, а не завершённое сравнение и не доказательство готовности к live. Микрофонная проба приблизительная и без записи; тон только по нажатию. Без ключей, автоматических сессий и вызовов production. Любое последующее платное измерение требует отдельного согласования.</p>
          <button className="al-button" type="button" onClick={() => void downloadReport()} disabled={downloading}><Download size={15} />{downloading ? "Получаем отчёт…" : "Скачать фактический JSON-отчёт"}</button>
        </footer>
        {notice && <p className="al-notice" role="status">{notice}</p>}
      </div>
    </main>
  );
}
