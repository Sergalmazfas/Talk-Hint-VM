import { createHash } from "node:crypto";
import { countBracketGaps } from "../hintUsage";

const array = (v: any): any[] => Array.isArray(v) ? v : [];
const num = (v: any): number | null => typeof v === "number" && Number.isFinite(v) && v >= 0 ? v : null;
const count = (v: any) => Number.isSafeInteger(v) && v >= 0 ? v as number : null;
export const line = (v: any, fallback = "неизвестно", max = 180): string =>
  typeof v === "string" && v.trim() ? v.replace(/[\r\n\t|]+/g, " ").replace(/\s+/g, " ").trim().slice(0, max) : fallback;
export function chicagoDate(value: any) {
  const d = new Date(value);
  return value != null && Number.isFinite(+d)
    ? new Intl.DateTimeFormat("en-CA", { timeZone: "America/Chicago", year: "numeric", month: "2-digit", day: "2-digit" }).format(d) : null;
}
export const percentile = (samples: number[], p: number) => samples.length
  ? [...samples].sort((a, b) => a - b)[Math.ceil(samples.length * p) - 1] : null;

/** Bounded saved facts only. Never turns ACK into screen display or enables recording. */
export function hintCallFacts(call: any) {
  const m = call.metadata ?? {}, shared = m.hintPipeline === "flux-eager-shared" || Array.isArray(m.liveHint?.hintSnapshots);
  const commonCards = shared ? array(m.liveHint?.hintSnapshots) : [];
  const legacyCards = !shared || m.hintFallback
    ? array(m.hintLatency?.entries).filter(x => x.outcome === "sent") : [];
  const cards = [...commonCards, ...legacyCards];
  const mixed = commonCards.length > 0 && legacyCards.length > 0;
  const ids = Array.from(new Set<string>(cards.map((x, i) => String(x.hintId ?? x.utteranceId ?? i))));
  const cardIds = new Set(ids);
  const provider = m.hintProvider === "katHint" ? "KatHint"
    : m.hintProvider === "liveHint"
      ? m.liveHintModel === "gpt-live-1.1" ? "LiveHint (исторический)" : "RealHint" : "DeepHint";
  const wireProvider = provider === "KatHint" ? "katHint" : provider === "RealHint" ? "liveHint" : "deepHint";
  const katHintFailures = array(m.katHint?.failures).length
    ? array(m.katHint?.failures)
    : array(m.liveHint?.events).filter(e => e.stage === "kathint_failure");
  const katHint = provider === "KatHint" || m.katHint ? {
    hintsGiven: count(m.katHint?.hintsGiven) ?? commonCards.length,
    failuresCount: count(m.katHint?.failuresCount) ?? katHintFailures.length,
    failureReasons: katHintFailures.map((f: any) => line(f?.reason, "unknown", 120)).slice(0, 20),
  } : null;
  const measures = array(m.hintDeviceTiming?.measurements).filter(x => {
    if ((shared && x.contractVersion !== 2) || x.callSid !== call.call_sid || x.provider !== wireProvider) return false;
    const monoOk = typeof x.clockId === "string" && x.clockId.length > 0 &&
      num(x.speechEndMonoMs) !== null && num(x.cardVisibleMonoMs) !== null &&
      Math.abs(x.cardVisibleMonoMs - x.speechEndMonoMs) <= 60_000;
    const renderOk = x.basis === "server_plus_half_ack_plus_phone_render_ms" &&
      typeof x.latencyMs === "number" && Number.isFinite(x.latencyMs) && Math.abs(x.latencyMs) <= 60_000;
    return monoOk || renderOk;
  });
  const first = new Map<string, number>();
  for (const x of measures) {
    const id = String(x.hintId ?? x.utteranceId);
    if (shared && (!cardIds.has(id) || x.visiblePhase !== "first_words")) continue;
    const delta = x.basis === "server_plus_half_ack_plus_phone_render_ms" ? x.latencyMs : x.cardVisibleMonoMs - x.speechEndMonoMs;
    if (!first.has(id)) first.set(id, delta);
  }
  const ui = array(m.hintUiVisibility?.events).filter(x => x.kind === "hint" && x.utteranceId != null);
  const commonVisible = new Set(measures.filter(x => cardIds.has(String(x.hintId))).map(x => String(x.hintId))).size;
  const legacyIds = new Set(legacyCards.map(x => String(x.utteranceId)));
  const legacyVisible = new Set([
    ...ui.filter(x => legacyIds.has(String(x.utteranceId))).map(x => String(x.utteranceId)),
    ...measures.filter(x => legacyIds.has(String(x.utteranceId))).map(x => String(x.utteranceId)),
  ]).size;
  const visible = commonVisible + legacyVisible;
  // Separate matchers cannot prove a single chronological use window across fallback.
  const usage = mixed ? null : commonCards.length ? m.liveHint?.hintUsage : m.hintUsage;
  const entries = array(usage?.entries);
  const knownUsage = count(usage?.delivered) === ids.length && entries.length === ids.length;
  const usedVerbatim = knownUsage ? entries.filter(x => (x.status === "verbatim" || x.verdict === "full") &&
    typeof x.matchedOwnerText === "string" && x.matchedOwnerText.trim() && num(x.score) !== null && x.score >= .35).length : null;
  const usedSemantic = knownUsage ? entries.filter(x => (x.status === "semantic" || x.verdict === "partial") &&
    typeof x.matchedOwnerText === "string" && x.matchedOwnerText.trim() && num(x.score) !== null && x.score >= .35).length : null;
  const used = usedVerbatim !== null && usedSemantic !== null ? usedVerbatim + usedSemantic : null;
  const savedBrackets = m.hintBrackets ?? m.liveHint?.hintBrackets;
  const brackets = count(savedBrackets?.hintsWithBrackets) !== null ? {
    totalHints: count(savedBrackets.totalHints) ?? ids.length,
    hintsWithBrackets: savedBrackets.hintsWithBrackets as number,
    totalBracketGaps: count(savedBrackets.totalBracketGaps) ?? 0,
  } : cards.length ? {
    totalHints: cards.length,
    hintsWithBrackets: cards.filter(c => countBracketGaps(c.text) > 0).length,
    totalBracketGaps: cards.reduce((sum, c) => sum + countBracketGaps(c.text), 0),
  } : null;
  const unusedIds = knownUsage ? entries.flatMap((x, i) =>
    x.verdict === "ignored" ? [String(cards[i]?.hintId ?? x.utteranceId)] : []) : [];
  const unknownUsage = !knownUsage || entries.some(x => x.verdict === "unknown" ||
    (["full", "partial"].includes(x.verdict) && (!x.matchedOwnerText || !(x.score >= .35))));
  const charges = Object.values(m.hintVoiceCosts ?? {}) as any[];
  const validCharges = charges.filter(x => count(x.microUsd) !== null);
  const duration = +new Date(call.ended_at) - +new Date(call.started_at);
  return { callId: String(call.call_sid ?? ""), environment: call.environment,
    date: chicagoDate(call.started_at), target: line(m.contactName ?? call.to_number),
    durationMs: num(duration), provider, fallback: !!m.hintFallback, mixed, ids, unusedIds,
    ...(katHint ? { katHint } : {}),
    ...(m.translatorCloneTiming ? { translatorCloneTiming: m.translatorCloneTiming } : {}),
    ...(m.translatorCloneCancelled ? { translatorCloneCancelled: m.translatorCloneCancelled } : {}),
    ...(Array.isArray(m.translatorGuestStatuses) && m.translatorGuestStatuses.length
      ? { translatorGuestStatuses: m.translatorGuestStatuses } : {}),
    total: ids.length || (shared || m.hintLatency ? 0 : null),
    // Missing client evidence is unknown, not proof of zero cards on screen.
    shown: visible || null, used, usedVerbatim, usedSemantic, unused: knownUsage ? unusedIds.length : null,
    brackets,
    percent: used !== null && ids.length > 0 && !unknownUsage ? Math.round(1000 * used / ids.length) / 10 : null,
    latencySamples: Array.from(first.values()).slice(0, 200),
    costUsd: validCharges.length && validCharges.length === charges.length
      ? validCharges.reduce((n, x) => n + x.microUsd, 0) / 1e6 : null,
    costEstimated: validCharges.some(x => x.estimated === true),
    version: /^[a-f0-9]{7,40}$/.test(m.codeVersion?.commit ?? "") ? m.codeVersion.commit : null,
    goalText: line(m.goalText ?? m.callPlan?.plan?.goal, "цель не сохранена"),
  };
}

