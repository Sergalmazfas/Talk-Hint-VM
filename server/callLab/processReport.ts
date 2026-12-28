/** Mail v4 (per-call decisions), funnel v3. Unknown never means zero/success. */
import { hintMeasurements } from "./measurements";
import { labRelease } from "./policy";
import { productLetterSection } from "./productFollowup";
import { actionReportText } from "../team/actionReports";
import { teamMailHeader, teamMailDetails } from "../../shared/teamReview";
import { renderHintSummary } from "./hintSummary";
import { secretaryLengthLine } from "../../shared/secretaryTurnLengths";
import { secretaryCallFactLines } from "../secretary/callRules";

export function preparationLetterSection(report: any): string {
  const p = report?.preparation;
  if (!p || p.status === "no_valid_plan") return "";
  return `\nПодготовка звонка · P.PREP\nПлан: ${p.planId ?? "неизвестен"} (${p.planHash ?? "нет hash"}).
Вопросов в плане: ${p.expectedQuestions ?? "не измерено"}.
Точных совпадений вопросов: ${p.exactQuestionsObserved ?? "не измерено"}.
Точных совпадений ответов владельца: ${p.exactAnswersObserved ?? "не измерено"}.
Это только текстовые признаки, не процент качества или полезности.
Семантическая проверка: ${p.semanticReview?.status === "lab_qa_reviewed" ? "лаборатория + QA" : "не измерено"}.
${p.semanticReview?.status === "lab_qa_reviewed" ? [
  `По смыслу: покрыто ${p.semanticReview.questionsCovered}/${p.semanticReview.questionsAssessed} оценённых вопросов (${p.semanticReview.questionCoveragePercent ?? "не измерено"}%).`,
  `Готовые ответы: совпало ${p.semanticReview.answersMatched}/${p.semanticReview.preparedAnswersAssessed} (${p.semanticReview.answerMatchPercent ?? "не измерено"}%); частично ${p.semanticReview.partialAnswers}; не оценено ${p.semanticReview.answersUnassessed ?? "неизвестно"}.`,
  ...(p.semanticReview.rows ?? []).map((r: any) => `Вопрос: ${r.guestQuote}; пункт плана: ${r.planIndex === null ? "не был" : r.planIndex + 1}; ответ владельца: ${r.ownerQuote ?? "нет данных"}; ${r.answerMatch}. ${r.explanation}`),
  p.semanticReview.basis, ...(p.semanticReview.limitations ?? []),
].join("\n") : `Причина: ${p.semanticReview?.reason ?? "нет проверенной смысловой оценки"}`}
${(p.limitations ?? []).join("\n")}\n`;
}

export function completeLabReport(report: any, source: unknown, key: string) {
  if (!/^[a-f0-9]{64}$/.test(key)) throw new Error("LAB_BAD_REPORT_KEY");
  const result = { ...report, lab_release: report.lab_release ?? labRelease, deterministic: hintMeasurements(source),
    hint_call_facts: (source as any)?.hint_call_facts ?? report.hint_call_facts ?? null,
    private_report_path: `/api/admin/call-lab/reports/${key}`, mail_form_version: report.mode === "hint" ? 5 : 4 };
  return { ...result, process_plan_fact: processReport(result) };
}

export const processSteps = [
  ["prepare_goal", "Цель задана в Prepare"],
  ["opening_visible", "Первая фраза показана на экране звонка"],
  ["speech_recognized", "Речь собеседника распознана"],
  ["hint_created", "Подсказка создана, где была нужна"],
  ["hint_before_reply", "Подсказка показана до ответа владельца"],
  ["translation_visible", "Русский перевод показан"],
  ["hint_used", "Подсказка использована"],
  ["goal_achieved", "Цель разговора достигнута"],
] as const;

