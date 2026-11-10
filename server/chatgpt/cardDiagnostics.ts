import { z } from "zod";
import { retellFailure } from "../secretaryLab/retellApi";

const fields = new Set(["confirmation", "approvalToken", "decision", "phoneNumber", "instruction",
  "clientRequestId", "voiceProvider", "translationLanguage", "secretaryNumberId", "outgoingContextHash", "outgoingSummary"]);
const reasons = new Set(["PLAN_CHANGED", "CREDENTIAL_EXPIRED", "INVALID_CREDENTIAL"]);
const checks = new Set(["card_draft_binding", "credential_format", "credential_signature",
  "credential_json", "credential_claims", "credential_expiry"]);
const backendChecks = new Map([
  ["Enter a valid standard US phone number in +1 format.", "secretary_phone"],
  ["The task is empty, too long, or contains protected card or authentication data.", "secretary_instruction"],
  ["A valid clientRequestId UUID is required for live Secretary calls.", "secretary_client_request_id"],
  ["Secretary subtitles support Russian or Spanish.", "secretary_translation_language"],
  ["Invalid confirmation", "confirmation_call_or_scope"],
]);

/** Only allowlisted labels, never exception messages, values, arbitrary keys or tokens. */
export function cardFailure(error: unknown, stage: string) {
  const retell = stage === "backend_start" ? retellFailure(error) : undefined;
  const e = error as { code?: string; check?: string; message?: string };
  const validation = error instanceof z.ZodError ? error.issues.map(issue => ({
    field: fields.has(String(issue.path[0])) ? String(issue.path[0]) : "arguments",
    rule: issue.code,
  })) : [];
  const code = error instanceof z.ZodError ? "INVALID_CARD_ARGUMENTS" :
    stage !== "authentication" && reasons.has(e?.code ?? "") ? e.code! : "CALL_APPROVAL_REJECTED";
  const check = retell ? `retell_${retell.operation}` :
    checks.has(e?.check ?? "") ? e.check! : backendChecks.get(e?.message ?? "") ?? stage;
  const note = stage === "backend_start" ? (retell ? `Retell: операция ${retell.operation}, причина ${retell.reason}. ` : "") +
    "Ошибка запуска поручения. Сначала проверьте существующее поручение по clientRequestId; не запускайте повторный звонок." :
    code === "PLAN_CHANGED" ? "План изменился — подтвердите новую карточку. Звонок не запускался." :
    code === "CREDENTIAL_EXPIRED" ? "Срок подтверждения истёк — подготовьте карточку заново с тем же clientRequestId." :
    code === "INVALID_CARD_ARGUMENTS" ? "Некорректные поля карточки — подготовьте её заново с тем же clientRequestId." :
    "Подтверждение отклонено. Проверьте существующее поручение и подключение, затем подготовьте новую карточку с тем же clientRequestId.";
  return { code, check, validation, note, ...(retell ? { retell } : {}) };
}
