import React, { useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { useLocation, useSearch } from "wouter";
import { useLabCatalog, useLabEnable, useLabPreflight, useLabQuote, useLabReview, useLabRun, useLabRuns, useLabSaveCase, useLabSaveVariant, useLabSeed, useLabStart, useLabStatus, useLabStop, useLabVerify } from "@/lib/chat-lab-api";
import type { LabCase, LabEntity, LabQuote, LabSelection } from "@shared/chatLab";
import { ArrowLeft, ChevronDown, CircleAlert, Copy, Download, FlaskConical, RefreshCw, ShieldCheck, Sparkles } from "lucide-react";
import "./chat-lab.css";

const EMPTY_CASE: LabCase = {
  name: "", version: 1, scope: "synthetic", status: "draft", source: "Синтетический пример",
  profile: {}, profession: {}, sources: [], attachments: [],
  steps: [{ user: "", expected: { contains: [], excludes: [], facts: [], calculations: [] } }], places: [],
};
const DEFAULT_DRAFT = "Ты — помощник TalkHint. Отвечай на языке пользователя. Опирайся только на предоставленные сведения; если данных не хватает, скажи об этом. Не заявляй, что выполнил действие, если это не подтверждено инструментом.";
const DEFAULT_VARIANT = {
  name: "Черновик · общий помощник", model: "gpt-6-sol" as const, track: "text" as const,
  promptKind: "draft" as const, draft: DEFAULT_DRAFT, language: "ru" as const,
  tariff: { inputPerMillion: 2.5, outputPerMillion: 10, source: "Не подтверждено. Укажите источник и дату актуальной проверки перед запуском.", confirmedAt: "1970-01-01T00:00:00.000Z" },
  maxOutputTokens: 1600,
};
const shortHash = (value?: string) => value ? `${value.slice(0, 10)}…` : "—";
const money = (micros?: number) => micros === undefined ? "—" : `$${(micros / 1_000_000).toFixed(4)}`;
const dateLabel = (value?: string) => value ? new Date(value).toLocaleString("ru-RU", { dateStyle: "medium", timeStyle: "short" }) : "—";
const pretty = (value: unknown) => JSON.stringify(value ?? {}, null, 2);
const tariffIsFresh = (tariff: any) => {
  const timestamp = Date.parse(tariff?.confirmedAt ?? "");
  return Number.isFinite(timestamp) && timestamp <= Date.now() && Date.now() - timestamp <= 7 * 86400_000 &&
    Number(tariff?.inputPerMillion) > 0 && Number(tariff?.outputPerMillion) > 0 && !!tariff?.source?.trim();
};
const versionHash = (variant: any) => variant?.hash ?? variant?.variantHash ?? variant?.snapshotHash ?? "";
const textValue = (value: unknown) => typeof value === "string" ? value : value == null ? "" : pretty(value);
const briefValue = (value: unknown, limit = 120) => {
  const text = textValue(value);
  return text.length > limit ? `${text.slice(0, limit)}…` : text;
};
const sumUsage = (usage: any) => (Array.isArray(usage) ? usage : usage ? [usage] : []).reduce(
  (sum: { input: number; output: number }, item: any) => ({
    input: sum.input + (Number(item?.input) || 0),
    output: sum.output + (Number(item?.output) || 0),
  }), { input: 0, output: 0 },
);
const LAB_ERRORS: Record<string, string> = {
  LAB_DISABLED: "Стенд выключен. Явно включите его в разделе контроля.",
  LAB_CASE_DRAFT: "Черновой кейс нельзя запускать. Выберите ready-кейс; исходники private-кейсов пока не импортированы.",
  LAB_CASE_VERSION_EXISTS: "Эта версия кейса уже существует с другим содержимым. Увеличьте номер версии.",
  LAB_PRIVATE_RETENTION_APPROVAL_REQUIRED: "Импорт частных материалов закрыт: сначала нужно согласовать срок хранения корпуса.",
  LAB_PAID_DISABLED: "Платные запросы отключены серверным флагом. Запуск недоступен.",
  LAB_PREFLIGHT_REQUIRED: "Повторите preflight для каждой модели: проверка действует 15 минут и сбрасывается после перезапуска.",
  LAB_TARIFF_CONFIRMATION_REQUIRED: "Тариф не подтверждён или старше 7 дней. Создайте новую immutable-версию с актуальным источником и датой.",
  LAB_TARIFF_MUST_BE_POSITIVE: "Укажите положительные цены входных и выходных токенов.",
  LAB_MODEL_NOT_CONFIGURED: "Для этой модели нет настроенного провайдера.",
  LAB_MODEL_METADATA_INVALID: "Провайдер вернул неожиданные метаданные модели.",
  LAB_GOOGLE_TOOLS_COMPATIBILITY_UNVERIFIED: "Совместимость Google-модели с инструментами не подтверждена; автоматической подмены нет.",
  LAB_BASELINE_MUST_MATCH_PRODUCTION: "Baseline должен использовать gpt-6-sol и лимит 6000 выходных токенов.",
  LAB_QA_MUST_BE_INDEPENDENT: "Модель-судья должна отличаться от всех выбранных кандидатов.",
  LAB_TRACKS_MUST_MATCH: "Сравнивайте варианты только внутри одной дорожки: text или agata-text.",
  LAB_RUNTIME_CHANGED: "Runtime стенда изменился после сохранения снимка. Создайте актуальную версию варианта.",
  LAB_QUOTE_CHANGED: "Состав оценки изменился. Пересчитайте стоимость перед любым запуском.",
  LAB_ESTIMATE_EXCEEDS_CAP: "Оценка превышает жёсткий лимит $5. Сократите выбор явно.",
  LAB_ACTIVE_OR_UNRECONCILED_RUN: "Есть активный запуск или неподтверждённый расход. Дождитесь завершения и сверьте платежи.",
  LAB_ACCEPTANCE_NOT_READY: "Приёмка требует завершённого запуска, отсутствия провалов кодовых проверок и passing независимой QA для каждого хода.",
  LAB_RUN_NOT_FINISHED: "Оценка владельца доступна после завершения запуска.",
  LAB_USAGE_UNKNOWN: "Расход провайдера неизвестен; резерв удерживается, автоматического повтора нет.",
  LAB_BUDGET_EXHAUSTED: "Достигнут лимит бюджета. Неизвестные и удержанные суммы остаются в учёте.",
  LAB_INVALID_USAGE: "Провайдер вернул некорректные метрики токенов; безопасное продолжение невозможно.",
  LAB_STOPPED: "Запуск остановлен. Неотправленный запрос автоматически не повторяется.",
  LAB_CONTEXT_LIMIT: "Контекст превысил безопасный предел. Сократите объём тестовых материалов.",
  LAB_RESPONSE_INCOMPLETE: "Ответ модели не завершён; он сохранён как ошибка. Автоматического повтора нет.",
  LAB_QA_INCOMPLETE: "Независимая QA не завершила проверку.",
  LAB_QA_INCONSISTENT: "Вердикт QA противоречит собственным пунктам проверки.",
  LAB_QA_INVALID_SOURCE: "QA сослалась на источник вне снимка доказательств.",
  LAB_INPUT_INVALID: "Данные не соответствуют схеме лаборатории. Проверьте JSON и обязательные поля.",
  LAB_REQUEST_HEADER_REQUIRED: "Запрос не прошёл защитную проверку интерфейса лаборатории.",
  LAB_STORAGE_OR_OPERATION_UNAVAILABLE: "Хранилище или операция лаборатории сейчас недоступны.",
  LAB_DATABASE_UNAVAILABLE: "Хранилище лаборатории недоступно.",
  LAB_NOT_FOUND: "Запись не найдена в личном каталоге.",
  LAB_DUPLICATE_SOURCE: "В кейсе повторяется идентификатор источника или вложения.",
  LAB_EXTRACTION_HASH_MISMATCH: "Хэш сохранённого извлечения не совпадает. Проверьте закреплённое содержимое.",
  LAB_IDEMPOTENCY_CONFLICT: "Ключ повторного запроса уже связан с другим снимком. Новый запуск не создан.",
  LAB_PAYLOAD_TOO_LARGE: "Данные превышают допустимый размер лаборатории.",
  LAB_TOOL_ARGUMENTS_INVALID: "Аргументы инструмента не прошли проверку схемы.",
  LAB_SCHEMA_UNSUPPORTED: "Схема инструмента не поддерживается лабораторным адаптером.",
  LAB_CALCULATION_UNDEFINED: "Расчёт невозможен с переданными значениями.",
  LAB_PARALLEL_TOOLS_NOT_SUPPORTED: "Вариант запросил несколько инструментов одновременно; этот режим пока не поддержан.",
  LAB_TOOL_ROUND_LIMIT: "Достигнут лимит раундов инструментов.",
  LAB_PROVIDER_RESPONSE_TOO_LARGE: "Ответ провайдера превышает безопасный размер.",
  LAB_OPERATION_FAILED: "Операция не завершилась. Подробный код сохранён в данных запуска.",
};

function humanizeLabError(error: unknown) {
  const raw = typeof error === "string" ? error : error instanceof Error ? error.message : String(error ?? "");
  return { message: LAB_ERRORS[raw] ?? (/^LAB_[A-Z0-9_]+$/.test(raw) ? `Операция лаборатории не выполнена (${raw}).` : raw || "Неизвестная ошибка лаборатории."), raw };
}

function downloadJson(name: string, payload: unknown) {
  const blob = new Blob([JSON.stringify(payload, null, 2)], { type: "application/json" });
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = name;
  a.click();
  URL.revokeObjectURL(url);
}

function Panel({ children, className = "" }: { children: ReactNode; className?: string }) {
  return <section className={`cl-panel ${className}`}>{children}</section>;
}

function JsonBox({ title, value }: { title: string; value: unknown }) {
  return <details className="cl-json"><summary>{title}<ChevronDown size={14} /></summary><pre>{pretty(value)}</pre></details>;
}

function ErrorNote({ text }: { text: string }) {
  const translated = humanizeLabError(text);
  return <div className="cl-error"><CircleAlert size={16} /> <span>{translated.message}{translated.raw !== translated.message ? <small className="cl-error-code">{translated.raw}</small> : null}</span></div>;
}

export default function ChatLab() {
  const [, setLocation] = useLocation();
  const search = useSearch();
  const params = new URLSearchParams(search);
  const runId = params.get("run");
  const status = useLabStatus();
  const catalog = useLabCatalog();
  const runs = useLabRuns();
  const runDetail = useLabRun(runId);
  const enable = useLabEnable();
  const seed = useLabSeed();
  const saveCase = useLabSaveCase();
  const saveVariant = useLabSaveVariant();
  const preflight = useLabPreflight();
  const quoteMutation = useLabQuote();
  const start = useLabStart();
  const stop = useLabStop(runId);
  const review = useLabReview(runId);
  const verify = useLabVerify();

  const [caseSelection, setCaseSelection] = useState<string[]>([]);
  const [variantSelection, setVariantSelection] = useState<string[]>([]);
  const [judgeId, setJudgeId] = useState("");
  const [quote, setQuote] = useState<LabQuote | null>(null);
  const [quoteFor, setQuoteFor] = useState("");
  const [paidConsent, setPaidConsent] = useState(false);
  const [promptReviewed, setPromptReviewed] = useState(false);
  const [caseJson, setCaseJson] = useState(pretty(EMPTY_CASE));
  const [variantJson, setVariantJson] = useState(pretty(DEFAULT_VARIANT));
  const [editingCase, setEditingCase] = useState<LabEntity<LabCase> | null>(null);
  const [showCaseEditor, setShowCaseEditor] = useState(false);
  const [showVariantEditor, setShowVariantEditor] = useState(false);
  const [jsonError, setJsonError] = useState("");
  const [activeStep, setActiveStep] = useState(0);
  const [activeCase, setActiveCase] = useState(0);
  const [activeVariant, setActiveVariant] = useState(0);
  const [reviewNote, setReviewNote] = useState("");
  const [reviewVerdict, setReviewVerdict] = useState<"accept" | "reject" | "dispute">("accept");
  const [notice, setNotice] = useState("");
  const [verifyResult, setVerifyResult] = useState<any>(null);
  const [preflightResults, setPreflightResults] = useState<Record<string, { available: boolean; checkedAt: number; note: string }>>({});
  const [isPortrait, setIsPortrait] = useState(() => typeof window !== "undefined" && window.matchMedia("(orientation: portrait)").matches);
  const dialogRef = useRef<HTMLElement | null>(null);
  const editorRef = useRef<HTMLTextAreaElement | null>(null);

  const cases = catalog.data?.cases ?? [];
  const variants = catalog.data?.variants ?? [];
  const readyCases = cases.filter((item) => item.payload.status === "ready");
  const selectedCases = readyCases.filter((item) => caseSelection.includes(item.id));
  const selectedVariants = variants.filter((item) => variantSelection.includes(item.id));
  const selectedJudge = variants.find((item) => item.id === judgeId);
  const candidateTracks = new Set(selectedVariants.map((item) => item.payload.track));
  const judgeConflicts = !!selectedJudge && selectedVariants.some((item) => item.payload.model === selectedJudge.payload.model);
  const selection: LabSelection = useMemo(() => ({
    caseIds: caseSelection.filter((id) => readyCases.some((c) => c.id === id)),
    variantIds: variantSelection.filter((id) => variants.some((v) => v.id === id)),
    judgeVariantId: judgeId || null,
  }), [caseSelection, variantSelection, judgeId, readyCases, variants]);
  const selectionKey = JSON.stringify(selection);
  const modelsToPreflight = Array.from(new Set([...selectedVariants.map((item) => item.payload.model), ...(selectedJudge ? [selectedJudge.payload.model] : [])]));
  const preflightReady = modelsToPreflight.length > 0 && modelsToPreflight.every((model) => {
    const record = preflightResults[model];
    return record?.available && Date.now() - record.checkedAt <= 15 * 60_000;
  });
  const tariffReady = [...selectedVariants, ...(selectedJudge ? [selectedJudge] : [])].every((item) => tariffIsFresh(item.payload.tariff));
  const detailData = runDetail.data;
  const run = detailData?.run;
  const detailTurns = detailData?.turns ?? [];
  const detailEvaluations = detailData?.evaluations ?? [];
  const detailReviews = detailData?.reviews ?? [];
  const detailCharges = detailData?.charges ?? [];
  const actionError = [enable, seed, preflight, start, verify].find((mutation) => mutation.isError)?.error;
  const snapshot = run?.payload?.snapshot;
  const runVariants: any[] = (snapshot?.variants ?? []).map((item: any) => item?.payload ? { ...item.payload, id: item.id, hash: item.hash } : item);
  const runCases: any[] = (snapshot?.cases ?? []).map((item: any) => item?.payload ? { ...item.payload, id: item.id, hash: item.hash } : item);
  const runJudge: any = snapshot?.judge?.payload ? { ...snapshot.judge.payload, id: snapshot.judge.id, hash: snapshot.judge.hash } : snapshot?.judge;
  const runTurns = detailTurns.map((turn: any) => turn?.payload
    ? { ...turn.payload, id: turn.id, hash: turn.hash }
    : turn);
  const selectedRunCase = runCases[activeCase];
  const selectedRunCaseId = selectedRunCase?.id ?? run?.payload?.selection?.caseIds?.[activeCase];
  const stepOffset = runTurns.some((turn: any) => Number(turn.step) === 0) ? 0 : 1;
  const stepTurns = runTurns.filter((turn: any) =>
    (!turn.caseId || !selectedRunCaseId || turn.caseId === selectedRunCaseId) &&
    Number(turn.step) === activeStep + stepOffset
  );
  const chosenTurn = stepTurns.find((turn: any) => turn.variantId === runVariants[activeVariant]?.id);
  const caseForEditor = editingCase?.payload;

  useEffect(() => {
    const query = window.matchMedia("(orientation: portrait)");
    const update = () => setIsPortrait(query.matches);
    update();
    query.addEventListener("change", update);
    return () => query.removeEventListener("change", update);
  }, []);

  useEffect(() => {
    if (!showCaseEditor && !showVariantEditor) return;
    const previousFocus = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    const focusFirst = () => {
      const first = dialogRef.current?.querySelector<HTMLElement>("textarea, button:not(:disabled), input:not(:disabled), select:not(:disabled), [tabindex]:not([tabindex='-1'])");
      (editorRef.current ?? first)?.focus();
    };
    focusFirst();
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        event.preventDefault();
        setShowCaseEditor(false); setShowVariantEditor(false);
      }
      if (event.key !== "Tab" || !dialogRef.current) return;
      const focusable = Array.from(dialogRef.current.querySelectorAll<HTMLElement>("button:not(:disabled), textarea:not(:disabled), input:not(:disabled), select:not(:disabled), [tabindex]:not([tabindex='-1'])"));
      if (!focusable.length) return;
      const first = focusable[0], last = focusable[focusable.length - 1];
      if (event.shiftKey && document.activeElement === first) { event.preventDefault(); last.focus(); }
      else if (!event.shiftKey && document.activeElement === last) { event.preventDefault(); first.focus(); }
    };
    document.addEventListener("keydown", onKeyDown);
    return () => { document.removeEventListener("keydown", onKeyDown); previousFocus?.focus(); };
  }, [showCaseEditor, showVariantEditor]);

  const setQueryRun = (id: string | null) => {
    setLocation(id ? `/chat-lab?run=${encodeURIComponent(id)}` : "/chat-lab");
  };
  const toggle = (items: string[], id: string, set: (value: string[]) => void, max: number) => {
    if (!items.includes(id) && items.length >= max) {
      setNotice(`Можно выбрать не больше ${max} ${max === 1 ? "элемента" : "элементов"}.`);
      return;
    }
    set(items.includes(id) ? items.filter((item) => item !== id) : [...items, id]);
    setQuote(null); setPaidConsent(false); setPromptReviewed(false);
  };
  const runQuote = async () => {
    try {
      const result = await quoteMutation.mutateAsync(selection);
      setQuote(result); setQuoteFor(selectionKey); setNotice("Оценка получена с сервера. Это расчёт, не запуск модели.");
    } catch (e) { setNotice(humanizeLabError(e).message); }
  };
  const beginPaidRun = async () => {
    if (!quote || quoteFor !== selectionKey || !paidConsent || !promptReviewed || !status.data?.paidEnabled) return;
    try {
      const result = await start.mutateAsync({
        selection, quoteHash: quote.hash, consent: true, promptReviewed: true, idempotencyKey: crypto.randomUUID(),
      });
      const created = result?.run ?? result;
      setQueryRun(created.id);
    } catch (e) { setNotice(humanizeLabError(e).message); }
  };
  const saveCaseJson = async () => {
    try {
      const value = JSON.parse(caseJson) as LabCase;
      await saveCase.mutateAsync(value);
      setShowCaseEditor(false); setEditingCase(null); setJsonError(""); setNotice("Версия кейса сохранена.");
    } catch (e) { setJsonError(e instanceof Error ? e.message : "Проверьте JSON кейса."); }
  };
  const saveVariantJson = async () => {
    try {
      await saveVariant.mutateAsync(JSON.parse(variantJson));
      setShowVariantEditor(false); setJsonError(""); setNotice("Версия варианта сохранена.");
    } catch (e) { setJsonError(e instanceof Error ? e.message : "Проверьте JSON варианта."); }
  };
  const openCase = (item?: LabEntity<LabCase>) => {
    setEditingCase(item ?? null);
    setCaseJson(pretty(item ? { ...item.payload, version: item.payload.version + 1 } : EMPTY_CASE));
    setJsonError(""); setShowCaseEditor(true);
  };
  const forkVariant = (item: LabEntity<any>) => {
    const source = item.payload;
    setVariantJson(pretty({
      name: `${source.name} · черновик`,
      model: source.model,
      track: source.track,
      promptKind: "draft",
      draft: source.promptKind === "draft" ? source.draft : source.instructions,
      language: source.language,
      tariff: source.tariff,
      maxOutputTokens: source.maxOutputTokens,
    }));
    setJsonError(""); setShowVariantEditor(true);
  };
  const loadRun = async (id: string) => {
    setQueryRun(id);
  };
  const copyText = async (text: string) => {
    try { await navigator.clipboard.writeText(text); setNotice("Ответ скопирован."); }
    catch { setNotice("Браузер не разрешил копирование."); }
  };
  const sendReview = async () => {
    if (!runId || !runVariants[activeVariant] || !reviewNote.trim()) return;
    try {
      await review.mutateAsync({ verdict: reviewVerdict, variantHash: versionHash(runVariants[activeVariant]), note: reviewNote });
      setNotice("Решение владельца сохранено; production не менялся."); setReviewNote("");
    } catch (e) { setNotice(humanizeLabError(e).message); }
  };

  if (status.isLoading || catalog.isLoading) {
    return <main className="chat-lab"><div className="cl-shell"><div className="cl-skeleton cl-skeleton-head" /><div className="cl-skeleton" /><div className="cl-skeleton" /><div className="cl-skeleton" /></div></main>;
  }
  if (status.isError || catalog.isError) {
    return <main className="chat-lab"><div className="cl-shell"><ErrorNote text={(status.error ?? catalog.error)?.message ?? "Не удалось загрузить лабораторию."} /><button className="cl-button" onClick={() => { void status.refetch(); void catalog.refetch(); }}>Повторить</button></div></main>;
  }

  return <main className="chat-lab">
    <div className="cl-shell">
      <header className="cl-top">
        <div>
          <div className="cl-kicker"><span className="cl-mark">TH</span> TALKHINT <span className="cl-slash">/</span> ЗАКРЫТАЯ ЛАБОРАТОРИЯ</div>
          <h1>{runId ? "Карточка запуска" : "Лаборатория чата"}</h1>
          <p className="cl-lede">{runId ? "Сохранённые ответы и проверяемые следы — без переключения боевого помощника." : "Проверяйте ответы на одинаковых кейсах. Только личная песочница, никакой публикации."}</p>
        </div>
        <div className="cl-top-actions">
          {runId && <button className="cl-button cl-quiet" onClick={() => setQueryRun(null)}><ArrowLeft size={16} /> К обзору</button>}
          <span className={`cl-status ${status.data?.enabled ? "is-on" : "is-off"}`}><i /> Стенд {status.data?.enabled ? "включён" : "выключен"}</span>
        </div>
      </header>

      {(notice || jsonError) && <div className="cl-feedback" role="status">{jsonError || notice}<button aria-label="Закрыть" onClick={() => { setNotice(""); setJsonError(""); }}>×</button></div>}
      {actionError && <ErrorNote text={actionError.message} />}
      {status.data?.environment && <div className="cl-environment"><ShieldCheck size={15} /> Контур: {status.data.environment} · область: {status.data.scope} · приватный владелец</div>}

      {runId ? <>
        {runDetail.isLoading && <div className="cl-skeleton" />}
        {runDetail.isError && <ErrorNote text={runDetail.error.message} />}
        {run && <RunView run={run} cases={runCases} variants={runVariants} judge={runJudge} turns={detailTurns} evaluations={detailEvaluations} reviews={detailReviews} charges={detailCharges}
          activeCase={activeCase} setActiveCase={(value) => { setActiveCase(value); setActiveStep(0); }} activeStep={activeStep} setActiveStep={setActiveStep} activeVariant={activeVariant} setActiveVariant={setActiveVariant}
          chosenTurn={chosenTurn} stepTurns={stepTurns} isPortrait={isPortrait} onCopy={copyText} onDownload={() => downloadJson(`talkhint-chat-lab-${run.id}.json`, detailData)}
          onStop={() => stop.mutate({}, { onSuccess: () => setNotice("Остановка запрошена.") })} stopping={stop.isPending}
          reviewVerdict={reviewVerdict} setReviewVerdict={setReviewVerdict} reviewNote={reviewNote} setReviewNote={setReviewNote} onReview={sendReview} reviewing={review.isPending} reviewError={review.error?.message} stopError={stop.error?.message} />}
      </> : <>
        <div className="cl-control-grid">
          <Panel className="cl-control-panel">
            <div className="cl-panel-heading"><div><div className="cl-overline">01 / КОНТРОЛЬ</div><h2>Безопасный режим</h2></div><span className={`cl-state ${status.data?.enabled ? "green" : "amber"}`}>{status.data?.enabled ? "ON" : "OFF"}</span></div>
            <p>Стенд не запускает модели автоматически. Включение открывает только лабораторный контур; платные прогоны отдельно отключены флагом.</p>
            <button className={status.data?.enabled ? "cl-button cl-danger" : "cl-button cl-primary"} disabled={enable.isPending || !!status.data?.enabled} onClick={() => enable.mutate({ enabled: true }, { onSuccess: () => setNotice("Лабораторный контур включён явным действием.") })}>
              {enable.isPending ? "Сохраняем…" : status.data?.enabled ? "Стенд включён" : "Явно включить стенд"}
            </button>
            {status.data?.enabled && <button className="cl-link-button" disabled={enable.isPending} onClick={() => enable.mutate({ enabled: false }, { onSuccess: () => setNotice("Лабораторный контур выключен.") })}>Выключить стенд</button>}
            <div className="cl-role-line">Роли процесса <span>запуск · QA · приёмка · выпуск отдельно</span></div>
          </Panel>
          <Panel className="cl-sandbox-panel">
            <div className="cl-panel-heading"><div><div className="cl-overline">БЕСПЛАТНО · ОТДЕЛЬНО</div><h2>Проверка песочницы</h2></div><FlaskConical size={19} /></div>
            <p>Проверяет доступность и границы стенда. Это <strong>не LLM-сравнение</strong>, не создаёт ответов модели и не расходует бюджет запуска.</p>
            <button className="cl-button cl-quiet" disabled={verify.isPending || !status.data?.enabled} onClick={() => verify.mutate({}, { onSuccess: (result) => { setVerifyResult(result); setNotice("Проверка песочницы завершена. Это не LLM-сравнение."); } })}>
              <ShieldCheck size={16} /> {verify.isPending ? "Проверяем…" : "Проверить бесплатно"}
            </button>
            {!status.data?.enabled && <small>Сначала включите стенд.</small>}
            {verifyResult && <JsonBox title="Фактический результат бесплатной проверки" value={verifyResult} />}
          </Panel>
        </div>

        <section className="cl-section">
          <div className="cl-section-title"><div><span className="cl-overline">02 / МАТЕРИАЛЫ</span><h2>Каталог версий</h2></div>
            <div className="cl-actions"><button className="cl-button cl-quiet" disabled={seed.isPending || !status.data?.enabled} onClick={() => seed.mutate({}, { onSuccess: () => setNotice("Seed завершён: 10 synthetic ready-кейсов, 7 private draft-заглушек без реальных источников и 10 версий вариантов с устаревшими тарифами.") })}><Sparkles size={15} /> {seed.isPending ? "Добавляем…" : "Добавить стартовый набор"}</button>
              <button className="cl-button cl-quiet" onClick={() => openCase()}><span className="cl-plus">+</span> Новый кейс</button>
              <button className="cl-button cl-primary" onClick={() => { setVariantJson(pretty(DEFAULT_VARIANT)); setJsonError(""); setShowVariantEditor(true); }}><span className="cl-plus">+</span> Новый вариант</button></div>
          </div>
          <div className="cl-catalog-grid">
            <Panel>
              <div className="cl-list-heading"><div><h3>Кейсы</h3><span>{cases.length} версий · выберите готовые</span></div></div>
              {!cases.length ? <div className="cl-empty"><div className="cl-empty-mark">01</div><b>Корпус ещё не создан</b><p>Добавьте только синтетические примеры. Частные источники не придумываются.</p></div> :
                <div className="cl-list">{cases.map((item) => <div className={`cl-row ${caseSelection.includes(item.id) ? "selected" : ""}`} key={item.id}>
                  <input type="checkbox" aria-label={`Выбрать кейс ${item.payload.name}`} checked={caseSelection.includes(item.id)} disabled={item.payload.status !== "ready"} onChange={() => toggle(caseSelection, item.id, setCaseSelection, 10)} />
                  <div className="cl-row-content"><div className="cl-row-title">{item.payload.name} <span className="cl-version">v{item.payload.version}</span></div><div className="cl-row-meta">{item.payload.scope === "synthetic" ? "Синтетический" : "Частный"} · {item.payload.steps.length} шаг(а) · {shortHash(item.hash)}</div>
                    <p className="cl-case-summary">{item.payload.steps[0]?.user || "В черновике пока нет вопроса"}{item.payload.steps[0]?.expected?.facts?.length ? ` · ${item.payload.steps[0].expected.facts.length} проверяемых факта` : ""}</p>
                    <div className="cl-badges"><span className={`cl-badge ${item.payload.status === "ready" ? "ready" : "draft"}`}>{item.payload.status === "ready" ? "готов" : "черновик"}</span><span className="cl-badge muted">{item.payload.source}</span></div></div>
                  <button type="button" className="cl-icon-button" aria-label="Редактировать JSON кейса" onClick={(event) => { event.preventDefault(); openCase(item); }}>JSON</button>
                </div>)}</div>}
              <p className="cl-footnote">Seed включает 10 синтетических ready-кейсов и 7 private draft-заглушек без реальных диалогов. Черновики нельзя запускать; исходники не выдуманы. Каждая версия неизменяема. Импорт частных материалов закрыт до отдельного согласования срока хранения корпуса.</p>
            </Panel>
            <Panel>
              <div className="cl-list-heading"><div><h3>Варианты</h3><span>{variants.length} снимков инструкций и runtime</span></div></div>
              {!variants.length ? <div className="cl-empty"><div className="cl-empty-mark">02</div><b>Нет версий помощника</b><p>Сначала получите baseline или создайте лабораторный черновик.</p></div> :
                <div className="cl-list">{variants.map((item) => <div className={`cl-row ${variantSelection.includes(item.id) ? "selected" : ""}`} key={item.id}>
                  <input type="checkbox" aria-label={`Выбрать вариант ${item.payload.name}`} checked={variantSelection.includes(item.id)} onChange={() => toggle(variantSelection, item.id, setVariantSelection, 4)} />
                  <div className="cl-row-content"><div className="cl-row-title">{item.payload.name}</div><div className="cl-row-meta">{item.payload.model} · {item.payload.track} · {item.payload.promptKind === "baseline" ? "baseline" : "черновик"}</div>
                    <div className="cl-badges"><span className="cl-badge muted">hash {shortHash(item.hash)}</span><span className="cl-badge muted">runtime {shortHash(item.payload.runtimeHash)}</span><span className={`cl-badge ${tariffIsFresh(item.payload.tariff) ? "ready" : "warning"}`}>{tariffIsFresh(item.payload.tariff) ? "тариф актуален" : "тариф устарел / не подтверждён"}</span>{item.payload.promptKind === "baseline" && <span className="cl-badge muted">baseline: gpt-6-sol · 6000 output</span>}</div></div>
                  <details className="cl-variant-detail"><summary>Снимок</summary><div className="cl-snapshot"><b>Точная compiled-инструкция</b><pre>{item.payload.instructions}</pre><b>Черновой текст</b><pre>{item.payload.draft || "— baseline без чернового текста —"}</pre><b>Fidelity / runtime</b><p>{item.payload.fidelity || "Не указано"} · {item.payload.runtimeHash}</p><b>Инструменты</b><pre>{pretty(item.payload.tools)}</pre><b>Тарифный снимок</b><pre>{pretty(item.payload.tariff)}</pre><button type="button" className="cl-button cl-quiet" onClick={(event) => { event.preventDefault(); forkVariant(item); }}>Создать черновик из версии</button></div></details>
                </div>)}</div>}
              <div className="cl-preflight">
                <div><strong>Проверка доступности модели</strong><small>Только metadata, без платной генерации.</small></div>
                <div className="cl-model-list">{(catalog.data?.models ?? []).map((model) => {
                  const result = preflightResults[model.id];
                  const fresh = result?.available && Date.now() - result.checkedAt <= 15 * 60_000;
                  return <button key={model.id} className="cl-model-chip" disabled={preflight.isPending || !status.data?.enabled} onClick={() => preflight.mutate({ model: model.id }, { onSuccess: (response: any) => {
                    setPreflightResults((old) => ({ ...old, [model.id]: { available: !!response.available, checkedAt: Date.now(), note: response.note ?? "" } }));
                    setNotice(response.available ? `Preflight: метаданные ${model.id} доступны. Совместимость генерации/tools и тариф не проверяются.` : `Preflight: ${model.id} недоступна.`);
                  } })}>{model.id}<i className={fresh ? "configured" : ""} /> <span>{fresh ? "preflight пройден" : model.configured ? "настроена · проверить" : "не настроена"}</span></button>;
                })}</div>
                {modelsToPreflight.length > 0 && <div className="cl-preflight-results">{modelsToPreflight.map((model) => <p key={model}><b>{model}</b> · {preflightResults[model]?.note || "preflight не выполнялся в этой сессии"} {preflightResults[model] && ` · ${dateLabel(new Date(preflightResults[model].checkedAt).toISOString())}`}</p>)}</div>}
              </div>
            </Panel>
          </div>
        </section>

        {selectedVariants.some((v) => v.payload.promptKind === "draft") && <Panel className="cl-diff-panel">
          <div className="cl-panel-heading"><div><div className="cl-overline">ОБЯЗАТЕЛЬНЫЙ ПРОСМОТР</div><h2>Baseline и выбранный черновик</h2></div><span className="cl-badge warning">production не меняется</span></div>
          {selectedVariants.filter((v) => v.payload.promptKind === "draft").map((draft) => {
            const baseline = variants.find((v) => v.payload.promptKind === "baseline" && v.payload.track === draft.payload.track);
            return <div className="cl-diff-stack" key={draft.id}>
              <div className="cl-diff"><div><strong>Точный baseline prompt · {baseline?.payload.name ?? "не найден"}</strong><pre>{baseline?.payload.instructions ?? "В каталоге нет baseline этой дорожки."}</pre></div><div><strong>Точный prompt кандидата · {draft.payload.name}</strong><pre>{draft.payload.instructions}</pre></div></div>
              <details className="cl-draft-source"><summary>Текст изменяемого черновика</summary><pre>{draft.payload.draft || "Черновик пуст; используется инструкция по умолчанию."}</pre></details>
            </div>;
          })}
          <label className="cl-check-line"><input type="checkbox" checked={promptReviewed} onChange={(e) => { setPromptReviewed(e.target.checked); setQuote(null); }} /> Я просмотрел(а) обе инструкции и разницу; это не меняет боевой промпт.</label>
        </Panel>}

        <div className="cl-run-grid">
          <Panel className="cl-selection-panel">
            <div className="cl-panel-heading"><div><div className="cl-overline">03 / ОДИНАКОВЫЕ ВХОДЫ</div><h2>Состав проверки</h2></div><span className="cl-step-count">{selection.caseIds.length} кейс · {selection.variantIds.length} варианта</span></div>
            <p>Отметьте готовые кейсы и варианты. QA-судья независимый, не оценивает сам себя.</p>
            <label className="cl-field-label" htmlFor="judge-select">Модель-судья <span>необязательно</span></label>
            <select id="judge-select" value={judgeId} onChange={(e) => { setJudgeId(e.target.value); setQuote(null); }}><option value="">Без модели-судьи</option>{variants.filter((v) => !variantSelection.includes(v.id)).map((v) => <option value={v.id} key={v.id}>{v.payload.name} · {v.payload.model}</option>)}</select>
            <div className="cl-selection-summary"><span>Кейсы</span><b>{selectedCases.length} / 10</b><span>Варианты</span><b>{selectedVariants.length} / 4</b></div>
            <div className="cl-budget"><strong>Сначала расчёт</strong><p>Цены и входной контекст фиксируются в снимке. Сумма — оценка API; неизвестный расход нельзя считать нулём.</p>
              <button className="cl-button cl-primary" disabled={!status.data?.enabled || !selection.caseIds.length || !selection.variantIds.length || candidateTracks.size > 1 || judgeConflicts || quoteMutation.isPending} onClick={() => void runQuote()}>{quoteMutation.isPending ? "Считаем…" : "Оценить стоимость"}</button>
              {candidateTracks.size > 1 && <small className="cl-inline-warning">Выберите одну дорожку сравнения: text или agata-text.</small>}
              {judgeConflicts && <small className="cl-inline-warning">Судья должен быть другой моделью, чем каждый кандидат.</small>}
              {!tariffReady && <small className="cl-inline-warning">Оценка ниже использует сохранённые устаревшие тарифы и не годится для платного решения. Для старта нужны новые версии вариантов/судьи с подтверждёнными тарифами.</small>}
              {quoteMutation.isError && <ErrorNote text={quoteMutation.error.message} />}
              {quote && quoteFor === selectionKey && <div className="cl-quote"><div><span>Оценка</span><b>{money(quote.estimatedMicros)}</b></div><div><span>Потолок</span><b>{money(quote.capMicros)}</b></div><p>{quote.rounds} раунд(а) · {quote.fits ? "в пределах лимита" : "не помещается в лимит"}</p>{quote.notes?.map((line) => <small key={line}>{line}</small>)}</div>}
            </div>
            <div className="cl-consents">
              <label className="cl-check-line"><input type="checkbox" checked={paidConsent} onChange={(e) => setPaidConsent(e.target.checked)} /> Я понимаю оценку и отдельно разрешаю возможные расходы.</label>
              {!selectedVariants.some((item) => item.payload.promptKind === "draft") && <label className="cl-check-line"><input type="checkbox" checked={promptReviewed} onChange={(e) => { setPromptReviewed(e.target.checked); setQuote(null); }} /> Я просмотрел(а) инструкции и снимок выбранных вариантов перед стартом.</label>}
              <button className="cl-button cl-start" disabled={!status.data?.paidEnabled || !status.data?.enabled || !quote || quoteFor !== selectionKey || !quote.fits || !paidConsent || !promptReviewed || !preflightReady || !tariffReady || start.isPending} onClick={() => void beginPaidRun()}>
                {start.isPending ? "Создаём…" : status.data?.paidEnabled ? "Запустить платное сравнение" : "Платные запуски выключены"}
              </button>
              {!tariffReady && <small className="cl-inline-warning">Перед платным стартом создайте новые версии выбранных вариантов/судьи с подтверждёнными тарифами не старше 7 дней. Seed-тарифы устарели.</small>}
              {!preflightReady && status.data?.paidEnabled && <small className="cl-inline-warning">Сначала выполните preflight для всех моделей в наборе и независимого судьи; результат действует 15 минут.</small>}
              <small>{!status.data?.paidEnabled ? "Флаг paidEnabled = OFF. Запуск заблокирован серверной конфигурацией." : "Никаких автоматических повторов или переключения production."}</small>
            </div>
          </Panel>
          <Panel className="cl-history-panel">
            <div className="cl-panel-heading"><div><div className="cl-overline">04 / СОХРАНЁННЫЕ РЕЗУЛЬТАТЫ</div><h2>История</h2></div><button className="cl-icon-button" aria-label="Обновить историю" onClick={() => void runs.refetch()}><RefreshCw size={16} /></button></div>
            {runs.isError && <ErrorNote text={runs.error.message} />}
            {runs.isLoading ? <div className="cl-skeleton" /> : !runs.data?.runs.length ? <div className="cl-empty compact"><div className="cl-empty-mark">—</div><b>Запусков пока нет</b><p>Здесь появятся только результаты сервера.</p></div> :
              <div className="cl-history">{runs.data.runs.map((item) => <button key={item.id} className="cl-history-row" onClick={() => void loadRun(item.id)}>
                <span className={`cl-run-dot ${item.status === "completed" ? "complete" : item.status === "failed" ? "failed" : ""}`} />
                <span className="cl-history-main"><b>{item.payload?.selection?.caseIds?.length ?? 0} кейс · {item.payload?.selection?.variantIds?.length ?? 0} варианта</b><small>{dateLabel(item.created_at)} · {item.status}</small></span><span className="cl-history-cost">{money(item.spent_micros)}<small>расход</small></span>
              </button>)}</div>}
          </Panel>
        </div>
      </>}

      {(showCaseEditor || showVariantEditor) && <div className="cl-modal-backdrop" role="presentation" onMouseDown={(e) => { if (e.target === e.currentTarget) { setShowCaseEditor(false); setShowVariantEditor(false); } }}>
        <section ref={dialogRef} className="cl-modal" role="dialog" aria-modal="true" aria-labelledby="editor-title" aria-describedby="editor-description" tabIndex={-1}>
          <header><div><div className="cl-overline">КОНТРОЛЬ СХЕМЫ</div><h2 id="editor-title">{showCaseEditor ? editingCase ? "Новая версия кейса" : "Создать кейс" : "Создать вариант"}</h2><p id="editor-description">{showCaseEditor ? "JSON соответствует схеме API. Сохранение создаёт неизменяемую версию." : "Укажите точные метаданные модели и черновой текст инструкции."}</p></div><button className="cl-icon-button" aria-label="Закрыть редактор" onClick={() => { setShowCaseEditor(false); setShowVariantEditor(false); }}>×</button></header>
          {showCaseEditor && <div className="cl-helper"><b>Кейс — источник истины</b><span>{caseForEditor ? `Редактирование версии ${caseForEditor.version} создаст следующую версию.` : "Нет исходных материалов? Оставьте draft; private-контент не выдумывайте."}</span></div>}
          {showVariantEditor && <div className="cl-helper"><b>Новый immutable-снимок</b><span>Сохранение не вызывает модель. Тарифы seed 1970 года нельзя запускать: задайте проверенный источник и дату не старше 7 дней. Baseline разрешён только для gpt-6-sol и maxOutputTokens 6000. Google tools пока заблокированы.</span></div>}
          <textarea ref={editorRef} className="cl-json-editor" spellCheck={false} value={showCaseEditor ? caseJson : variantJson} onChange={(e) => showCaseEditor ? setCaseJson(e.target.value) : setVariantJson(e.target.value)} aria-label="JSON документа" />
          {jsonError && <ErrorNote text={jsonError} />}
          <footer><button className="cl-button cl-quiet" onClick={() => { setShowCaseEditor(false); setShowVariantEditor(false); }}>Отмена</button><button className="cl-button cl-primary" disabled={saveCase.isPending || saveVariant.isPending} onClick={() => void (showCaseEditor ? saveCaseJson() : saveVariantJson())}>{saveCase.isPending || saveVariant.isPending ? "Сохраняем…" : "Сохранить версию"}</button></footer>
        </section>
      </div>}
      <footer className="cl-page-footer"><span>TalkHint · owner-private lab</span><span>«Предложить к выпуску» записывает proposedForRelease=true; это не Publish и не меняет production.</span></footer>
    </div>
  </main>;
}