export function summarizeHintCall(report: any, facts = report.hint_call_facts) {
  const d = report.deterministic ?? {}, u = d.hint_usage ?? {};
  const legacyUsed = array(u.entries).filter(x => ["full", "partial"].includes(x.verdict) &&
    typeof x.matchedOwnerText === "string" && x.matchedOwnerText.trim() && num(x.score) !== null && x.score >= .35).length;
  const baseFacts = facts ?? { callId: report.call_id ?? "", date: chicagoDate(report.ended_at), target: "собеседнику",
    provider: "неизвестен", durationMs: num(report.duration_ms),
    total: count(d.with_recorded_text), shown: count(d.hints_ui_claimed) || null,
    used: Array.isArray(u.entries) ? legacyUsed : null, unused: count(u.ignored), percent: null,
    latencySamples: [], costUsd: null, costEstimated: false, unusedIds: [], version: null, goalText: "цель не сохранена" };
  const f = { ...baseFacts, total: baseFacts.total ?? count(d.with_recorded_text),
    shown: baseFacts.shown ?? (count(d.hints_ui_claimed) || null) };
  const reasons: Record<string, number> = { late: 0, off_topic: 0, long: 0, wrong_fact: 0, unclear: 0 };
  const review = report.recording_review;
  // A model's text finding alone is NOT a review of a recording.
  const verified = report.qa_status === "QA: принято" && review?.verification === "team_recording_reviewed" &&
    review?.callId === f.callId && typeof review?.recordingReference === "string" &&
    review.recordingReference.trim() && review.participantConsentVerified === true &&
    typeof review.reviewer === "string" && review.reviewer.trim();
  const reviewed = new Set<string>();
  for (const id of f.unusedIds ?? []) {
    if (reviewed.has(id)) continue;
    reviewed.add(id);
    const rows = verified ? array(review.rows).filter(x => String(x.hintId) === id &&
      num(x.startMs) !== null && num(x.endMs) !== null && x.endMs > x.startMs &&
      typeof x.evidence === "string" && x.evidence.trim()) : [];
    const reason = rows.length === 1 && Object.hasOwn(reasons, rows[0].reason) ? rows[0].reason : "unclear";
    reasons[reason]++;
  }
  if (count(f.unused) !== null) reasons.unclear += Math.max(0, f.unused - reviewed.size);
  const goal = report.goal_review;
  const goalVerified = report.qa_status === "QA: принято" && goal?.verification === "independently_verified" &&
    goal.callId === f.callId && typeof goal.evidence === "string" && goal.evidence.trim() &&
    typeof goal.achieved === "boolean";
  const proposals = array(report.letter?.proposals_ru).filter(x => typeof x === "string" && x.trim())
    .slice(0, 2).map(x => line(x, "", 200));
  const samples = array(f.latencySamples).filter(x => typeof x === "number" && Number.isFinite(x) && Math.abs(x) <= 60_000);
  return { ...f, version: 1, codeVersion: f.version ?? null,
    durationMs: num(f.durationMs), costUsd: num(f.costUsd),
    percent: num(f.percent) !== null && f.percent <= 100 ? f.percent : null,
    date: typeof f.date === "string" && /^\d{4}-\d{2}-\d{2}$/.test(f.date) ? f.date : null,
    provider: ["DeepHint", "RealHint", "KatHint", "LiveHint (исторический)"].includes(f.provider) ? f.provider : "неизвестен",
    id: createHash("sha256").update(`${report.environment ?? "unknown"}:${f.callId}`).digest("hex").slice(0, 24),
    environment: ["production", "development"].includes(report.environment) ? report.environment : "unknown",
    latencySamples: samples, p50: percentile(samples, .5), p95: percentile(samples, .95), reasons,
    goal: goalVerified ? goal.achieved ? "достигнута" : "нет" : "неясно",
    goalDetail: line(goalVerified ? goal.summary ?? goal.evidence : f.goalText),
    proposals: proposals.length ? proposals : [
      ...(samples.length ? [] : ["Добавить телефонные отметки конца реплики и первого показа карточки."]),
      ...(verified ? [] : ["Проверить неиспользованные карточки по записи с подтверждённым согласием."]),
      "Сравнить DeepHint и RealHint по показу и совпадению с речью владельца.",
    ].slice(0, 2),
    qa: report.execution === "analysis_not_completed"
      ? "Разбор не завершён, независимая проверка не выполнена; НЕ ПРОВЕРЕНО QA"
      : line(report.qa_status, "QA не проверено"),
    qaIssue: report.qa_status === "QA: расхождения не устранены"
      ? line(array(report.qa_issues).filter(x => typeof x === "string").join("; "), "подробности в частном отчёте", 180) : null,
    synthetic: report.synthetic === true,
    // Only observed, bounded records. Never silently claim complete call coverage.
    complete: false,
  };
}

