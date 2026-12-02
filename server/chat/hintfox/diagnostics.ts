/** Technical metadata ONLY. Never pass through raw frames, errors, close reasons or headers. */
const events = new Set(["ws_upgrade_accepted", "ws_upgrade_rejected", "ws_upgrade_failed",
  "ready", "first_input", "client_close", "client_error", "provider_close", "provider_error", "session_error", "ended"]);
const codes = new Set(["INVALID_REQUEST", "INVALID_AUDIO", "UNAUTHORIZED", "OWNER_ONLY", "TOKEN_EXPIRED_OR_USED",
  "HINTFOX_UNAVAILABLE", "HINTFOX_DISABLED", "NOT_CONFIGURED", "DEV_ONLY", "CLIENT_UPGRADE_REQUIRED",
  "START_TIMEOUT", "LIVE_START_UNKNOWN", "LIVE_NOT_READY", "INVALID_SEQUENCE", "INPUT_TOO_FAST",
  "LIVE_BACKPRESSURE", "LIVE_TOOLS_DISABLED", "LIVE_PROTOCOL_ERROR", "LIVE_INVALID_TRANSCRIPT",
  "LIVE_TRANSPORT_CLOSED", "INTERRUPTED_RESTART_REQUIRED", "HINTFOX_ACCESS_REVOKED",
  "HISTORY_UNAVAILABLE", "SETTLEMENT_UNAVAILABLE", "HANDLER_LOAD_FAILED",
  "LIVE_TRANSPORT_ERROR", "LIVE_INVALID_JSON", "LIVE_CONFIGURATION_MISMATCH_NO_FALLBACK",
  "LIVE_STARTUP_UNCONFIRMED", "LIVE_ACCESS_REJECTED_NO_FALLBACK",
  "PROVIDER_ERROR", "SOCKET_ERROR", "UNEXPECTED_ERROR"]);
const reasons = new Set(["user", "background", "audio_interruption", "persona_changed",
  "transport_closed", "transport_error", "provider_ended", "silence_limit", "duration_limit"]);
export type HintFoxDiagnostic = {
  event: string; sessionId?: string; connectionId?: string; code?: string; reason?: string;
  closeCode?: number; httpStatus?: number; sinceReadyMs?: number; sinceConnectMs?: number;
  readySeen?: boolean; firstInputSeen?: boolean; closing?: boolean; wsOpen?: boolean;
  originPresent?: boolean; authorizationPresent?: boolean; voiceTokenPresent?: boolean;
};
export function hintFoxDiagnostic(input: HintFoxDiagnostic) {
  if (!events.has(input.event)) return;
  const out: Record<string, string | number | boolean> = { event: input.event };
  for (const key of ["sessionId", "connectionId"] as const)
    if (typeof input[key] === "string" && /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i.test(input[key]!))
      out[key] = input[key]!;
  if (input.code !== undefined) out.code = codes.has(input.code) ? input.code : "UNEXPECTED_ERROR";
  if (input.reason !== undefined)
    out.reason = reasons.has(input.reason) || codes.has(input.reason) ? input.reason : "UNEXPECTED_ERROR";
  for (const key of ["closeCode", "httpStatus", "sinceReadyMs", "sinceConnectMs"] as const) {
    const n = input[key], max = key === "closeCode" ? 4999 : key === "httpStatus" ? 599 : 86_400_000;
    const min = key === "closeCode" ? 1000 : key === "httpStatus" ? 100 : 0;
    if (typeof n === "number" && Number.isFinite(n) && n >= min && n <= max) out[key] = Math.round(n);
  }
  for (const key of ["readySeen", "firstInputSeen", "closing", "wsOpen",
    "originPresent", "authorizationPresent", "voiceTokenPresent"] as const)
    if (typeof input[key] === "boolean") out[key] = input[key]!;
  // Observability must never terminate or prolong a paid session.
  try { console.info("[HintFox]", JSON.stringify(out)); } catch { /* logging is best effort */ }
}