export function RunView(props: {
  run: any; cases: any[]; variants: any[]; judge: any; turns: any[]; evaluations: any[]; reviews: any[]; charges: any[];
  activeCase: number; setActiveCase: (index: number) => void; activeStep: number; setActiveStep: (step: number) => void; activeVariant: number; setActiveVariant: (index: number) => void;
  chosenTurn: any; stepTurns: any[]; isPortrait: boolean; onCopy: (text: string) => void; onDownload: () => void;
  onStop: () => void; stopping: boolean; reviewVerdict: "accept" | "reject" | "dispute"; setReviewVerdict: (value: "accept" | "reject" | "dispute") => void;
  reviewNote: string; setReviewNote: (value: string) => void; onReview: () => void; reviewing: boolean; reviewError?: string; stopError?: string;
}) {
  const { run, cases, variants, judge, turns, evaluations, reviews, charges, activeCase, setActiveCase, activeStep, setActiveStep, activeVariant, setActiveVariant, chosenTurn, stepTurns, isPortrait, onCopy, onDownload, onStop, stopping, reviewVerdict, setReviewVerdict, reviewNote, setReviewNote, onReview, reviewing, reviewError, stopError } = props;
  const currentCase = cases[activeCase];
  const allSteps = Math.max(1, currentCase?.steps?.length ?? 0);
  const userPrompt = currentCase?.steps?.[activeStep]?.user ?? "Вопрос не найден в снимке кейса.";
  const checks = chosenTurn?.checks ?? [];
  const currentVariant = variants[activeVariant];
  const currentEvaluation = evaluations.find((entry: any) => {
    const payload = entry.payload ?? entry;
    return payload.turnId === chosenTurn?.id;
  });
  const candidateTurns = turns.filter((entry: any) => (entry.payload ?? entry).variantId === currentVariant?.id);
  const expectedTurnCount = cases.reduce((count: number, item: any) => count + (item.steps?.length ?? 0), 0);
  const evaluationByTurn = new Map(evaluations.map((entry: any) => {
    const payload = entry.payload ?? entry;
    return [payload.turnId, payload];
  }));
  const acceptanceReady = run.status === "completed" && !!judge && candidateTurns.length === expectedTurnCount && expectedTurnCount > 0 &&
    candidateTurns.every((entry: any) => {
      const payload = entry.payload ?? entry;
      const evaluation = evaluationByTurn.get(entry.id);
      return Array.isArray(payload.checks) && payload.checks.length > 0 && payload.checks.every((check: any) => check.verdict !== "fail") &&
        evaluation?.verdict === "pass" && evaluation?.independent === true;
    });
  const reviewable = !["queued", "running", "stopping"].includes(run.status);
  const qaVerdict = currentEvaluation?.payload?.verdict ?? currentEvaluation?.verdict;
  return <div className="cl-run-view">
    <Panel className="cl-run-summary">
      <div className="cl-panel-heading"><div><div className="cl-overline">ЗАПУСК / {shortHash(run.hash)}</div><h2>{run.status} <span className="cl-status-inline">{run.id}</span></h2></div><div className="cl-actions"><button className="cl-button cl-quiet" onClick={onDownload}><Download size={15} /> Скачать JSON</button>{["queued", "running", "working"].includes(run.status) && <button className="cl-button cl-danger" disabled={stopping} onClick={onStop}>{stopping ? "Останавливаем…" : "Остановить"}</button>}</div></div>
      <div className="cl-metrics"><div><small>Создан</small><b>{dateLabel(run.created_at)}</b></div><div><small>Потрачено</small><b>{money(run.spent_micros)}</b></div><div><small>Резерв</small><b>{money(run.held_micros)}</b></div><div><small>Лимит</small><b>{money(run.budget_micros)}</b></div><div><small>Прогресс</small><b>{run.payload?.progress ? textValue(run.payload.progress) : "—"}</b></div></div>
      <div className="cl-run-context"><span>Независимый судья: <b>{judge?.name ?? judge?.model ?? "не выбран"}</b></span><span>Фактический прогресс: {run.payload?.progress ? textValue(run.payload.progress) : "ожидание"}</span></div>
      {run.payload?.error && <ErrorNote text={typeof run.payload.error === "string" ? run.payload.error : pretty(run.payload.error)} />}
      {stopError && <ErrorNote text={stopError} />}
    </Panel>
    <Panel className="cl-dialog-panel">
      <div className="cl-panel-heading"><div><div className="cl-overline">ОДИНАКОВЫЙ ШАГ</div><h2>Сравнение ответов</h2></div><div className="cl-step-switch"><button disabled={activeStep <= 0} onClick={() => setActiveStep(activeStep - 1)}>←</button><span>Шаг {activeStep + 1} / {allSteps}</span><button disabled={activeStep >= allSteps - 1} onClick={() => setActiveStep(activeStep + 1)}>→</button></div></div>
      {cases.length > 1 && <div className="cl-case-switch" role="tablist" aria-label="Кейсы запуска">{cases.map((item, index) => <button key={item.id ?? index} role="tab" aria-selected={activeCase === index} onClick={() => setActiveCase(index)}>{item.name ?? `Кейс ${index + 1}`}<small>v{item.version ?? "—"}</small></button>)}</div>}
      <div className="cl-user-prompt"><span>ПОЛЬЗОВАТЕЛЬ</span><p>{userPrompt}</p></div>
      {isPortrait && variants.length > 1 && <div className="cl-ab-switch" role="tablist">{variants.map((v, i) => <button key={i} role="tab" aria-selected={i === activeVariant} onClick={() => setActiveVariant(i)}>{String.fromCharCode(65 + i)} <span>{v.name}</span></button>)}</div>}
      <div className={`cl-answer-grid ${isPortrait ? "portrait" : "landscape"}`}>
        {(isPortrait ? [variants[activeVariant]].filter(Boolean) : variants).map((variant, index) => {
          const turn = stepTurns.find((item: any) => item.variantId === variant.id);
          const payload = turn;
          const call = (payload?.tools ?? []).length;
          const usage = sumUsage(payload?.usage);
          return <article className={`cl-answer ${index === activeVariant ? "active" : ""}`} key={(variant as any).id ?? index}>
            <header><span className="cl-letter">{String.fromCharCode(65 + (isPortrait ? activeVariant : index))}</span><div><b>{variant.name}</b><small>{variant.model} · {variant.track} · hash {shortHash(versionHash(variant))}</small></div><button className="cl-icon-button" aria-label="Скопировать ответ" disabled={!payload?.text} onClick={() => onCopy(payload.text)}><Copy size={15} /></button></header>
            {payload?.text ? <p className="cl-answer-text">{payload.text}</p> : <div className="cl-no-answer">{turn?.state === "error" ? "Ответ завершился ошибкой." : "Ответа на этом шаге пока нет."}</div>}
            <div className="cl-answer-meta"><span>{payload?.latencyMs ?? "—"} мс</span><span>{payload?.usage ? `${usage.input} → ${usage.output} токенов` : "? → ? токенов"}</span><span>{call} вызов(а) инструмента</span></div>
            {payload?.error && <ErrorNote text={typeof payload.error === "string" ? payload.error : pretty(payload.error)} />}
          </article>;
        })}
      </div>
      <div className="cl-checks">
        <div className="cl-list-heading"><div><h3>Проверки ответа</h3><span>кодовые факты и QA отдельно</span></div><span className="cl-badge muted">{checks.length} проверок</span></div>
        {checks.length ? <div className="cl-check-grid">{checks.map((check: any, i: number) => <div key={i} className={`cl-check-result ${check.verdict === "pass" ? "pass" : check.verdict === "fail" ? "fail" : "unknown"}`}><b>{check.name ?? check.id ?? `Проверка ${i + 1}`}</b><span>{check.verdict ?? "unknown"}</span><small>{textValue(check.detail ?? check.reason ?? check.message)}</small></div>)}</div> : <div className="cl-not-evaluated">Проверки для этого хода не сохранены. Отсутствующий результат не считается pass.</div>}
        {currentEvaluation && <div className={`cl-qa-summary ${qaVerdict === "pass" ? "pass" : qaVerdict === "fail" ? "fail" : "unknown"}`}><b>Независимая QA · {currentEvaluation.payload?.judgeModel ?? currentEvaluation.judgeModel ?? judge?.model ?? "судья"}</b><span>{qaVerdict ?? "unknown"}</span>{(currentEvaluation.payload?.error ?? currentEvaluation.error) && <small>{textValue(currentEvaluation.payload?.error ?? currentEvaluation.error)}</small>}</div>}
        {currentEvaluation && <JsonBox title="Сырой ответ судьи и чек-лист" value={currentEvaluation.payload ?? currentEvaluation} />}
      </div>
    </Panel>
    <div className="cl-run-lower">
      <Panel><div className="cl-panel-heading"><div><div className="cl-overline">ДЕЙСТВИЯ ПЕСОЧНИЦЫ</div><h2>Receipts и расходы</h2></div></div>
        {turns.length ? <div className="cl-receipts">{turns.map((item: any, i: number) => { const p = item.payload ?? item; return <details key={item.id ?? i}><summary>Кейс {shortHash(p.caseId)} · шаг {Number(p.step) + 1} · {p.tools?.length ?? 0} вызов(а) · состояние {briefValue(p.state) || "unknown"}</summary><pre>{pretty({ tools: p.tools, requestIds: p.requestIds, usage: p.usage, latencyMs: p.latencyMs, error: p.error })}</pre></details>; })}</div> : <div className="cl-not-evaluated">Нет сохранённых ходов.</div>}
        <h3 className="cl-subhead">Платёжные записи</h3>{charges.length ? charges.map((item: any, i: number) => <div className="cl-charge" key={item.id ?? i}><b>{money(item.amount_micros)}</b><span>{item.status}</span><small>{pretty(item.payload)}</small></div>) : <div className="cl-not-evaluated">Платёжных записей нет.</div>}
      </Panel>
      <Panel><div className="cl-panel-heading"><div><div className="cl-overline">РЕШЕНИЕ ВЛАДЕЛЬЦА</div><h2>Оценить вариант</h2></div></div>
        <p className="cl-small-copy">«Принять» фиксирует proposed for release в журнале версии. Это предложение к выпуску, не Publish и не изменение production. Для приёмки нужны completed, нет code-check fail и независимая QA pass на каждом ходе.</p>
        <label className="cl-field-label" htmlFor="review-variant">Версия</label><select id="review-variant" value={activeVariant} onChange={(e) => setActiveVariant(Number(e.target.value))}>{variants.map((v, i) => <option key={i} value={i}>{v.name} · {shortHash((v as any).hash)}</option>)}</select>
        <div className="cl-verdicts">{(["accept", "reject", "dispute"] as const).map((v) => <button key={v} className={reviewVerdict === v ? "chosen" : ""} onClick={() => setReviewVerdict(v)}>{v === "accept" ? "Предложить к выпуску" : v === "reject" ? "Отклонить" : "Оспорить QA"}</button>)}</div>
        {!reviewable && <div className="cl-inline-warning">Оценка владельца доступна после остановки или завершения запуска.</div>}
        {reviewVerdict === "accept" && !acceptanceReady && <div className="cl-inline-warning">Пока нельзя предложить к выпуску: требуется полный completed run, независимый судья и passing QA каждого хода без code-check fail.</div>}
        <label className="cl-field-label" htmlFor="review-note">Обоснование обязательно</label>
        <textarea id="review-note" required className="cl-review-note" value={reviewNote} onChange={(e) => setReviewNote(e.target.value)} placeholder="Напишите, почему вы принимаете, отклоняете или оспариваете QA." />
        {reviewError && <ErrorNote text={reviewError} />}
        <button className="cl-button cl-primary cl-full" disabled={!reviewable || !variants.length || !versionHash(currentVariant) || !reviewNote.trim() || (reviewVerdict === "accept" && !acceptanceReady) || reviewing} onClick={onReview}>{reviewing ? "Сохраняем…" : reviewVerdict === "accept" ? "Зафиксировать предложение к выпуску" : "Сохранить оценку"}</button>
        {!versionHash(currentVariant) && <small className="cl-inline-warning">В снимке нет hash варианта — решение нельзя надёжно привязать.</small>}
        {reviews.length > 0 && <div className="cl-review-log"><b>Решения владельца</b>{reviews.map((item: any, i: number) => { const saved = item.payload ?? item; return <div key={item.id ?? i}><p>{saved.verdict} · {shortHash(saved.variantHash)} · {saved.role ?? "роль не указана"}</p><small>{saved.proposedForRelease ? "предложено к выпуску" : "не предложено"} · productionChanged: {String(saved.productionChanged)}</small><JsonBox title="Заметка и доказательство версии" value={{ note: saved.note, evidenceHash: saved.evidenceHash }} /></div>; })}</div>}
      </Panel>
    </div>
    <Panel><div className="cl-panel-heading"><div><div className="cl-overline">ПОЛНЫЙ СЛЕД</div><h2>Данные запуска</h2></div></div><div className="cl-json-columns"><JsonBox title="Снимок кейсов, вариантов и судьи" value={run.payload?.snapshot} /><JsonBox title="Отбор и ограничения" value={run.payload?.selection} /><JsonBox title="События, QA и неизвестные" value={{ error: run.payload?.error, progress: run.payload?.progress, evaluations, charges }} /></div></Panel>
  </div>;
}
