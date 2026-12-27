import { recordedCallVersion } from "../codeVersion";
import { formatTranslatorGuestStatusesLine } from "./hintSummary";
import { labRelease } from "./policy";

interface TranslatorTurn {
  leg?: string;
  turnIndex?: number;
  speechStartTs?: number;
  speechEndTs?: number;
  sourceTranscript?: string;
  translatedTranscript?: string;
  responseId?: string;
  responseStatus?: string;
  cancelled?: boolean;
  cancelReason?: string;
  textLatencyMs?: number;
  speechEndToTurnEndMs?: number;
  turnDetectionMode?: string;
}

interface CloneTimingEntry {
  responseId?: string;
  firstTwilioPacketMs?: number;
  speechToFirstPacketMs?: number;
  gapsOver40Ms?: number;
  maxPacketGapMs?: number;
}

function formatMs(ms: number | null | undefined): string {
  return typeof ms === "number" && Number.isFinite(ms) ? `${Math.round(ms)} мс` : "н/д";
}

export function buildTranslatorCallNotice(call: any, environment: string) {
  const metadata = (call?.metadata ?? {}) as any;
  const turns: TranslatorTurn[] = Array.isArray(metadata.translatorTurns) ? metadata.translatorTurns : [];
  const cloneTiming = metadata.translatorCloneTiming ?? null;
  const timingEntries: CloneTimingEntry[] = Array.isArray(cloneTiming?.entries) ? cloneTiming.entries : [];
  const timingByResponse = new Map<string, CloneTimingEntry>();
  for (const e of timingEntries) {
    if (e.responseId) timingByResponse.set(e.responseId, e);
  }

  const ownerTurns = turns.filter((t) => t.leg === "owner");
  const guestTurns = turns.filter((t) => t.leg === "guest");
  const overflowDropped = new Set<string>(
    Array.isArray(metadata.translatorOverflowDropped) ? metadata.translatorOverflowDropped : [],
  );
  const isOverflow = (t: TranslatorTurn) => !!t.responseId && overflowDropped.has(t.responseId);
  const droppedOwnerTurns = ownerTurns.filter(
    (t) => isOverflow(t) || t.cancelled || t.responseStatus === "cancelled" || !String(t.translatedTranscript || "").trim(),
  );
  const spokenOwnerTurns = ownerTurns.length - droppedOwnerTurns.length;

  const firstPacketSamples = timingEntries
    .map((e) => e.speechToFirstPacketMs ?? e.firstTwilioPacketMs)
    .filter((v): v is number => typeof v === "number" && Number.isFinite(v))
    .sort((a, b) => a - b);
  const pct = (p: number) =>
    firstPacketSamples.length ? firstPacketSamples[Math.ceil(firstPacketSamples.length * p) - 1] : null;
  const p50 = pct(0.5);
  const p95 = pct(0.95);

  const turnEndSamples = ownerTurns
    .map((t) => t.speechEndToTurnEndMs)
    .filter((v): v is number => typeof v === "number" && Number.isFinite(v));
  const avgSpeechEndToTurnEndMs = turnEndSamples.length
    ? Math.round(turnEndSamples.reduce((a, b) => a + b, 0) / turnEndSamples.length)
    : null;

  const gapsOver40Total = timingEntries.reduce(
    (sum, e) => sum + (typeof e.gapsOver40Ms === "number" ? e.gapsOver40Ms : 0),
    0,
  );
  const maxGapMs = timingEntries.reduce(
    (max, e) => (typeof e.maxPacketGapMs === "number" && e.maxPacketGapMs > max ? e.maxPacketGapMs : max),
    0,
  );

  const durationSec =
    call?.started_at && call?.ended_at
      ? Math.max(0, Math.round((+new Date(call.ended_at) - +new Date(call.started_at)) / 1000))
      : null;

  const ownerLines: string[] = [];
  let prevEndTs: number | undefined;
  ownerTurns.forEach((t, idx) => {
    const gapSec =
      typeof prevEndTs === "number" && typeof t.speechStartTs === "number"
        ? `+${Math.max(0, (t.speechStartTs - prevEndTs) / 1000).toFixed(1)}с`
        : "старт";
    if (typeof t.speechEndTs === "number") prevEndTs = t.speechEndTs;
    else if (typeof t.speechStartTs === "number") prevEndTs = t.speechStartTs;

    const src = String(t.sourceTranscript || "(пусто)").replace(/\s+/g, " ").trim();
    const tr = String(t.translatedTranscript || "").replace(/\s+/g, " ").trim();
    const timing = t.responseId ? timingByResponse.get(t.responseId) : undefined;
    const isDropped = isOverflow(t) || t.cancelled || t.responseStatus === "cancelled" || !tr;
    if (isDropped) {
      const reason = isOverflow(t) ? "переполнение очереди озвучки" : t.cancelReason || t.responseStatus || "пустой перевод";
      ownerLines.push(`${idx + 1}. [${gapSec}] «${src}» → [ПРОПАЛА: ${reason}]`);
    } else {
      const audioMs = timing?.speechToFirstPacketMs ?? timing?.firstTwilioPacketMs;
      const gaps = typeof timing?.gapsOver40Ms === "number" ? timing.gapsOver40Ms : 0;
      const turnEndNote = typeof t.speechEndToTurnEndMs === "number" && Number.isFinite(t.speechEndToTurnEndMs)
        ? `конец речи→фразы ${formatMs(t.speechEndToTurnEndMs)}, `
        : "";
      const gapNote = gaps > 0 ? `, пауз >40мс: ${gaps} (макс ${formatMs(timing?.maxPacketGapMs)})` : "";
      ownerLines.push(`${idx + 1}. [${gapSec}] «${src}» → «${tr}» (${turnEndNote}до звука ${formatMs(audioMs)}${gapNote})`);
    }
  });

  const guestStatusLine = formatTranslatorGuestStatusesLine(metadata.translatorGuestStatuses);
  const errors: string[] = Array.isArray(metadata.translatorErrors) ? metadata.translatorErrors : [];

  const bodyLines = [
    `Звонок в Translator: ${call?.to_number || "номер не указан"}${durationSec !== null ? `, ${durationSec}с` : ""}.`,
    ...(guestStatusLine ? [guestStatusLine] : []),
    `Фраз владельца: ${ownerTurns.length} (озвучено ${spokenOwnerTurns}, пропало ${droppedOwnerTurns.length}). Фраз собеседника: ${guestTurns.length}.`,
    ...(overflowDropped.size ? [`Выброшено из переполненной очереди озвучки: ${overflowDropped.size}.`] : []),
    `Конец речи → конец фразы: среднее ${formatMs(avgSpeechEndToTurnEndMs)} (замеров ${turnEndSamples.length}).`,
    `Время до звука (клон): p50 ${formatMs(p50)}, p95 ${formatMs(p95)} (замеров ${firstPacketSamples.length}).`,
    `Паузы >40 мс: ${gapsOver40Total}${maxGapMs > 0 ? ` (макс ${formatMs(maxGapMs)})` : ""}.`,
    ...(errors.length ? [`Ошибки: ${errors.slice(0, 5).join("; ")}.`] : []),
    ...(ownerLines.length ? ["", "Фразы владельца:", ...ownerLines] : ["Фраз владельца не зафиксировано."]),
    "",
    `Автоматический детерминированный разбор по данным звонка (без AI-оценки). Завершение: ${call?.ended_at ? new Date(call.ended_at).toISOString() : "неизвестно"}.`,
  ];

  const subject = droppedOwnerTurns.length > 0
    ? `Звонок в Translator · разбор (${ownerTurns.length} фраз, пропало ${droppedOwnerTurns.length})`
    : `Звонок в Translator · разбор (${ownerTurns.length} фраз)`;

  return {
    format: "talkhint.plab.translator-report",
    version: 1,
    lab_release: labRelease,
    mode: "translator",
    call_id: call?.call_sid,
    environment,
    synthetic: false,
    code_version: recordedCallVersion(call),
    execution: "deterministic_translator_report",
    qa_status: "ДЕТЕРМИНИРОВАННЫЙ РАЗБОР (без AI-оценки)",
    ended_at: call?.ended_at,
    analysis: {
      ownerTurnsTotal: ownerTurns.length,
      ownerTurnsSpoken: spokenOwnerTurns,
      ownerTurnsDropped: droppedOwnerTurns.length,
      queueOverflowDropped: overflowDropped.size,
      guestTurnsTotal: guestTurns.length,
      firstPacketP50Ms: p50,
      firstPacketP95Ms: p95,
      avgSpeechEndToTurnEndMs,
      gapsOver40MsTotal: gapsOver40Total,
      maxPacketGapMs: maxGapMs || null,
      droppedPhrases: droppedOwnerTurns.map((t) => ({
        turnIndex: t.turnIndex ?? null,
        sourceTranscript: t.sourceTranscript ?? "",
        reason: isOverflow(t) ? "queue_overflow" : t.cancelReason || t.responseStatus || "empty_translation",
      })),
    },
    letter: {
      subject,
      body: bodyLines.join("\n"),
    },
  };
}