export function formatTranslatorCloneTimingLine(timing: any): string | null {
  const byProvider = timing?.byProvider;
  if (!byProvider || typeof byProvider !== "object") return null;
  const sec = (x: any) => typeof x === "number" && Number.isFinite(x) ? (x / 1000).toFixed(2) + "с" : "—";
  const parts: string[] = [];
  for (const [key, label] of [["elevenlabs", "ElevenLabs"], ["cartesia", "Cartesia"]] as const) {
    const p = byProvider[key];
    if (!p || !Number.isSafeInteger(p.count) || p.count <= 0) continue;
    if (typeof p.speechToFirstPacketP50Ms === "number") {
      const gapSuffix = typeof p.gapsOver40MsTotal === "number"
        ? `, паузы >40мс: ${p.gapsOver40MsTotal} (макс p95 ${p.maxPacketGapP95Ms ?? 0}мс)`
        : "";
      parts.push(
        `${label} (${p.count} фраз, поток от конца речи): текст p50 ${sec(p.speechToFirstDeltaP50Ms)} / p95 ${sec(p.speechToFirstDeltaP95Ms)}, 1-й байт p50 ${sec(p.speechToFirstByteP50Ms)} / p95 ${sec(p.speechToFirstByteP95Ms)}, в Twilio p50 ${sec(p.speechToFirstPacketP50Ms)} / p95 ${sec(p.speechToFirstPacketP95Ms)}${gapSuffix}`,
      );
    } else {
      const gapSuffix = typeof p.gapsOver40MsTotal === "number"
        ? `, паузы >40мс: ${p.gapsOver40MsTotal} (макс p95 ${p.maxPacketGapP95Ms ?? 0}мс)`
        : "";
      parts.push(`${label} (${p.count} фраз): 1-й байт p50 ${sec(p.firstByteP50Ms)} / p95 ${sec(p.firstByteP95Ms)}, в Twilio p50 ${sec(p.firstPacketP50Ms)} / p95 ${sec(p.firstPacketP95Ms)}${gapSuffix}`);
    }
  }
  return parts.length ? `Клон переводчика: ${parts.join("; ")}.` : null;
}

