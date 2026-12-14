import type { Pool } from "pg";
import type WebSocket from "ws";
import { WebSocketServer } from "ws";
import type { IncomingMessage } from "node:http";
import type { Duplex } from "node:stream";
import { ChatError } from "../contracts";
import type { ChatService } from "../service";
import { phoneContextSchema } from "../context";
import { AgataStore } from "./store";
import { AgataProvider } from "./provider";
import { AgataBridge } from "./bridge";
import { sessionInput } from "./policy";
import { RetellApiError, retellFailure } from "../../secretaryLab/retellApi";
import { AgataWsTrace } from "./wsTrace";
import { voiceLifecycle } from "../voiceLifecycle";

export class AgataRuntime {
  readonly store: AgataStore;
  private active = new Map<string, AgataBridge>();
  constructor(pool: Pool, private chat: ChatService, readonly provider = new AgataProvider()) {
    this.store = new AgataStore(pool);
    voiceLifecycle(pool).register("agata", (user, id) => this.stop(user, id));
  }
  async create(user: string, conversation: string, origin: string, raw: unknown) {
    const input = sessionInput.parse(raw);
    if (input.context !== undefined) phoneContextSchema.parse(input.context);
    await this.chat.repo.messages(user, conversation);
    if (!process.env.OPENAI_API_KEY || !process.env.RETELL_API_KEY) throw new ChatError("NOT_CONFIGURED", 503);
    return voiceLifecycle(this.store.pool).start(user, input.clientRequestId,
      () => this.createAfterClose(user, conversation, origin, raw));
  }
  private async createAfterClose(user: string, conversation: string, origin: string, raw: unknown) {
    const input = sessionInput.parse(raw);
    if (input.context !== undefined) phoneContextSchema.parse(input.context);
    // Check ownership BEFORE any provider request.
    await this.chat.repo.messages(user, conversation);
    const agent = await this.provider.configured(this.store, origin);
    const session = await this.store.admit(user, conversation, input.clientRequestId, agent, input.language, input.cardConfirmationVersion);
    if (input.context) await this.store.evidence(session.id, { context: input.context });
    try {
      await this.store.evidence(session.id, { providerAttempted: true });
      const call = await this.provider.create(agent, { ...session, language: input.language });
      if (!/^call_[A-Za-z0-9_-]+$/.test(call.call_id ?? "") || typeof call.access_token !== "string" ||
        !Array.isArray(call.ice_servers) || (call.agent_id && call.agent_id !== agent))
        throw new ChatError("AGATA_PROVIDER_RESPONSE_INVALID", 502);
      await this.store.active(session.id, call.call_id);
      console.info("[AgataWS]", JSON.stringify({ event: "created", sessionId: session.id, callId: call.call_id }));
      return { sessionId: session.id, conversationId: conversation, callId: call.call_id,
        accessToken: call.access_token, iceServers: call.ice_servers, expiresAt: call.expires_at,
        maxSeconds: session.seconds, persona: "Агата", transport: "retell-native-webrtc" };
    } catch (e) {
      const failure = retellFailure(e);
      await this.store.evidence(session.id, { admissionFailure: { ...failure,
        status: e instanceof RetellApiError ? e.status : null,
        code: e instanceof ChatError ? e.code : "RETELL_REQUEST_FAILED" } });
      if (e instanceof RetellApiError && [400,401,402,403,404,422,429].includes(e.status)) {
        await this.store.pool.query(`UPDATE chat_agata_sessions SET state='ended',ended_at=now(),
          reserve_micro_usd=0,end_reason='provider_rejected' WHERE id=$1 AND state='admitting'`,[session.id]);
        throw new ChatError("AGATA_ADMISSION_REJECTED",502);
      }
      // A lost response may still represent a paid live call. Do not retry/refund.
      await this.store.unknown(session.id, "admission_outcome_unknown");
      throw new ChatError("AGATA_ADMISSION_UNKNOWN_NO_RETRY", 503);
    }
  }
  async status(user: string, id: string) {
    const row = await this.store.own(user, id);
    return { sessionId: row.id, conversationId: row.conversation_id, state: row.state,
      replyId: row.evidence?.replyId ?? null,
      orbState: row.evidence?.orbState ?? "connecting", card: row.evidence?.card ?? null,
      readbackComplete: row.state === "active" && row.evidence?.cardConfirmationVersion === 1 && row.evidence?.readbackComplete === true,
      approvalReady: row.state === "active" && row.evidence?.cardConfirmationVersion === 1 && row.evidence?.readbackComplete === true &&
        row.evidence?.approvalReady === true && Number.isFinite(Number(row.evidence.approvalAt)) &&
        Date.now() >= Number(row.evidence.approvalAt) && Date.now() - Number(row.evidence.approvalAt) < 60000,
      billedMilliseconds: row.billed_milliseconds, reserveMicroUsd: row.reserve_micro_usd,
      providerCost: row.provider_cost, endReason: row.evidence?.closeIntent?.reason ?? row.end_reason,
      budgetExceeded:row.evidence?.budgetExceeded===true,voiceErrorCode:row.evidence?.voiceErrorCode??null,
      budget:await this.store.budget(user,row.day) };
  }
  async joined(user: string, id: string) {
    const row = await this.store.own(user, id);
    if (row.state !== "active") throw new ChatError("AGATA_SESSION_NOT_ACTIVE", 409);
    await this.store.evidence(id, { joined: true, orbState: "listening" });
    console.info("[AgataWS]", JSON.stringify({ event: "native_joined", sessionId: id, callId: row.call_id }));
  }
  async stop(user: string, id: string) {
    const row = await this.store.own(user, id);
    if (row.state === "ended") return this.status(user, id);
    const bridge = this.active.get(id);
    console.info("[AgataWS]", JSON.stringify({ event: "native_stop", sessionId: id,
      callId: row.call_id, activeBridge: !!bridge }));
    if (bridge) await bridge.finish("user_closed");
    else if (row.call_id) {
      try {
        // Validate provider ownership before any stop operation.
        const call = await this.provider.get(row.call_id);
        if (call.agent_id !== row.agent_id || call.call_type !== "web_call")
          throw new ChatError("AGATA_CALL_SCOPE_REJECTED", 403);
        await this.provider.stop(row.call_id);
        if (!await this.store.settle(row, await this.provider.get(row.call_id)))
          await this.store.unknown(id, "stop_not_reconciled");
      } catch { await this.store.unknown(id, "stop_not_reconciled"); }
    }
    return this.status(user, id);
  }
  async reconcile(user: string, id: string) {
    const row = await this.store.own(user, id);
    if (row.call_id && row.state !== "ended") await this.store.settle(row, await this.provider.get(row.call_id));
    return this.status(user, id);
  }
  // Explicit recovery only: read an existing provider receipt, never create/stop
  // a call, retry admission, or clear a hold just because the session is old.
  async recover(user: string) {
    const row = await this.store.unresolved(user);
    if (!row) return { state: "ready" };
    if (!row.call_id) return { state: "review_required" };
    let call;
    try { call = await this.provider.get(row.call_id); }
    catch { throw new ChatError("AGATA_RECOVERY_UNAVAILABLE", 503); }
    if (call.call_id !== row.call_id || call.agent_id !== row.agent_id || call.call_type !== "web_call")
      throw new ChatError("AGATA_CALL_SCOPE_REJECTED", 403);
    if (!["ended", "error", "not_connected"].includes(call.call_status)) return { state: "blocked" };
    const cost = call.call_cost?.combined_cost;
    if (!Number.isSafeInteger(call.duration_ms) || call.duration_ms < 0 ||
        typeof cost !== "number" || !Number.isFinite(cost) || cost < 0 ||
        (row.evidence?.joined === true && row.evidence?.modelBudgetRevision !== 2))
      return { state: "review_required" };
    await this.store.settle(row, call);
    return { state: await this.store.unresolved(user) ? "blocked" : "ready" };
  }
  async attach(socket: WebSocket, ticket: string, callId: string,
    trace = new AgataWsTrace(undefined, callId)) {
    let row: any;
    // Retell can open the socket before Create Web Call has returned.
    for (let i = 0; i < 16; i++) {
      try { row = await this.store.byTicket(ticket, callId, (name, passed) => trace.check(name, passed)); break; }
      catch (e) {
        if (!(e instanceof ChatError) || e.code !== "AGATA_ADMITTING") { trace.failure("ticket", e); break; }
        trace.event("admission_pending", { attempt: i + 1 });
        await new Promise(resolve => setTimeout(resolve, 200));
      }
    }
    if (!row || socket.readyState !== 1) { trace.close(socket, 1008, "Unauthorized"); return; }
    const db = await this.store.pool.connect();
    let released = false;
    const release = () => {
      if (released) return; released = true;
      this.active.delete(row.id);
      void db.query("SELECT pg_advisory_unlock(hashtextextended($1,66219))", [row.id]).catch(() => {})
        .finally(() => db.release());
    };
    try {
      const locked = (await db.query("SELECT pg_try_advisory_lock(hashtextextended($1,66219)) AS ok", [row.id])).rows[0].ok;
      trace.check("session_lock", locked);
      if (!locked) { release(); trace.close(socket, 1008, "Session busy"); return; }
      const call = await this.provider.get(callId);
      trace.check("provider_call_id", call.call_id === callId);
      trace.check("agent_id", call.agent_id === row.agent_id);
      trace.check("web_call", call.call_type === "web_call");
      trace.check("metadata_binding", call.metadata?.talkhint_agata_session === undefined ||
        call.metadata.talkhint_agata_session === row.id);
      // basic_attributes_only can omit metadata from Get Call. Binding comes from the secret
      // ticket + server-persisted call_id/user/conversation, never client/provider metadata.
      if (call.call_id !== callId || call.agent_id !== row.agent_id || call.call_type !== "web_call" ||
          (call.metadata?.talkhint_agata_session !== undefined && call.metadata.talkhint_agata_session !== row.id))
        throw new ChatError("AGATA_CALL_SCOPE_REJECTED", 403);
      // A process/socket reconnect has no in-memory playback evidence.
      await this.store.evidence(row.id, {card:null,readbackComplete:false,approvalReady:false,orbState:"listening"});
      const bridge = new AgataBridge(socket, row, this.chat, this.store, this.provider, release, trace);
      trace.event("admitted", { sessionId: row.id, joined: row.evidence?.joined === true });
      this.active.set(row.id, bridge); bridge.start();
    } catch (error) { trace.failure("admission", error); release(); trace.close(socket, 1008, "Session rejected"); }
  }
}
let loader: (() => Promise<AgataRuntime>) | undefined;
export function configureAgataLoader(load: () => Promise<AgataRuntime>) { loader = load; }
const sockets = new WebSocketServer({ noServer: true, maxPayload: 256 * 1024 });
export async function upgradeAgata(req: IncomingMessage, socket: Duplex, head: Buffer) {
  const match = /^\/chat-agata-engine\/([A-Za-z0-9_-]{43})\/(call_[A-Za-z0-9_-]{1,120})$/.exec(req.url ?? "");
  const trace = new AgataWsTrace(req.url, match?.[2]); trace.requested();
  let upgraded = false;
  socket.once("close", () => {
    if (!upgraded) trace.event("transport_closed_before_upgrade", { initiator: "unknown_or_preupgrade_rejection" });
  });
  socket.once("error", error => trace.failure("transport", error));
  trace.check("route", !!match); trace.check("loader", !!loader);
  if (!match || !loader) { trace.event("transport_destroyed", { initiator: "server", reason: !match ? "route_mismatch" : "loader_missing" }); socket.destroy(); return; }
  try {
    const runtime = await loader();
    sockets.handleUpgrade(req, socket, head, ws => {
      upgraded = true;
      trace.event("upgraded", { status: 101 }); trace.observe(ws);
      void runtime.attach(ws, match[1], match[2], trace).catch(error => {
        trace.failure("attach", error); trace.close(ws, 1011, "Unavailable");
      });
    });
  } catch (error) { trace.failure("upgrade", error); trace.event("transport_destroyed", { initiator: "server" }); socket.destroy(); }
}
