import { ChatError } from "./contracts";

export type ModelFailureKind = "response.incomplete" | "response.failed" | "error" |
  "stream_eof" | "request_error" | "completed_without_text";
export type ModelFailure = {
  kind: ModelFailureKind; providerCode?: string; reason?: string; httpStatus?: number; param?: string;
};
// Never retain provider messages, bodies, headers, arbitrary labels or user text.
const labels = new Set(["max_output_tokens", "content_filter", "server_error", "rate_limit_exceeded",
  "insufficient_quota", "invalid_request_error", "invalid_api_key", "model_not_found",
  "context_length_exceeded", "response_failed", "timeout", "request_timeout", "overloaded",
  "missing_required_parameter", "invalid_value", "unsupported_value", "invalid_type",
  "string_above_max_length", "array_above_max_length", "bad_request", "invalid_json",
  "service_unavailable", "empty_input",
  "ECONNRESET", "ETIMEDOUT", "ECONNREFUSED", "ENOTFOUND"]);
function label(value: unknown) {
  return typeof value === "string" ? labels.has(value) ? value : "other" : undefined;
}
function safeParam(value: unknown) {
  return typeof value === "string" && /^[a-z][a-z0-9_.\[\]-]{0,63}$/.test(value) ? value : undefined;
}
export function safeModelFailure(value: any): ModelFailure | undefined {
  if (!["response.incomplete","response.failed","error","stream_eof","request_error","completed_without_text"].includes(value?.kind))
    return undefined;
  const param = safeParam(value.param);
  return {kind:value.kind,
    ...(value.providerCode !== undefined ? {providerCode:label(value.providerCode)} : {}),
    ...(value.reason !== undefined ? {reason:label(value.reason)} : {}),
    ...(Number.isInteger(value.httpStatus) && value.httpStatus >= 100 && value.httpStatus <= 599
      ? {httpStatus:value.httpStatus} : {}),
    ...(param ? {param} : {})};
}
export function modelFailure(kind: ModelFailureKind, source?: any): ModelFailure {
  const code = source?.response?.error?.code ?? source?.error?.code ?? source?.code;
  const reason = source?.response?.incomplete_details?.reason;
  const param = safeParam(source?.response?.error?.param ?? source?.error?.param ?? source?.param);
  return { kind, ...(code !== undefined ? { providerCode: label(code) } : {}),
    ...(reason !== undefined ? { reason: label(reason) } : {}),
    ...(Number.isInteger(source?.status) && source.status >= 100 && source.status <= 599
      ? { httpStatus: source.status } : {}),
    ...(param ? { param } : {}) };
}
export class ChatModelResponseError extends ChatError {
  readonly request_id?: string;
  constructor(public failure: ModelFailure, requestId?: unknown) {
    super(failure.kind === "request_error" ? "MODEL_REQUEST_FAILED" : "MODEL_RESPONSE_INCOMPLETE", 502);
    this.failure = safeModelFailure(failure) ?? {kind:"request_error"};
    if (typeof requestId === "string" && /^req_[A-Za-z0-9_-]{1,160}$/.test(requestId)) this.request_id = requestId;
  }
}
export function recoverableVoiceFailure(code: unknown): code is string {
  return typeof code === "string" && ["MODEL_RESPONSE_INCOMPLETE", "MODEL_REQUEST_FAILED", "MODEL_UNAVAILABLE"].includes(code);
}
/** A service error notice, never a fabricated successful AI answer. */
export function voiceFailureNotice(language: string): string {
  return language === "ru"
    ? "Не удалось получить полный ответ. Повторите фразу или продолжите в текстовом чате."
    : language === "es"
      ? "No se pudo obtener la respuesta completa. Repite la frase o continúa en el chat de texto."
      : "Could not get a complete reply. Please repeat your message or continue in text chat.";
}
