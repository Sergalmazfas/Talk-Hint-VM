import React, { useCallback, useEffect, useMemo, useState } from "react";
import { AlertTriangle, Check, CircleAlert, Download, FileCheck2, Headphones, RefreshCw, ShieldCheck, SlidersHorizontal } from "lucide-react";
import "./agata-voice-lab.css";

type Variant = { id: "A" | "B" | string; label?: string; switches?: Record<string, unknown> };
type LabStatus = {
  production?: { commit?: string; sourceHash?: string; agentId?: string; configHash?: string; verifiedAt?: string | null };
  baseline?: { ready?: boolean; issues?: string[] };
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
  const paidEnabled = status?.paidEnabled === true;
  const audibleVerified = status?.measurement?.firstAudible !== undefined && status.measurement.firstAudible !== "not_verified";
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
            <p>Нужны подтверждённый baseline, отдельно утверждённый бюджет и проверяемое измерение первой слышимой реплики. До этого live-сессии не создаются; этот экран не запускает SDK и не обращается к production.</p>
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
                <div className={`al-ready-line ${audibleVerified ? "ready" : ""}`}><CircleAlert size={15} /><div><strong>Первая слышимая реплика</strong><span>{audibleVerified ? `Статус сервера: ${status.measurement?.firstAudible}.` : "Не измерена и не подтверждена."}</span></div></div>
                <div className={`al-ready-line ${recordingEnabled ? "ready" : ""}`}><CircleAlert size={15} /><div><strong>Запись</strong><span>{recordingEnabled ? "Сервер сообщает, что запись включена." : "Не включена; эта страница ничего не записывает."}</span></div></div>
              </div>
              <div className="al-no-results"><Headphones size={17} /><div><strong>Live latency results: нет</strong><p>Не отображаем выдуманные задержки, транскрипты или сессии. Достоверные результаты появятся только после отдельного согласования и завершённой измерительной серии.</p></div></div>
              <div className="al-session-empty">Сессий в ответе сервера: {sessions.length}. Никакие аудиосессии не запускаются автоматически.</div>
              <button className="al-button primary" type="button" disabled={!canStart} title="Недоступно до одобрения baseline, бюджета и измерения первой слышимой реплики">
                Запуск недоступен до одобрения
              </button>
            </div>
          </section>
        </div>

        <section className="al-card al-blockers">
          <div className="al-card-head"><div><span className="al-section-number">05 / БЛОКИРУЮЩИЕ УСЛОВИЯ</span><h2>Что мешает перейти к серии</h2></div><span className="al-stage-tag">{blockers.length} из статуса</span></div>
          {blockers.length ? <ul className="al-blocker-list">{blockers.map((blocker, index) => <li key={`${index}-${blocker}`}><AlertTriangle size={14} />{blocker}</li>)}</ul> : <div className="al-blockers-clear">Сервер не вернул blockers. Это само по себе не подтверждает бюджет, baseline или измерение первой слышимой реплики.</div>}
        </section>

        <footer className="al-footer">
          <p className="al-footer-copy">Это бесплатная подготовка, а не завершённое сравнение. Без ключей, автоматического аудио, записи и вызовов production. Любое последующее платное измерение требует отдельного согласования.</p>
          <button className="al-button" type="button" onClick={() => void downloadReport()} disabled={downloading}><Download size={15} />{downloading ? "Получаем отчёт…" : "Скачать фактический JSON-отчёт"}</button>
        </footer>
        {notice && <p className="al-notice" role="status">{notice}</p>}
      </div>
    </main>
  );
}
