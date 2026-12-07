import type { Pool } from "pg";
import { ChatError } from "../contracts";
import { createInput, MODEL, VOICE, MAX_SECONDS, requireHintFoxAccess,
  voiceContract } from "./policy";
import { isChatVoiceOwner } from "../voiceAccess";
import { HintFoxLiveTransport } from "./transport";
import { releaseReady } from "./release";
import { HintFoxStore } from "./store";
import { HintFoxSession, type LiveFactory } from "./session";
import type WebSocket from "ws";
import { voiceLifecycle } from "../voiceLifecycle";
import { assistantsDev } from "../../assistants/catalog";
import { AssistantsRuntime } from "../../assistants/runtime";

export class HintFoxRuntime {
  readonly store: HintFoxStore;
  private sessions = new Map<string, HintFoxSession>();
  private assistants?: AssistantsRuntime;
  constructor(pool: Pool, private released = releaseReady, private factory?: LiveFactory) {
    this.store = new HintFoxStore(pool);
    if (assistantsDev()) { this.assistants = new AssistantsRuntime(pool); this.assistants.start(); }
    voiceLifecycle(pool).register("hintfox", (user, id) => this.stop(user, id));
  }
  async capability(owner: boolean, user?: string) {
    let contract = { environment: "unavailable", contractVersion: 1, clientRevisionRequired: 8, ownerPilot: false };
    try { contract = voiceContract(); } catch { /* Invalid environments must not look like Dev. */ }
    const base = { ...contract, ownerPilot: owner && contract.ownerPilot,
      transport: "talkhint-live-ws", model: MODEL, voice: VOICE,
      maxSeconds: MAX_SECONDS, idleTimeoutSeconds: 30,
      consentRequired: false, budgetPolicy: "monthly-postpaid-v1",
      budgetScope: "chat-voice-shared" };
    let reason = "DISABLED";
    try {
      requireHintFoxAccess();
      if (!owner) reason = "OWNER_ONLY";
      else if (!process.env.OPENAI_API_KEY) reason = "NOT_CONFIGURED";
      else if (await this.released()) {
        return { ...base, available: true, budgetEnforced: false };
      }
    } catch (e) { reason = e instanceof ChatError ? e.code : "DISABLED"; }
    return { ...base, available: false, reason };
  }
  async requireAvailable(owner: boolean) {
    requireHintFoxAccess();
    if (!owner) throw new ChatError("OWNER_ONLY", 403);
    if (!process.env.OPENAI_API_KEY) throw new ChatError("NOT_CONFIGURED", 503);
    if (!await this.released()) throw new ChatError("HINTFOX_DISABLED", 503);
  }
  async create(user: string, conversation: string, raw: unknown) {
    requireHintFoxAccess();
    const input = createInput.parse(raw);
    const contract = voiceContract();
    if (input.contractVersion !== contract.contractVersion) throw new ChatError("CLIENT_UPGRADE_REQUIRED", 426);
    if (!(await this.store.pool.query("SELECT id FROM chat_conversations WHERE user_id=$1 AND id=$2",
      [user, conversation])).rowCount) throw new ChatError("NOT_FOUND", 404);
    const s = await voiceLifecycle(this.store.pool).start(user, input.clientRequestId,
      () => this.store.prepare(user, conversation, input));
    return { ...contract, sessionId: s.id, conversationId: conversation, state: "prepared", model: MODEL, voice: VOICE,
      transport: "talkhint-live-ws", socketPath: "/chat-hintfox-stream", connectToken: s.token, expiresAt: s.expiresAt,
      maxSeconds: MAX_SECONDS, idleTimeoutSeconds: 30,
      audio: { encoding: "pcm16le", sampleRateHz: 24000, channels: 1, frameMs: 20 }, budget: s.budget };
  }
  validateSessionContract(row: any) {
    if ((row.evidence.contractVersion ?? 1) !== voiceContract().contractVersion)
      throw new ChatError("CLIENT_UPGRADE_REQUIRED", 426);
  }
  private async authorizeSession(row: any) {
    await this.requireAvailable(true);
    this.validateSessionContract(row);
    const user = (await this.store.pool.query("SELECT email FROM users WHERE id=$1", [row.user_id])).rows[0];
    if (!user || !isChatVoiceOwner(user.email)) throw new ChatError("OWNER_ONLY", 403);
  }
  async status(user: string, id: string) {
    const row = await this.store.own(user, id);
    return { sessionId: row.id, conversationId: row.conversation_id,
      state: row.state === "admitting" ? row.evidence.phase === "attached" ? "prepared" : row.evidence.phase : row.state,
      endReason: row.end_reason ?? null, lastMessageSequence: row.evidence.lastMessageSequence ?? null,
      budget: await this.store.budget(user), errorCode: null,
      usage: { providerSeconds: row.evidence.providerSeconds ?? null, costMicroUsd: row.evidence.costMicroUsd ?? null,
        kind: "estimate_not_invoice" } };
  }
  attach(ws: WebSocket, row: any) {
    const session = new HintFoxSession(row, ws, this.store,
      this.factory ?? ((c, receive) => new HintFoxLiveTransport(c, receive, true)),
      () => this.authorizeSession(row), this.assistants);
    this.sessions.set(row.id, session);
    ws.once("close", () => { void session.stop("transport_closed").finally(() => this.sessions.delete(row.id)); });
    session.attach();
  }
  async stop(user: string, id: string) {
    await this.store.own(user, id);
    const session = this.sessions.get(id);
    if (session) { await session.stop("user"); this.sessions.delete(id); }
    else await this.store.finish(user, id, "stop_without_transport", null);
    return this.status(user, id);
  }
  async reconcile(user: string, id: string) {
    // No provider read-session recovery API is assumed. Never reconnect to obtain usage.
    const row = await this.store.own(user, id);
    if (!this.sessions.has(id) && row.state !== "ended") await this.store.finish(user, id, "reconcile_without_receipt", null);
    return this.status(user, id);
  }
}
