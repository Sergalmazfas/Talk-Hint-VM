import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { Pool } from "pg";
import { randomUUID } from "node:crypto";
import { AgataStore } from "./store";
import { ChatRepository } from "../repository";
import { sendMessage } from "../contracts";

describe.skipIf(process.env.CHAT_DB_TESTS !== "1")("Agata Dev PostgreSQL reservations and owner isolation, no paid providers", () => {
  const user = `__agata_test_${randomUUID()}`, other = `__agata_other_${randomUUID()}`;
  let pool: Pool, store: AgataStore, conversation: string;
  beforeAll(async () => {
    if (process.env.NODE_ENV !== "test") throw Error("TEST_DB_ONLY");
    vi.stubEnv("CHAT_AGATA_DAILY_USD","0.1");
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
    expect(row.reserve_micro_usd).toBe(100000);
    expect(row.ticket_hash).not.toBe(session.ticket);
    await expect(store.own(other,session.id)).rejects.toThrow("NOT_FOUND");
    await expect(store.byTicket(session.ticket,"call_unknown")).rejects.toThrow("AGATA_ADMITTING");
    await store.active(session.id,"call_test");
    await expect(store.byTicket(session.ticket,"call_unknown")).rejects.toThrow("UNAUTHORIZED");
  });
  it("lost provider response keeps the full reserve and blocks another start", async () => {
    await store.unknown(session.id,"admission_outcome_unknown");
    await expect(store.admit(user,conversation,randomUUID(),"agent_agata","en")).rejects.toThrow("AGATA_SESSION_UNRECONCILED");
    expect((await store.own(user,session.id)).reserve_micro_usd).toBe(100000);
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
});
