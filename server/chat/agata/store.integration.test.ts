import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { Pool } from "pg";
import { randomUUID } from "node:crypto";
import { AgataStore } from "./store";
import { ChatRepository } from "../repository";
import { sendMessage } from "../contracts";
import { quoteModelRound } from "../roundMeter";
import { ChatService } from "../service";

describe.skipIf(process.env.CHAT_DB_TESTS !== "1")("Agata Dev PostgreSQL reservations and owner isolation, no paid providers", () => {
  const user = `__agata_test_${randomUUID()}`, other = `__agata_other_${randomUUID()}`;
  let pool: Pool, store: AgataStore, conversation: string;
  beforeAll(async () => {
    if (process.env.NODE_ENV !== "test") throw Error("TEST_DB_ONLY");
    vi.stubEnv("CHAT_AGATA_DAILY_USD","0.53");
    pool = new Pool({ connectionString: process.env.DATABASE_URL, connectionTimeoutMillis: 5000 });
    store = new AgataStore(pool);
    conversation = (await new ChatRepository(pool).create(user, randomUUID())).id;
  });
  afterAll(async () => {
    await pool.query("DELETE FROM chat_agata_sessions WHERE user_id=ANY($1::text[])", [[user,other]]);
    await pool.query("DELETE FROM chat_messages WHERE user_id=ANY($1::varchar[])", [[user,other]]);
    await pool.query("DELETE FROM chat_conversations WHERE user_id=ANY($1::varchar[])", [[user,other]]);
    await pool.end(); vi.unstubAllEnvs();
  });
  it("rejects another user's conversation even when their valid request has spending allowance", async () => {
    await expect(store.admit(other, conversation, randomUUID(), "agent_agata","ru")).rejects.toThrow("NOT_FOUND");
  });
  let session: Awaited<ReturnType<AgataStore["admit"]>>;
  it("serializes concurrent starts across store instances and reserves the full possible duration", async () => {
    const result = await Promise.allSettled([store.admit(user,conversation,randomUUID(),"agent_agata","ru"),
      new AgataStore(pool).admit(user,conversation,randomUUID(),"agent_agata","es")]);
    expect(result.filter(r=>r.status==="fulfilled")).toHaveLength(1);
    session=(result.find(r=>r.status==="fulfilled") as PromiseFulfilledResult<typeof session>).value;
    expect(session.seconds).toBe(60);
    const row=await store.own(user,session.id);
    expect(row.reserve_micro_usd).toBe(130000);
    expect(row.ticket_hash).not.toBe(session.ticket);
    await expect(store.own(other,session.id)).rejects.toThrow("NOT_FOUND");
    await expect(store.byTicket(session.ticket,"call_unknown")).rejects.toThrow("AGATA_ADMITTING");
    await store.active(session.id,"call_test");
    await expect(store.byTicket(session.ticket,"call_unknown")).rejects.toThrow("UNAUTHORIZED");
  });
  it("lost provider response keeps the full reserve and blocks another start", async () => {
    await store.unknown(session.id,"admission_outcome_unknown");
    await expect(store.admit(user,conversation,randomUUID(),"agent_agata","en")).rejects.toThrow("AGATA_SESSION_UNRECONCILED");
    expect((await store.own(user,session.id)).reserve_micro_usd).toBe(130000);
  });
  it("rejects wrong provider ownership, unknown duration and incomplete readback without weakening checks", async () => {
    await pool.query("UPDATE chat_agata_sessions SET call_id='call_test' WHERE id=$1",[session.id]);
    const row=await store.own(user,session.id);
    await expect(store.settle(row,{call_id:"call_test",agent_id:"agent_katya",call_type:"web_call"}))
      .rejects.toThrow("AGATA_CALL_SCOPE_REJECTED");
    expect(await store.settle(row,{call_id:"call_test",agent_id:"agent_agata",call_type:"web_call",call_status:"ended"})).toBe(false);
    await store.evidence(session.id,{replyId:"reply",approvalReady:false});
    await expect(store.voiceApproval(user,conversation,"reply")).rejects.toThrow("AGATA_READBACK_NOT_CONFIRMED");
    await store.evidence(session.id,{approvalReady:true,approvalAt:Date.now()-61000});
    await expect(store.voiceApproval(user,conversation,"reply")).rejects.toThrow("AGATA_READBACK_NOT_CONFIRMED");
    await store.evidence(session.id,{approvalReady:true,approvalAt:Date.now()});
    await expect(store.voiceApproval(user,conversation,"reply")).resolves.toBeUndefined();
  });
  it("records provider duration/cost separately from conservative reserve and enforces daily allowance", async () => {
    const row=await store.own(user,session.id);
    expect(await store.settle(row,{call_id:"call_test",agent_id:"agent_agata",call_type:"web_call",
      call_status:"ended",duration_ms:60000,call_cost:{combined_cost:7},disconnection_reason:"agent_hangup"})).toBe(true);
    const ended=await store.own(user,session.id);
    expect(ended.state).toBe("ended");expect(ended.billed_milliseconds).toBe(60000);
    expect(ended.provider_cost).toEqual({combined_cost:7});
    await expect(store.admit(user,conversation,randomUUID(),"agent_agata","en")).rejects.toThrow("AGATA_DAILY_BUDGET_REACHED");
  });
  it("does not undercount provider per-call fees on a short session",async()=>{
    const row=await store.own(user,session.id);
    await store.settle(row,{call_id:"call_test",agent_id:"agent_agata",call_type:"web_call",
      call_status:"ended",duration_ms:8000,call_cost:{combined_cost:3.0133336}});
    expect((await store.own(user,session.id)).reserve_micro_usd).toBe(30134);
  });
  it("retains superseded capture for audit but hides it from normal chat and model history; refuses cross-user mutation",async()=>{
    const repo=new ChatRepository(pool);
    const first=await repo.accept(user,conversation,sendMessage.parse({clientRequestId:randomUUID(),text:"Hola.",mode:"voice"}),true);
    await repo.claim(user,first.reply.id);
    await expect(repo.supersedeAgataTurn(user,conversation,first.message.id,first.reply.id)).rejects.toThrow("AGATA_TURN_REVISION_REJECTED");
    await repo.save(user,first.reply.id,"","interrupted");
    await expect(repo.supersedeAgataTurn(other,conversation,first.message.id,first.reply.id)).rejects.toThrow("AGATA_TURN_REVISION_REJECTED");
    await repo.supersedeAgataTurn(user,conversation,first.message.id,first.reply.id);
    expect((await repo.messages(user,conversation)).messages).toEqual([]);
    expect((await repo.messages(user,conversation,undefined,true)).messages).toEqual([]);
    const audit=await pool.query("SELECT status,usage FROM chat_messages WHERE user_id=$1",[user]);
    expect(audit.rows).toHaveLength(2);expect(audit.rows.every(r=>r.status==="interrupted"&&r.usage.agataSuperseded)).toBe(true);
  });
  it("database constraint rejects cross-user session bindings independently of app validation", async () => {
    await expect(pool.query(`INSERT INTO chat_agata_sessions
      (id,user_id,conversation_id,request_id,ticket_hash,day,state,agent_id,max_seconds,reserve_micro_usd)
      VALUES($1,$2,$3,$4,$5,'test','ended','agent_agata',60,0)`,
      [randomUUID(),other,conversation,randomUUID(),randomUUID()])).rejects.toMatchObject({code:"23503"});
  });
  let metered:Awaited<ReturnType<AgataStore["admit"]>>,receiptKey:string;
  const quote=quoteModelRound({model:"gpt-6-sol",max_output_tokens:6000,input:[{role:"user",content:"Hello"}]});
  it("reserves one common allowance before concurrent model requests across store instances",async()=>{
    vi.stubEnv("CHAT_AGATA_DAILY_USD","1");
    metered=await store.admit(user,conversation,randomUUID(),"agent_agata","ru");
    await store.active(metered.id,"call_metered");
    const used=(await store.budget(user,(await store.own(user,metered.id)).day)).committedUsd;
    vi.stubEnv("CHAT_AGATA_DAILY_USD",String(used+quote.reserveMicro*1.5/1e6));
    const concurrent=await Promise.allSettled([store.modelMeter(user,conversation,metered.id).reserve(quote),
      new AgataStore(pool).modelMeter(user,conversation,metered.id).reserve(quote)]);
    expect(concurrent.filter(r=>r.status==="fulfilled")).toHaveLength(1);
    expect((concurrent.find(r=>r.status==="rejected") as PromiseRejectedResult).reason.message).toBe("AGATA_DAILY_BUDGET_REACHED");
    receiptKey=(concurrent.find(r=>r.status==="fulfilled") as PromiseFulfilledResult<string>).value;
    await expect(store.modelMeter(other,conversation,metered.id).reserve(quote)).rejects.toThrow("NOT_FOUND");
  });
  it("keeps an unreported model round reserved after cancellation/restart, then settles an actual receipt exactly once",async()=>{
    const meter=new AgataStore(pool).modelMeter(user,conversation,metered.id);
    await meter.settle(receiptKey,{requestId:"req_fixture"});
    await meter.settle(receiptKey);
    const row=await store.own(user,metered.id);
    expect(row.evidence.modelRounds[receiptKey].state).toBe("usage_unavailable");
    expect(row.evidence.modelRounds[receiptKey].requestId).toBe("req_fixture");
    expect(row.reserve_micro_usd).toBe(530000+quote.reserveMicro);
    expect((await store.budget(user,row.day)).unreportedModelReserveUsd).toBe(quote.reserveMicro/1e6);
    await meter.settle(receiptKey,{usage:{input_tokens:100,output_tokens:10},requestId:"req_fixture"});
    expect((await store.own(user,metered.id)).reserve_micro_usd).toBe(530350);
    await expect(meter.settle(receiptKey,{usage:{input_tokens:0,output_tokens:0},requestId:"req_other"})).rejects.toThrow("AGATA_RECEIPT_SCOPE_REJECTED");
    await meter.settle(receiptKey,{usage:{input_tokens:0,output_tokens:0}});
    expect((await store.own(user,metered.id)).reserve_micro_usd).toBe(530350);
  });
  it("provider settlement and model cancellation cannot erase each other's money; final receipts work after call end",async()=>{
    vi.stubEnv("CHAT_AGATA_DAILY_USD","1");
    const meter=store.modelMeter(user,conversation,metered.id),key=await meter.reserve(quote);
    const stale=await store.own(user,metered.id);
    await Promise.all([store.settle(stale,{call_id:"call_metered",agent_id:"agent_agata",call_type:"web_call",
      call_status:"ended",duration_ms:10000,call_cost:{combined_cost:3}}),meter.settle(key)]);
    const ended=await store.own(user,metered.id);
    expect(ended.state).toBe("ended");
    expect(ended.reserve_micro_usd).toBe(30350+quote.reserveMicro);
    await meter.settle(key,{usage:{input_tokens:200,output_tokens:30}});
    expect((await store.own(user,metered.id)).reserve_micro_usd).toBe(31150);
    await expect(meter.reserve(quote)).rejects.toThrow("AGATA_SESSION_NOT_ACTIVE");
  });
  it("ordinary text still completes with the voice budget disabled, without any model network request",async()=>{
    vi.stubEnv("CHAT_AGATA_DAILY_USD","0");
    await expect(store.admit(user,conversation,randomUUID(),"agent_agata","ru")).rejects.toThrow("AGATA_BUDGET_NOT_CONFIGURED");
    const repo=new ChatRepository(pool);
    const service=new ChatService(repo,{available:()=>true,async *generate(){yield{text:"Текст работает",complete:true};}} as any,{} as any);
    const sent=await service.send(user,conversation,sendMessage.parse({clientRequestId:randomUUID(),text:"Продолжим текстом"}));
    let reply=await repo.one(user,conversation,sent.reply.id);
    for(let n=0;n<60&&["queued","generating"].includes(reply.status);n++){
      await new Promise(r=>setTimeout(r,20));reply=await repo.one(user,conversation,sent.reply.id);
    }
    expect(reply.status).toBe("complete");expect(reply.text).toBe("Текст работает");
  });
  it("does not pretend pre-meter legacy model spend is zero",async()=>{
    vi.stubEnv("CHAT_AGATA_DAILY_USD","5");
    await pool.query(`UPDATE chat_agata_sessions SET evidence=(evidence-'modelBudgetRevision')||'{"joined":true}'::jsonb WHERE id=$1`,[session.id]);
    await expect(store.admit(user,conversation,randomUUID(),"agent_agata","ru")).rejects.toThrow("AGATA_MODEL_SPEND_UNRECONCILED");
    const snapshot=await store.budget(user,(await store.own(user,session.id)).day);
    expect(snapshot.unreconciledModelSpend).toBe(true);expect(snapshot.availableUsd).toBe(0);
  });
  it("preserves the primary close reason through unknown cleanup and later manual_stopped receipt", async () => {
    await pool.query("UPDATE chat_agata_sessions SET state='active',end_reason=NULL WHERE id=$1", [metered.id]);
    await store.evidence(metered.id, { closeIntent: { reason: "silence_30s", stage: "session", responseId: 22 } });
    await store.unknown(metered.id, "stop_not_reconciled");
    expect((await store.own(user, metered.id)).end_reason).toBe("silence_30s");
    const before = await store.own(user, metered.id);
    await store.settle(before, { call_id: "call_metered", agent_id: "agent_agata", call_type: "web_call",
      call_status: "ended", duration_ms: 10000, call_cost: { combined_cost: 3 }, disconnection_reason: "manual_stopped" });
    await store.unknown(metered.id, "stop_not_reconciled");
    const after = await store.own(user, metered.id);
    expect(after.end_reason).toBe("silence_30s");
    expect(after.evidence.providerDisconnectReason).toBe("manual_stopped");
    expect(after.reserve_micro_usd).toBe(before.reserve_micro_usd);
  });
});
