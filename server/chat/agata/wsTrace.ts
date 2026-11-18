import { randomUUID } from "node:crypto";
import type WebSocket from "ws";
import { RetellApiError, retellFailure } from "../../secretaryLab/retellApi";

const safeId = (value: unknown, prefix: "call" | "agent") =>
  typeof value === "string" && value.startsWith(`${prefix}_`) && /^[A-Za-z0-9_-]{1,128}$/.test(value) ? value : undefined;
export function maskedAgataPath(raw = "") {
  const path = raw.split("?")[0];
  const parts = path.split("/");
  return {
    path: `/chat-agata-engine/[REDACTED]/${safeId(parts[3], "call") ?? "[invalid-call-id]"}`,
    ticketCharacters: parts[2]?.length ?? 0,
    ticketTemplateUnexpanded: /\{\{|%7b%7b/i.test(parts[2] ?? ""),
    queryPresent: raw.includes("?"),
  };
}
function closeReason(value: unknown) {
  return String(value ?? "").slice(0, 512)
    .replace(/Bearer\s+\S+/gi, "Bearer [REDACTED]")
    .replace(/(?:ticket|token|secret|api[_-]?key|authorization)\s*[:=]\s*["']?[^"'\s,;]+/gi, "credential=[REDACTED]")
    .replace(/[A-Za-z0-9_-]{43,}/g, "[REDACTED]")
    .replace(/[\w.+-]+@[\w.-]+\.[A-Za-z]+/g, "[REDACTED_EMAIL]")
    .replace(/\+?\d[\d ()-]{7,}\d/g, "[REDACTED_NUMBER]").slice(0, 160);
}
/** Omit Error.message and arbitrary stack text: retain source locations, not speech/secrets. */
export function safeAgataFailure(error: unknown) {
  const nativeCode = error && typeof error === "object" && "code" in error ? error.code : undefined;
  const code = typeof nativeCode === "string" && /^[A-Z][A-Z0-9_]{0,63}$/.test(nativeCode)
    ? nativeCode : "AGATA_ROUND_FAILED";
  const stack = error instanceof Error ? (error.stack ?? "").split("\n").slice(1, 9).flatMap(frame => {
    const match = /(?:\/|\\)([A-Za-z0-9_.-]+\.(?:[cm]?js|tsx?)):(\d+):(\d+)\)?$/.exec(frame);
    return match ? [{ file: match[1], line: Number(match[2]), column: Number(match[3]) }] : [];
  }) : [];
  return { code, errorClass: error instanceof Error && /^[A-Za-z]+Error$/.test(error.name) ? error.name : "Error", stack };
}
/** No raw URLs, headers, tickets, transcript content, tokens or API error bodies. */
export class AgataWsTrace {
  private readonly started = Date.now();
  private readonly connection = randomUUID();
  private firstInbound = false;
  private outbound = new Set<string>();
  private localClose?: string;
  constructor(private readonly path?: string, private readonly callId?: string) {}
  event(event: string, fields: Record<string, unknown> = {}) {
    console.info("[AgataWS]", JSON.stringify({ at: new Date().toISOString(), connection: this.connection,
      callId: safeId(this.callId, "call"), event, elapsedMs: Date.now() - this.started, ...fields }));
  }
  requested() { this.event("upgrade_requested", maskedAgataPath(this.path)); }
  check(check: string, passed: boolean) { this.event("check", { check, passed }); }
  failure(stage: string, error: unknown, responseId?: number) {
    this.event("failure", { stage, responseId, ...safeAgataFailure(error),
      status: error instanceof RetellApiError ? error.status : undefined,
      provider: retellFailure(error) });
  }
  observe(socket: WebSocket) {
    // Observe before async ticket/provider checks: even an early frame is visible.
    socket.on("message", data => {
      if (this.firstInbound) return;
      this.firstInbound = true;
      try {
        const e = JSON.parse(data.toString());
        this.event("first_inbound", {
          interactionType: ["ping_pong","call_details","update_only","response_required","reminder_required"]
            .includes(e.interaction_type) ? e.interaction_type : "unknown",
          responseId: Number.isSafeInteger(e.response_id) ? e.response_id : undefined,
          transcriptTurns: Array.isArray(e.transcript) ? e.transcript.length : undefined,
          callId: safeId(e.call?.call_id ?? this.callId, "call"), agentId: safeId(e.call?.agent_id, "agent"),
          callType: ["web_call","phone_call"].includes(e.call?.call_type) ? e.call.call_type : undefined,
        });
      } catch { this.event("first_inbound", { invalidJson: true, bytes: data.toString().length }); }
    });
    socket.on("close", (code, reason) => this.event("closed", {
      code, reason: closeReason(reason), initiator: this.localClose ? "server" : "peer_or_transport",
      localReason: this.localClose, initialConfigSent: this.outbound.has("config"),
      initialResponseSent: this.outbound.has("response"),
    }));
    socket.on("error", error => this.failure("socket", error));
  }
  sent(e: any) {
    if (e.response_type === "response" && e.content_complete === true)
      this.event("response_complete", { responseId: e.response_id, endCall: e.end_call === true,
        contentLength: typeof e.content === "string" ? e.content.length : 0 });
    if (!["config","response"].includes(e.response_type) || this.outbound.has(e.response_type)) return;
    this.outbound.add(e.response_type);
    this.event("first_outbound", { write: "queued_not_delivery_ack", ...(e.response_type === "config"
      ? { responseType: "config", autoReconnect: e.config?.auto_reconnect === true,
        callDetails: e.config?.call_details === true }
      : { responseType: "response", responseId: e.response_id, contentLength: e.content?.length ?? 0,
        emptyContent: e.content === "", contentComplete: e.content_complete === true, endCall: e.end_call === true }) });
  }
  close(socket: WebSocket, code: number, reason: string) {
    this.localClose = reason;
    this.event("close_requested", { code, reason: closeReason(reason), initiator: "server" });
    socket.close(code, reason);
  }
}
