import { recordedCallVersion } from "../codeVersion";
import { knownIntakeOrigin } from "../../shared/taskIntake";
import { hintCallFacts } from "./hintSummary";
import { hintRevisionEvidence } from "../hintEager/evidence";
let registeredOwner: string | undefined;
export function registerLabSourceOwner(id: string) { registeredOwner = id; }
export function hintSourceMarker(userId: string | undefined, phase: "open" | "closed" = "open") {
  const env = process.env.NODE_ENV === "production" ? "production" : "development";
  if (!userId || userId !== registeredOwner || process.env.LAB_ENABLED !== "true" ||
      process.env.LAB_TARGET_ENVIRONMENT !== env) return null;
  const at = new Date().toISOString();
  return { mode: "hint", environment: env, phase,
    ...(phase === "closed" ? { closedAt: at } : { openedAt: at }) };
}

export function authorizedHintSource(call: any, control: any, environment: string) {
  const marker = call.metadata?.labHintSource;
  if (!control.enabled || call.user_id !== control.owner_id || environment !== control.environment ||
      (marker?.environment != null && marker.environment !== environment) ||
      (call.lab_mode ? call.lab_mode !== "hint" : marker?.mode !== "hint" || marker?.environment !== environment) ||
      Date.parse(call.started_at) < Date.parse(control.activated_at) ||
      call.metadata?.diagnosticAudioBlocked === true) return null;
  const transcript = typeof call.transcript === "string" ? call.transcript : "";
  if (!transcript.trim() || !call.ended_at || call.metadata?.hintTelemetry?.state === "collecting") return null;
  const latency = call.metadata?.hintLatency;
  const shared = Array.isArray(call.metadata?.liveHint?.hintSnapshots);
  const common = shared ? call.metadata.liveHint.hintSnapshots.map((e: any) => ({ ...e, fromShared: true })) : [];
  const legacy = !shared || call.metadata?.hintFallback
    ? Array.isArray(latency?.entries) ? latency.entries : [] : [];
  const entries = [...common, ...legacy];
  const revisionEvents = call.metadata?.liveHint?.events ?? [];
  const revisionEvidence = hintRevisionEvidence(revisionEvents);
  return {
    call_id: call.call_sid, mode: "hint", environment, synthetic: false,
    code_version: recordedCallVersion(call),
    owner_verified: true, processing_authorized: true,
    source_basis: "Владелец разрешил внутренний разбор уже сохранённого текста/телеметрии; новых аудиозаписей нет",
    ended_at: new Date(call.ended_at).toISOString(),
    response_modes: shared ? [] : latency?.responseModes ?? [],
    hint_usage: common.length && legacy.some((e: any) => e.outcome === "sent") ? null
      : common.length ? call.metadata?.liveHint?.hintUsage ?? null : call.metadata?.hintUsage ?? null,
    hint_call_facts: hintCallFacts({ ...call, environment }),
    duration_ms: Date.parse(call.ended_at) - Date.parse(call.started_at),
    languages: [], goal: call.metadata?.goalText ?? null, transcript,
    call_plan: call.metadata?.callPlan ?? null,
    intake_origin: knownIntakeOrigin(call.metadata?.callPlan?.plan?.intakeOrigin ?? call.metadata?.goalIntakeOrigin),
    intake_profile: call.intake_profile ?? null,
    hints: entries.map((e: any, i: number) => ({
      id: String(e.hintId ?? e.utteranceId ?? `recorded-hint-${i}`), text: e.text,
      translation: e.translation ?? null, options: e.options ?? null,
      utterance_id: e.utteranceId ?? null, hint_revision: e.hintRevision ?? null,
      epoch: e.epoch ?? null, source_turn_index: e.sourceTurnIndex ?? null,
      utterance_acknowledgement: e.utteranceAcknowledgement ?? null,
      outcome: e.outcome, delivered_at: e.fromShared ? null : e.deliveredAt ?? null, sent_at: e.sentAt ?? null,
      stt_final_at: e.sttFinalAt ?? null,
      english_ready_at: e.readyAt ?? null,
      translation_ready_at: e.translationReadyAt ?? null,
      translation_sent_at: e.translationSentAt ?? null,
      response_mode: e.responseMode ?? null,
      drop_reason: e.dropReason ?? null,
    })),
    hint_revision_evidence: revisionEvidence,
    hint_revision_evidence_truncated: revisionEvidence.length <
      revisionEvents.filter((e: any) => ["card_sent", "card_restored", "card_ack"].includes(e.stage)).length,
    // The persisted recorder is capped and text is bounded; never invent complete history.
    full_hint_history: false, reference_verified: false,
    latency_summary: shared ? null : latency?.summary ?? null,
    ui_visibility: call.metadata?.hintUiVisibility ?? null,
    limitations: ["Сохранённый текст не является проверенным STT reference; WER неизвестен",
      "Показатель speech-match не равен полезности владельцу",
      "До подсказки считается от STT final, не от физического конца речи; измерения с iPhone не подтверждены",
      "Журнал подсказок и их тексты могут быть усечены; пропуски и полное покрытие неизвестны",
      "Языки/тарифы/полный usage не подтверждены; новые записи аудио, replay и звонки не выполнялись"],
  };
}
