import { randomBytes, randomUUID } from "node:crypto";
import type { Pool, PoolClient } from "pg";
import { ChatError } from "../contracts";
import { AGATA_MAX_SECONDS, AGATA_RATE_MICRO_PER_MINUTE, AGATA_MODEL_HEADROOM_MICRO, AGATA_CALL_FEE_RESERVE_MICRO, dailyLimit, digest } from "./policy";
import { meteredUsageMicro, validRoundQuote, type ChatRoundMeter } from "../roundMeter";
import { safeModelFailure } from "../modelFailure";

const modelTotal = (evidence:any) => Object.values(evidence?.modelRounds??{}).reduce<number>((n,r:any)=>n+r.committedMicro,0);
const retellTotal = (row:any) => row.evidence?.retellReserveMicroUsd??row.reserve_micro_usd;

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
    if (row.agent_id === "hintfox-live-v1") throw new ChatError("NOT_FOUND", 404);
    return row;
  }
  async unresolved(user: string) {
    return (await this.pool.query(`SELECT * FROM chat_agata_sessions
      WHERE user_id=$1 AND state<>'ended' ORDER BY created_at ASC,id ASC LIMIT 1`, [user])).rows[0];
  }
  async admit(user: string, conversation: string, request: string, agent: string, language: string, cardConfirmationVersion?: 1) {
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
      const accounted = (await db.query(`SELECT coalesce(sum(reserve_micro_usd),0)::int AS n,
        bool_or(evidence->>'joined'='true' AND coalesce(evidence->>'modelBudgetRevision','')<>'2') AS legacy
        FROM chat_agata_sessions WHERE user_id=$1 AND day=$2`,[user,day])).rows[0];
      if(accounted.legacy)throw new ChatError("AGATA_MODEL_SPEND_UNRECONCILED",409);
      const spent=accounted.n;
      const seconds = Math.min(AGATA_MAX_SECONDS, Math.floor((limit-spent-AGATA_MODEL_HEADROOM_MICRO-AGATA_CALL_FEE_RESERVE_MICRO) * 60 / AGATA_RATE_MICRO_PER_MINUTE));
      // Retell accepted 60s and rejected a 45s override during Dev preflight.
      if (seconds < 60) throw new ChatError("AGATA_DAILY_BUDGET_REACHED", 429);
      const id = randomUUID(), ticket = randomBytes(32).toString("base64url");
      const retellReserve=Math.ceil(seconds*AGATA_RATE_MICRO_PER_MINUTE/60)+AGATA_CALL_FEE_RESERVE_MICRO;
      await db.query(`INSERT INTO chat_agata_sessions
        (id,user_id,conversation_id,request_id,ticket_hash,day,state,agent_id,max_seconds,reserve_micro_usd,evidence)
        VALUES($1,$2,$3,$4,$5,$6,'admitting',$7,$8,$9,$10::jsonb)`,
      [id, user, conversation, request, digest(ticket), day, agent, seconds,
        retellReserve, JSON.stringify({ language,cardConfirmationVersion,modelBudgetRevision:2,retellReserveMicroUsd:retellReserve,modelRounds:{}, tariff: { reserveMicroPerMinute: AGATA_RATE_MICRO_PER_MINUTE,
          callFeeReserveMicro:AGATA_CALL_FEE_RESERVE_MICRO,includes:"Retell plus gpt-6-sol in Agata voice sessions",
          modelInputMicroPerToken:2.5,modelOutputMicroPerToken:10,kind: "conservative_reserve_not_invoice" } })]);
      return { id, ticket, seconds };
    });
  }
  async byTicket(ticket: string, call: string, check?: (name: string, passed: boolean) => void) {
    const ticketOk = /^[A-Za-z0-9_-]{43}$/.test(ticket), callOk = /^call_[A-Za-z0-9_-]{1,120}$/.test(call);
    check?.("ticket_format", ticketOk); check?.("call_id_format", callOk);
    if (!ticketOk || !callOk) throw new ChatError("UNAUTHORIZED", 401);
    const row = (await this.pool.query(`SELECT * FROM chat_agata_sessions WHERE ticket_hash=$1
      AND state IN ('active','admitting') AND created_at>now()-interval '10 minutes'`, [digest(ticket)])).rows[0];
    check?.("ticket_lookup", !!row);
    if (row?.state === "admitting" && row.call_id == null) throw new ChatError("AGATA_ADMITTING", 409);
    check?.("call_id_binding", !!row && row.call_id === call);
    if (!row || row.call_id !== call) throw new ChatError("UNAUTHORIZED", 401);
    return row;
  }
  async active(id: string, call: string) {
    await this.pool.query("UPDATE chat_agata_sessions SET state='active',call_id=$2 WHERE id=$1 AND state='admitting'", [id, call]);
  }
  async unknown(id: string, reason: string) {
    await this.pool.query(`UPDATE chat_agata_sessions SET state='unknown',
      end_reason=coalesce(evidence->'closeIntent'->>'reason',end_reason,$2)
      WHERE id=$1 AND state<>'ended'`, [id, reason]);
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
    await this.transaction(async db=>{
      await db.query("SELECT pg_advisory_xact_lock(hashtextextended($1,66218))",[row.user_id]);
      const latest=(await db.query("SELECT * FROM chat_agata_sessions WHERE id=$1 AND user_id=$2 FOR UPDATE",[row.id,row.user_id])).rows[0];
      if(!latest)throw new ChatError("NOT_FOUND",404);
      const hasCost=typeof cost==="number"&&Number.isFinite(cost)&&cost>=0;
      const retell=hasCost?Math.max(providerMicro,Math.ceil(ms/60000*AGATA_RATE_MICRO_PER_MINUTE)):retellTotal(latest);
      await db.query(`UPDATE chat_agata_sessions SET state='ended',ended_at=now(),billed_milliseconds=$2,
        provider_cost=$3::jsonb,end_reason=coalesce(evidence->'closeIntent'->>'reason',end_reason,$4),reserve_micro_usd=$5,
        evidence=evidence||$6::jsonb WHERE id=$1`,
      [row.id,ms,JSON.stringify(call.call_cost??null),call.disconnection_reason??"provider_ended",
        retell+modelTotal(latest.evidence),JSON.stringify({retellReserveMicroUsd:retell,retellCostUnreported:!hasCost,
          providerDisconnectReason:call.disconnection_reason??"provider_ended"})]);
    });
    return true;
  }
  modelMeter(user:string,conversation:string,id:string):ChatRoundMeter {
    return {
      reserve:async quote=>this.transaction(async db=>{
        await db.query("SELECT pg_advisory_xact_lock(hashtextextended($1,66218))",[user]);
        const row=(await db.query("SELECT * FROM chat_agata_sessions WHERE id=$1 AND user_id=$2 FOR UPDATE",[id,user])).rows[0];
        if(!row||row.conversation_id!==conversation)throw new ChatError("NOT_FOUND",404);
        if(row.state!=="active")throw new ChatError("AGATA_SESSION_NOT_ACTIVE",409);
        if(row.evidence?.modelBudgetRevision!==2)throw new ChatError("AGATA_MODEL_SPEND_UNRECONCILED",409);
        if(!validRoundQuote(quote))throw new ChatError("AGATA_INVALID_QUOTE",503);
        const committed=Number((await db.query(`SELECT coalesce(sum(reserve_micro_usd),0)::bigint AS n
          FROM chat_agata_sessions WHERE user_id=$1 AND day=$2`,[user,row.day])).rows[0].n);
        if(!dailyLimit()||committed+quote.reserveMicro>dailyLimit())throw new ChatError("AGATA_DAILY_BUDGET_REACHED",429);
        const key=randomUUID(),base=retellTotal(row);
        const modelRounds={...row.evidence?.modelRounds,[key]:{...quote,committedMicro:quote.reserveMicro,state:"held"}};
        await db.query("UPDATE chat_agata_sessions SET reserve_micro_usd=$2,evidence=evidence||$3::jsonb WHERE id=$1",
          [id,base+modelTotal({modelRounds}),JSON.stringify({retellReserveMicroUsd:base,modelRounds})]);
        return key;
      }),
      settle:async(key,receipt)=>{
        const exceeded=await this.transaction(async db=>{
        await db.query("SELECT pg_advisory_xact_lock(hashtextextended($1,66218))",[user]);
        const row=(await db.query("SELECT * FROM chat_agata_sessions WHERE id=$1 AND user_id=$2 FOR UPDATE",[id,user])).rows[0];
        if(!row||row.conversation_id!==conversation||!row.evidence?.modelRounds?.[key])throw new ChatError("NOT_FOUND",404);
        const prior=row.evidence.modelRounds[key];
        if(prior.requestId&&receipt?.requestId&&prior.requestId!==receipt.requestId)throw new ChatError("AGATA_RECEIPT_SCOPE_REJECTED",409);
        if(prior.state==="reported")return false; // idempotent; cannot replace a receipt/refund twice
        const known=meteredUsageMicro(receipt?.usage);
        const failure=safeModelFailure(receipt?.failure);
        const modelRounds={...row.evidence.modelRounds,[key]:{...prior,
          state:known===null?"usage_unavailable":"reported",committedMicro:known===null?prior.committedMicro:Math.max(known,0),
          ...(known!==null?{usage:receipt!.usage}:{}),
          ...(receipt?.requestId&&/^req_[A-Za-z0-9_-]{1,160}$/.test(receipt.requestId)?{requestId:receipt.requestId}:{}),
          ...(receipt?.responseState?{responseState:receipt.responseState}:{}),
          ...(failure?{failure}:{}),
          ...(known!==null&&known>prior.reserveMicro?{quoteExceeded:true}:{})}};
        await db.query("UPDATE chat_agata_sessions SET reserve_micro_usd=$2,evidence=evidence||$3::jsonb WHERE id=$1",
          [id,retellTotal(row)+modelTotal({modelRounds}),JSON.stringify({modelRounds})]);
        if(known!==null&&known>prior.reserveMicro){
          await db.query(`UPDATE chat_agata_sessions SET state=CASE WHEN state='ended' THEN state ELSE 'unknown' END,
            evidence=evidence||'{"modelQuoteViolation":true}'::jsonb WHERE id=$1`,[id]);
          return true;
        }
        return false;
        });
        if(exceeded)throw new ChatError("AGATA_PROVIDER_QUOTE_EXCEEDED",503);
      },
    };
  }
  async budget(user:string,day:string) {
    const rows=(await this.pool.query("SELECT reserve_micro_usd,evidence FROM chat_agata_sessions WHERE user_id=$1 AND day=$2",[user,day])).rows;
    const committed=rows.reduce((n,r)=>n+r.reserve_micro_usd,0);
    const legacy=rows.some(r=>r.evidence?.joined===true&&r.evidence?.modelBudgetRevision!==2);
    const unknown=rows.reduce((n,r)=>n+Object.values(r.evidence?.modelRounds??{}).reduce<number>((s,v:any)=>s+(v.state!=="reported"?v.committedMicro:0),0),0);
    return {limitUsd:dailyLimit()/1e6,committedUsd:committed/1e6,availableUsd:legacy?0:Math.max(0,dailyLimit()-committed)/1e6,
      unreconciledModelSpend:legacy,
      unreportedModelReserveUsd:unknown/1e6,includes:["retell","agata_chat_model"],day,timeZone:"America/Chicago"};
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
  async authorizeCard(db: PoolClient, user: string, conversation: string, session: string,
    message: string, planHash: string, mode: "voice" | "tap") {
    if (mode !== "tap") throw new ChatError("PLAN_BUTTON_REQUIRED", 409);
    const row = (await db.query(`SELECT state,evidence FROM chat_agata_sessions
      WHERE user_id=$1 AND conversation_id=$2 AND id=$3 FOR UPDATE`, [user, conversation, session])).rows[0];
    const e = row?.evidence;
    if (row?.state !== "active" || e?.cardConfirmationVersion !== 1 || e?.joined !== true || e?.readbackComplete !== true ||
      e?.card?.messageId !== message || e?.card?.planHash !== planHash || e?.replyId !== message ||
      !["listening", "speaking"].includes(e?.orbState))
      throw new ChatError("AGATA_READBACK_NOT_CONFIRMED", 409);
    return undefined;
  }
  async played(user: string, conversation: string, reply: string, spoken: string, complete: boolean) {
    await this.pool.query(`UPDATE chat_messages SET usage=coalesce(usage,'{}'::jsonb)||$4::jsonb
      WHERE user_id=$1 AND conversation_id=$2 AND id=$3`,
    [user, conversation, reply, JSON.stringify({ agataPlayback: { spoken, complete, source: "retell_transcript" } })]);
  }
}
