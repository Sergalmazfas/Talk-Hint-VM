import { randomBytes, randomUUID } from "node:crypto";
import type { Pool, PoolClient } from "pg";
import { ChatError } from "../contracts";
import { AGATA_MAX_SECONDS, AGATA_RATE_MICRO_PER_MINUTE, dailyLimit, digest } from "./policy";

export class AgataStore {
  constructor(public pool: Pool) {}
  private async transaction<T>(fn: (db: PoolClient) => Promise<T>) {
    const db = await this.pool.connect();
    try { await db.query("BEGIN"); const value = await fn(db); await db.query("COMMIT"); return value; }
    catch (e) { await db.query("ROLLBACK"); throw e; } finally { db.release(); }
  }
  async own(user: string, id: string) {
    const row = (await this.pool.query("SELECT * FROM chat_agata_sessions WHERE user_id=$1 AND id=$2", [user, id])).rows[0];
    if (!row) throw new ChatError("NOT_FOUND", 404);
    return row;
  }
  async admit(user: string, conversation: string, request: string, agent: string, language: string) {
    const limit = dailyLimit();
    if (!limit) throw new ChatError("AGATA_BUDGET_NOT_CONFIGURED", 503);
    return this.transaction(async db => {
      await db.query("SELECT pg_advisory_xact_lock(hashtextextended($1,66218))", [user]);
      const owned = await db.query("SELECT id FROM chat_conversations WHERE id=$1 AND user_id=$2", [conversation, user]);
      if (!owned.rowCount) throw new ChatError("NOT_FOUND", 404);
      const previous = await db.query("SELECT id FROM chat_agata_sessions WHERE user_id=$1 AND request_id=$2", [user, request]);
      if (previous.rowCount) throw new ChatError("AGATA_SESSION_ALREADY_CREATED", 409);
      const active = await db.query("SELECT id FROM chat_agata_sessions WHERE user_id=$1 AND state<>'ended' LIMIT 1", [user]);
      if (active.rowCount) throw new ChatError("AGATA_SESSION_UNRECONCILED", 409);
      const day = new Intl.DateTimeFormat("en-CA", { timeZone: "America/Chicago" }).format(new Date());
      const spent = (await db.query("SELECT coalesce(sum(reserve_micro_usd),0)::int AS n FROM chat_agata_sessions WHERE user_id=$1 AND day=$2",
        [user, day])).rows[0].n;
      const seconds = Math.min(AGATA_MAX_SECONDS, Math.floor((limit - spent) * 60 / AGATA_RATE_MICRO_PER_MINUTE));
      // Retell accepted 60s and rejected a 45s override during Dev preflight.
      if (seconds < 60) throw new ChatError("AGATA_DAILY_BUDGET_REACHED", 429);
      const id = randomUUID(), ticket = randomBytes(32).toString("base64url");
      await db.query(`INSERT INTO chat_agata_sessions
        (id,user_id,conversation_id,request_id,ticket_hash,day,state,agent_id,max_seconds,reserve_micro_usd,evidence)
        VALUES($1,$2,$3,$4,$5,$6,'admitting',$7,$8,$9,$10::jsonb)`,
      [id, user, conversation, request, digest(ticket), day, agent, seconds,
        Math.ceil(seconds * AGATA_RATE_MICRO_PER_MINUTE / 60), JSON.stringify({ language, tariff: { reserveMicroPerMinute: AGATA_RATE_MICRO_PER_MINUTE,
          includes: "Retell voice infrastructure and Merritt only; chat model usage is recorded separately", kind: "conservative_reserve_not_invoice" } })]);
      return { id, ticket, seconds };
    });
  }
  async byTicket(ticket: string, call: string) {
    if (!/^[A-Za-z0-9_-]{43}$/.test(ticket) || !/^call_[A-Za-z0-9_-]{1,120}$/.test(call)) throw new ChatError("UNAUTHORIZED", 401);
    const row = (await this.pool.query(`SELECT * FROM chat_agata_sessions WHERE ticket_hash=$1
      AND state IN ('active','admitting') AND created_at>now()-interval '10 minutes'`, [digest(ticket)])).rows[0];
    if (row?.state === "admitting" && row.call_id == null) throw new ChatError("AGATA_ADMITTING", 409);
    if (!row || row.call_id !== call) throw new ChatError("UNAUTHORIZED", 401);
    return row;
  }
  async active(id: string, call: string) {
    await this.pool.query("UPDATE chat_agata_sessions SET state='active',call_id=$2 WHERE id=$1 AND state='admitting'", [id, call]);
  }
  async unknown(id: string, reason: string) {
    await this.pool.query("UPDATE chat_agata_sessions SET state='unknown',end_reason=$2 WHERE id=$1 AND state<>'ended'", [id, reason]);
  }
  async evidence(id: string, patch: any) {
    await this.pool.query("UPDATE chat_agata_sessions SET evidence=evidence||$2::jsonb WHERE id=$1", [id, JSON.stringify(patch)]);
  }
  async settle(row: any, call: any) {
    if (call.call_id !== row.call_id || call.agent_id !== row.agent_id || call.call_type !== "web_call")
      throw new ChatError("AGATA_CALL_SCOPE_REJECTED", 403);
    if (!["ended", "error", "not_connected"].includes(call.call_status)) return false;
    const ms = call.duration_ms;
    if (!Number.isSafeInteger(ms) || ms < 0) return false; // unknown usage is not free
    // Retell combined_cost is in cents and can include per-call analysis fees beyond voice minutes.
    const cost = call.call_cost?.combined_cost;
    const providerMicro = typeof cost==="number"&&Number.isFinite(cost)&&cost>=0 ? Math.ceil(cost*10000) : 0;
    await this.pool.query(`UPDATE chat_agata_sessions SET state='ended',ended_at=now(),billed_milliseconds=$2,
      provider_cost=$3::jsonb,end_reason=coalesce(end_reason,$4),reserve_micro_usd=$5 WHERE id=$1`,
    [row.id, ms, JSON.stringify(call.call_cost ?? null), call.disconnection_reason ?? "provider_ended",
      Math.max(providerMicro,Math.ceil(ms / 60000 * AGATA_RATE_MICRO_PER_MINUTE))]);
    return true;
  }
  async voiceApproval(user: string, conversation: string, reply: string) {
    const rows = (await this.pool.query(`SELECT evidence FROM chat_agata_sessions
      WHERE user_id=$1 AND conversation_id=$2 AND evidence->>'replyId'=$3
      ORDER BY created_at DESC LIMIT 1`, [user, conversation, reply])).rows;
    if (!rows.length) return; // old ElevenLabs path is unchanged until native migration
    const approval = rows[0].evidence;
    if (approval.approvalReady !== true || Date.now() - Number(approval.approvalAt) > 60000)
      throw new ChatError("AGATA_READBACK_NOT_CONFIRMED", 409);
  }
  async played(user: string, conversation: string, reply: string, spoken: string, complete: boolean) {
    await this.pool.query(`UPDATE chat_messages SET usage=coalesce(usage,'{}'::jsonb)||$4::jsonb
      WHERE user_id=$1 AND conversation_id=$2 AND id=$3`,
    [user, conversation, reply, JSON.stringify({ agataPlayback: { spoken, complete, source: "retell_transcript" } })]);
  }
}