export function processReport(report: any) {
  // Only a separately verified rubric result may supply counts. LLM findings,
  // speech-match and generation counts are not a denominator of need.
  const assessment = report.process_rubric;
  const verified = assessment?.verification === "independently_verified" &&
    typeof assessment?.evidence === "string" && assessment.evidence.trim() &&
    typeof assessment?.rubric_version === "string" && assessment.rubric_version.trim();
  const needed = assessment?.needed_moments;
  const used = assessment?.used_hints;
  const countsValid = verified && Number.isSafeInteger(needed) && needed > 0 &&
    Number.isSafeInteger(used) && used >= 0 && used <= needed;
  const percent = countsValid ? Math.round(1000 * used / needed) / 10 : null;
  const rows = processSteps.map(([id, name]) => ({
    id, name, plan: id === "goal_achieved" ? "да" : "100% применимых случаев",
    fact: id === "hint_used" && countsValid ? `${percent}% (${used}/${needed})` : "?",
    reason: ["opening_visible", "hint_before_reply", "translation_visible"].includes(id)
      ? "нет подтверждённой телеметрии; время ответа/видимости не проверено"
      : id === "speech_recognized" ? "нет проверенного эталона распознавания"
      : id === "hint_used" ? countsValid ? "независимо проверенная рубрика" : "моменты нужности/использование не оценены по проверенной рубрике"
      : id === "prepare_goal" ? "наличие goalText не подтверждает принятие цели в Prepare"
      : id === "hint_created" ? "нет полного оценённого знаменателя нужности"
      : "результат цели не подтверждён",
  }));
  const m = report.deterministic;
  const row = (id: string) => rows.find(r => r.id === id)!;
  if (Number.isSafeInteger(m?.opening_ui_claims) && m.opening_ui_claims > 0)
    Object.assign(row("opening_visible"), { fact: `${m.opening_ui_claims} отметка iPhone`,
      reason: "клиент сообщил показ; не доказательство чтения или произнесения" });
  if (Number.isSafeInteger(m?.with_recorded_text))
    Object.assign(row("hint_created"), { fact: `${m.with_recorded_text} записей с текстом; покрытие ?`,
      reason: "число в сохранённом журнале, не знаменатель нужности" });
  if (Number.isSafeInteger(m?.hints_ui_claimed) && m.hints_ui_claimed > 0)
    row("hint_before_reply").reason = `${m.hints_ui_claimed} отметок показа; сопоставление со временем ответа не подтверждено`;
  if (Number.isSafeInteger(m?.translations_ui_claimed) && m.translations_ui_claimed > 0)
    Object.assign(row("translation_visible"), { fact: `${m.translations_ui_claimed} пар отметок подсказки/перевода`,
      reason: "диагностическое заявление клиента, не проверка чтения или правильности перевода" });
  return {
    version: 3, percent, numerator: countsValid ? used : null, denominator: countsValid ? needed : null,
    formula: "использованные подсказки / моменты, где подсказка была нужна по рубрике × 100%",
    rows, weakLink: report.execution === "analysis_not_completed" ? "AI-разбор не завершён" : "не установлено", goalSeparate: true,
  };
}

export function isEmptyHintReport(report: any): boolean {
  if (!report || typeof report !== "object") return true;
  if (report.mode && report.mode !== "hint") return false;
  if (report.execution === "mode_analysis_not_connected") return false;
  const m = report.deterministic ?? {};
  const f = report.hint_call_facts ?? {};
  const hasDuration = (typeof report.duration_ms === "number" && Number.isFinite(report.duration_ms) && report.duration_ms >= 0)
    || (typeof f.durationMs === "number" && Number.isFinite(f.durationMs) && f.durationMs >= 0);
  const hasCounts = [m.sent, m.recorded_attempts, m.hints_ui_claimed, f.total, f.shown, f.used]
    .some((v) => typeof v === "number" && Number.isFinite(v));
  return !hasDuration && !hasCounts;
}