export function formatTranslatorCloneCancelledLine(cancelled: any): string | null {
  const total = typeof cancelled?.total === "number" && Number.isSafeInteger(cancelled.total) ? cancelled.total : null;
  if (total === null || total <= 0) return null;
  const duringPlayback = typeof cancelled?.duringPlayback === "number" && Number.isSafeInteger(cancelled.duringPlayback)
    ? cancelled.duringPlayback : 0;
  return `Отменено фраз клона: ${total} (во время озвучки: ${duringPlayback}).`;
}

const GUEST_STATUS_LABELS: Record<string, string> = {
  dialing: "набираю",
  ringing: "идут гудки",
  answered: "ответил",
  busy: "занято",
  no_answer: "не ответил",
  ended: "сброс",
};

export function formatTranslatorGuestStatusesLine(statuses: any): string | null {
  if (!Array.isArray(statuses) || !statuses.length) return null;
  const firstAt = typeof statuses[0]?.at === "number" && Number.isFinite(statuses[0].at) ? statuses[0].at : null;
  const parts = statuses
    .filter((entry) => entry && typeof entry.status === "string")
    .map((entry) => {
      const label = GUEST_STATUS_LABELS[entry.status] || String(entry.status);
      if (firstAt !== null && typeof entry.at === "number" && Number.isFinite(entry.at)) {
        const deltaSec = Math.max(0, (entry.at - firstAt) / 1000).toFixed(1);
        return `${label} (+${deltaSec}с)`;
      }
      return label;
    });
  return parts.length ? `Статусы собеседника: ${parts.join(" → ")}.` : null;
}

