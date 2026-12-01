import type { Pool } from "pg";
import { ChatError } from "../contracts";
import { createInput, MODEL, VOICE, MAX_SECONDS, requireDev, heldCost, limit } from "./policy";
import { releaseReady } from "./release";
import { HintFoxStore } from "./store";
import { HintFoxSession, type LiveFactory } from "./session";
import type WebSocket from "ws";

export class HintFoxRuntime {
  readonly store: HintFoxStore;
  private sessions = new Map<string, HintFoxSession>();
  constructor(pool: Pool, private released = releaseReady, private factory?: LiveFactory) {
    this.store = new HintFoxStore(pool);
  }
  async capability(owner: boolean, user?: string) {
    const base = { contractVersion: 1, transport: "talkhint-live-ws", model: MODEL, voice: VOICE,
      maxSeconds: MAX_SECONDS, idleTimeoutSeconds: 30, environment: "development",
      budgetScope: "chat-voice-shared", clientRevisionRequired: 8 };
    let reason = "DISABLED";
    try {
      requireDev();
      if (!owner) reason = "OWNER_ONLY";
      else if (!process.env.OPENAI_API_KEY || !limit()) reason = "NOT_CONFIGURED";
      else if (await this.released()) {
        const budget = user ? await this.store.refreshBudget(user) : null;
        if (!budget || budget.blockedByUnknown || budget.remainingMicroUsd < heldCost(MAX_SECONDS) || budget.activeSession)
          reason = "BUDGET_BLOCKED";
        else return { ...base, available: true };
      }
    } catch { reason = "DEV_ONLY"; }
    return { ...base, available: false, reason };
  }
  async requireAvailable(owner: boolean) {
    requireDev();
    if (!owner) throw new ChatError("OWNER_ONLY", 403);
    if (!process.env.OPENAI_API_KEY) throw new ChatError("NOT_CONFIGURED", 503);
    if (!await this.released()) throw new ChatError("HINTFOX_DISABLED", 503);
  }
  async create(user: string, conversation: string, raw: unknown) {
    requireDev();
    const input = createInput.parse(raw);
    const s = await this.store.prepare(user, conversation, input);
    return { sessionId: s.id, conversationId: conversation, state: "prepared", model: MODEL, voice: VOICE,
      transport: "talkhint-live-ws", socketPath: "/chat-hintfox-stream", connectToken: s.token, expiresAt: s.expiresAt,
      maxSeconds: MAX_SECONDS, idleTimeoutSeconds: 30,
      audio: { encoding: "pcm16le", sampleRateHz: 24000, channels: 1, frameMs: 20 }, budget: s.budget };
  }
  async status(user: string, id: string) {
    const row = await this.store.own(user, id);
    return { sessionId: row.id, conversationId: row.conversation_id,
      state: row.state === "admitting" ? row.evidence.phase === "attached" ? "prepared" : row.evidence.phase : row.state,
      endReason: row.end_reason ?? null, lastMessageSequence: row.evidence.lastMessageSequence ?? null,
      budget: await this.store.budget(user), errorCode: row.state === "unknown" ? "USAGE_UNRECONCILED" : null,
      usage: { providerSeconds: row.evidence.providerSeconds ?? null, costMicroUsd: row.evidence.costMicroUsd ?? null,
        kind: "estimate_not_invoice" } };
  }
  attach(ws: WebSocket, row: any) {
    const session = new HintFoxSession(row, ws, this.store, this.factory);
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