export function renderProcessLetter(report: any): { subject: string; body: string } {
  // Translator deterministic report must ALWAYS render its own letter and never
  // fall through into the Hint template ("Hint · ? мин · до экрана дошло ? из ?").
  if (
    report.mode === "translator"
    || report.execution === "deterministic_translator_report"
    || report.format === "talkhint.plab.translator-report"
  ) {
    const v = report.code_version;
    const versionLine = v && typeof v === "object"
      ? `Версия кода звонка: ${v.commit ?? "commit неизвестен"}; source ${v.sourceHash ?? "неизвестен"}${v.dirty ? "; рабочая версия с изменениями" : ""}.`
      : "Версия кода звонка: неизвестна (историческая запись без метки).";
    const subject = report.letter?.subject || "Звонок в Translator · разбор";
    const body = report.letter?.body || "Разбор звонка в Translator сформирован.";
    return { subject, body: `${body}\n\n${versionLine}` };
  }
  // All Hint sends, including old queued reports/corrections, use ONE short renderer.
  // Detailed evidence remains available privately; never append it to this email.
  if (report.mode === "hint" || !report.mode) {
    const origin = reportOrigin(report.environment), path = report.private_report_path;
    return renderHintSummary(report, origin && typeof path === "string" &&
      /^\/api\/admin\/call-lab\/reports\/[a-f0-9]+$/.test(path) ? origin + path : undefined);
  }
  if (report.mode === "secretary" && report.team_review?.version === 3) {
    const path = report.private_report_path;
    const link = typeof path === "string" && /^\/api\/admin\/call-lab\/reports\/[a-f0-9]{64}$/.test(path)
      ? `${reportOrigin(report.environment)}${path} (вход владельца)` : "В закрытой лаборатории владельца.";
    return { subject: "Катя · что узнали и что исправить",
      body: [...secretaryCallFactLines(report.secretaryReview?.callFacts), ...teamMailHeader(report), secretaryLengthLine(report.secretaryReview?.speechLengths), `Полный разбор: ${link}`,
        "Новое правило на сохранённом звонке; разбор команды не является вашим согласием. Ответьте да/нет по ID."].join("\n") };
  }
  const rendered = renderProcessLetterContent(report), v = report.code_version;
  const versionLine = v && typeof v === "object"
    ? `Версия кода звонка: ${v.commit ?? "commit неизвестен"}; source ${v.sourceHash ?? "неизвестен"}${v.dirty ? "; рабочая версия с изменениями" : ""}.`
    : "Версия кода звонка: неизвестна (историческая запись без метки).";
  const hintReview = (report.mode === "hint" || !report.mode) &&
    report.execution !== "mode_analysis_not_connected" && report.qa_status !== "QA: принято";
  const issues = Array.isArray(report.qa_issues) ? report.qa_issues
    .filter((issue: unknown): issue is string => typeof issue === "string" && !!issue.trim())
    .map((issue: string) => issue.replace(/[\r\n]+/g, " ").trim()) : [];
  const secretaryReturn = report.mode === "secretary" && report.team_review && !report.team_review.confirmed;
  const qaLine = secretaryReturn
    ? `QA не подтвердила: ${String(report.secretary_summary?.wentWrong ?? report.team_review.note ??
      "не подтверждена проверка действий приёмщика и контролёра").replace(/[\r\n]+/g, " ")}\n\n`
    : hintReview
    ? `QA не подтвердила: ${report.execution === "analysis_not_completed"
      ? "разбор не завершён; независимая проверка не выполнена."
      : issues.join("; ") || "причина расхождения не сохранена; независимая проверка не выполнена или её результат не сохранён."}\n\n` : "";
  const header = teamMailHeader(report);
  const details = teamMailDetails(report);
  return { ...rendered, body: `${qaLine}${header.length ? header.join("\n") + "\n\n" : ""}${details ? details + "\n\n" : ""}${rendered.body}\n\n${versionLine}${report.mode === "secretary" ? "\n" + secretaryLengthLine(report.secretaryReview?.speechLengths) : preparationLetterSection(report)}` };
}
function renderProcessLetterContent(report: any): { subject: string; body: string } {
  const reports = Array.isArray(report.action_reports) ? report.action_reports : [];
  if (reports.length) {
    const section = reports.map(actionReportText).join("\n\n");
    if (report.mode === "secretary") return {
      subject: "Катя · рапорт по фактам звонка",
      body: [[
        `Что узнали: ${String(report.secretary_summary?.learned ?? "Независимый разбор ещё не подтверждён.").replace(/[\r\n]+/g, " ")}`,
        `Что пошло не так: ${String(report.secretary_summary?.wentWrong ?? (reports.flatMap((r: Parameters<typeof actionReportText>[0]) => r.failed).slice(0, 1).join("; ") || "Не проверено.")).replace(/[\r\n]+/g, " ")}`,
        `Что сделать: ${String(report.secretary_summary?.nextAction ?? (reports.flatMap((r: Parameters<typeof actionReportText>[0]) => r.needsOwner).slice(0, 1).join("; ") || "Открыть защищённый разбор.")).replace(/[\r\n]+/g, " ")}`,
      ].join("\n"), "РАПОРТ ПО ЗВОНКУ", reports.map((r: Parameters<typeof actionReportText>[0]) => actionReportText(r).split("\n")[0]).join("; "),
        `Поручение: ${String(reports[0]?.assigned ?? "не сохранено").split("\n")[0].slice(0, 320)}`,
          "Пункт | тип | закрыт | цитата",
          ...(report.secretaryReview?.checklist ?? []).map((r: any) =>
            `${r.index + 1}. ${String(r.item ?? "").replace(/[\r\n]+/g, " ").slice(0, 160)} | ${r.kind === "say" ? "сказать" : r.kind === "ask" ? "спросить" : r.kind === "prohibition" ? "запрет" : "не определено"} | ${r.answer === "не применимо" ? "не применимо" : r.closed ? "да" : "нет"} | ${String(r.quote || "—").replace(/[\r\n]+/g, " ").slice(0, 180)}`),
          "Метрики против журнала:",
          ...(report.secretaryReview?.metrics?.reviewer?.length ? report.secretaryReview.metrics.reviewer.map((m: any) =>
            `${m.metric}: ${m.actual ?? "не измерено"} — ${m.status}; ${String(m.reason ?? "").replace(/[\r\n]+/g, " ")}`) : ["не измерено / не проверено"]),
          typeof report.private_report_path === "string" && report.private_report_path.startsWith("/api/admin/call-lab/reports/") && /^[a-f0-9]{64}$/.test(report.private_report_path.split("/").pop()) ?
            `Полный разбор: ${reportOrigin(report.environment)}${report.private_report_path} (вход владельца)` : "Полный разбор: в закрытой лаборатории владельца.",
        report.secretary_summary ? "Разбор команды не является приёмкой владельцем; техническое соединение само по себе не доказывает выполнение задачи." :
          "AI-оценка качества не выполнялась; техническое соединение не доказывает выполнение задачи.",
        ...productLetterSection(report)].join("\n\n"),
    };
    const legacy = renderLegacyProcessLetter(report);
    return { ...legacy, body: `${legacy.body}\n\nРАПОРТЫ УЧАСТНИКОВ\n${section}` };
  }
  return renderLegacyProcessLetter(report);
}
function renderLegacyProcessLetter(report: any): { subject: string; body: string } {
  // Old persisted Secretary reports can contain the mode-notice envelope AND
  // actual crew replies. Never tell the owner that no review ran in that case.
  if (report.mode === "secretary" && (report.secretaryReview || report.team_review))
    return { subject: "Секретарь · разбор звонка", body: "Разбор команды выполнен; подтверждение QA и ограничения приведены выше." };
  if (report.execution === "mode_analysis_not_connected")
    return { subject: report.letter.subject, body: [
      "ВОРОНКА", `Ваш звонок в ${report.mode ?? "неопределённом режиме"} зафиксирован; измерения не подключены.`,
      "ГДЕ СЛОМАЛОСЬ", "Разбор этого режима не подключён. Это уведомление, не успешный разбор.",
      ...productLetterSection(report),
    ].join("\n") };
  const p = processReport(report), m = report.deterministic;
  const value = (v: unknown) => typeof v === "number" && Number.isFinite(v) ? String(v) : "?";
  const duration = Number.isFinite(report.duration_ms) && report.duration_ms >= 0
    ? `${Math.round(report.duration_ms / 6000) / 10} мин` : "? мин";
  const failed = report.execution === "analysis_not_completed";
  const qaAccepted = !failed && report.qa_status === "QA: принято";
  const qaReturned = !failed && report.qa_status === "QA: расхождения не устранены";
  const uiGap = typeof m?.acknowledged === "number" && typeof m?.hints_ui_claimed === "number"
    && m.acknowledged > m.hints_ui_claimed;
  const weak = uiGap ? "показ не подтверждён" : failed ? "разбор не завершён"
    : qaReturned ? "разбор не принят проверкой" : !qaAccepted ? "проверка не выполнена" : "не установлено";
  const subject = `${report.synthetic ? "ТЕСТ · " : report.manual_trigger ? "ПОВТОР · " : ""}Hint · ${duration} · до экрана дошло ${value(m?.hints_ui_claimed)} из ${value(m?.sent)} · слабое звено: ${weak}`;
  const problems: string[] = [];
  if (failed) problems.push("Разбор не завершён, независимая проверка не выполнена. Исправляет инженер лаборатории.");
  else if (qaReturned) problems.push("Проверка вернула разбор на доработку. Отвечают аналитик лаборатории и проверяющий.");
  else if (!qaAccepted) problems.push("Независимая проверка не завершилась. Разбор не принят. Отвечает инженер лаборатории.");
  if (uiGap) problems.push("Телефон подтвердил получение, но для части подсказок не сообщил показ. Проверяет инженер приложения; это ещё не доказательство, что их не было на экране.");
  if (!problems.length) problems.push("Подтверждённое слабое звено не установлено. Это не означает, что разговор прошёл хорошо.");
  const latency = (v: any) => `обычно ${value(v?.p50)} / в 95% случаев до ${value(v?.p95)} мс`;
  const used = report.owner_feedback?.usedHints;
  const body = [
    "ВОРОНКА — ЦИФРЫ ПРОГРАММЫ",
    ...(report.synthetic ? ["СИНТЕТИЧЕСКИЙ ПРИМЕР. Реального звонка не было."] : []),
    `Попыток ${value(m?.recorded_attempts)} → отправлено ${value(m?.sent)} → показано ${value(m?.hints_ui_claimed)}.`,
    `Получение телефоном подтверждено: ${value(m?.acknowledged)}.`,
    `Подавлено: ${value(m?.dropped)}. Причины: ${dropSummary(m?.drop_reasons)}.`,
    `Перевод у подсказок: ${value(m?.translations_ui_claimed)} из ${value(m?.hints_ui_claimed)} показанных.`,
    `Перевод собеседника: ${value(m?.guest_translation_count)}${m?.guest_translation_count == null ? " — нет сохранённого измерения, не ноль" : ""}.`,
    `Время до подсказки: ${latency(m?.stt_final_to_ack_ms)}; из них подготовка текста: ${latency(m?.brain_ms)}.`,
    "Время считается от завершения распознавания до подтверждения телефоном, не до чтения на экране.",
    `Использовано: ${Number.isSafeInteger(used) && used >= 0 ? `${used} — со слов владельца` : "не установлено"}.`,
    `Общий процент: ${p.percent === null ? "?" : `${p.percent}% (${p.numerator}/${p.denominator})`}. Использовано / нужно по рубрике.`,
    "Цель разговора: отдельно, достижение не подтверждено.",
    "",
    "ГДЕ СЛОМАЛОСЬ",
    ...problems.slice(0, 3),
    ...productLetterSection(report),
    typeof report.private_report_path === "string" && /^\/api\/admin\/call-lab\/reports\/[a-f0-9]+$/.test(report.private_report_path)
      ? `${reportOrigin(report.environment)}${report.private_report_path} (вход владельца обязателен)`
      : "Приватный раздел лаборатории /api/admin/call-lab/status; доступ владельца. Ссылка конкретного отчёта не сформирована.",
    "Журнал может быть неполным. Отметки iPhone не доказывают чтение/произнесение. «?» — неизвестно.",
  ].join("\n");
  return { subject, body };
}

function dropSummary(reasons: Record<string, number> | undefined) {
  const names: Record<string, string> = {
    superseded: "собеседник уже продолжил", cooldown: "слишком близко к предыдущей",
    no_suggestion: "модель не предложила ответ", stale: "ответ устарел",
    duplicate: "повтор", duplicate_suggestion: "повтор похожей подсказки",
    echo: "повтор речи", farewell: "завершение разговора",
    goal_achieved: "цель сочтена достигнутой", waiting_for_info: "ожидание информации",
    reaction_only: "короткая реакция", delivery_timeout: "телефон не подтвердил получение",
  };
  return Object.entries(reasons ?? {}).map(([key, n]) => `${names[key] ?? "другая причина (подробнее в разборе)"} — ${n}`).join("; ") || "не сохранены";
}

export function reportOrigin(environment: unknown) {
  // Published origin verified with the platform deployment API, not inferred
  // from the Replit dev domain. Never take a destination from model output.
  if (environment === "production") return "https://talkhint.app";
  const domain = process.env.REPLIT_DEV_DOMAIN;
  return domain && /^[a-z0-9.-]+$/i.test(domain) ? `https://${domain}` : "";
}