export function renderHintSummary(report: any, privateReportUrl?: string) {
  const s = summarizeHintCall(report), n = (x: any) => count(x) === null ? "неясно" : String(x);
  const seconds = (x: number | null) => x === null ? "не измерено" : (x / 1000).toFixed(2) + "с";
  const katHintLine = s.katHint
    ? `KatHint: подсказок ${s.katHint.hintsGiven}, сбоев ${s.katHint.failuresCount}${s.katHint.failureReasons?.length ? ` (${s.katHint.failureReasons.slice(0, 5).join("; ")})` : ""}.`
    : null;
  const cloneTiming = report?.translator_clone_timing ?? report?.hint_call_facts?.translatorCloneTiming;
  const cloneTimingLine = formatTranslatorCloneTimingLine(cloneTiming);
  const cloneCancelledLine = formatTranslatorCloneCancelledLine(
    report?.translator_clone_cancelled ?? report?.hint_call_facts?.translatorCloneCancelled ?? cloneTiming?.cancelled,
  );
  const guestStatusesLine = formatTranslatorGuestStatusesLine(
    report?.translator_guest_statuses ?? report?.hint_call_facts?.translatorGuestStatuses,
  );
  const usageBreakdown = count(s.usedVerbatim) !== null && count(s.usedSemantic) !== null && count(s.unused) !== null
    ? `Использовано: дословно ${s.usedVerbatim}, по смыслу ${s.usedSemantic}, не использована ${s.unused} (всего ${n(s.total)} → показано ${n(s.shown)} → использовано ${n(s.used)} (${s.percent === null ? "неясно" : s.percent + "%"})).`
    : `Подсказок: ${n(s.total)} → показано ${n(s.shown)} → использовано ${n(s.used)} (${s.percent === null ? "неясно" : s.percent + "%"}).`;
  const bracketsLine = s.brackets
    ? `Скобки: подсказок со скобками ${s.brackets.hintsWithBrackets} из ${s.brackets.totalHints} (всего пропусков в [...] — ${s.brackets.totalBracketGaps}).`
    : "Скобки: нет данных.";
  const body = [
    `Звонок: ${line(s.target)}, ${s.date ?? "дата неизвестна"}, ${s.durationMs === null ? "длительность неизвестна" : (s.durationMs / 60000).toFixed(1) + "мин"}, подсказчик ${s.provider}${s.fallback ? " → прежний DeepHint" : ""}.`,
    ...(katHintLine ? [katHintLine] : []),
    ...(guestStatusesLine ? [guestStatusesLine] : []),
    ...(cloneTimingLine ? [cloneTimingLine] : []),
    ...(cloneCancelledLine ? [cloneCancelledLine] : []),
    usageBreakdown,
    `До экрана iPhone: p50 ${seconds(s.p50)}, p95 ${seconds(s.p95)} (сервер + доставка + отрисовка; замеров ${s.latencySamples.length}).`,
    bracketsLine,
    `Неиспользованные: ${n(s.unused)} — опоздала ${s.reasons.late}, не по теме ${s.reasons.off_topic}, длинная ${s.reasons.long}, неверный факт ${s.reasons.wrong_fact}, неясно ${s.unused === null ? "неясно" : s.reasons.unclear}.`,
    `Цель звонка: ${s.goal} — ${s.goalDetail}.`,
    `Стоимость: ${s.costUsd === null ? "неизвестна" : "$" + s.costUsd.toFixed(4) + (s.costEstimated ? " (оценка)" : "")} — учтённые Hint-запросы, не весь счёт звонка.`,
    `Предложение команды: ${s.proposals.join("; ")}`,
    `${s.synthetic ? "СИНТЕТИЧЕСКИЙ ПРИМЕР. " : ""}Данные: использовано = совпадение с речью владельца; «прочитал» напрямую не измеряется; журнал может быть неполным; показ — iPhone.${s.mixed ? " Смешанный fallback: использование не подтверждено." : ""} ${s.qa}.${s.qaIssue ? " " + s.qaIssue : ""}`,
    ...(privateReportUrl ? [`Полный разбор: ${privateReportUrl} (вход владельца).`] : []),
  ].join("\n");
  return { subject: `${s.synthetic ? "ТЕСТ · " : ""}Hint · ${s.date ?? "дата неизвестна"} · ${s.provider} · сводка звонка`, body };
}
