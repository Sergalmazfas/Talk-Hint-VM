import { randomUUID } from "node:crypto";
import { Pool } from "pg";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { ChatRepository } from "../repository";
import { ChatService } from "../service";
import { sendMessage } from "../contracts";
import { proposedPlan } from "../plans";
import { AgataStore } from "./store";

/** Real PostgreSQL transaction/locking, entirely synthetic cards, no paid transports. */
describe.skipIf(process.env.CHAT_DB_TESTS !== "1")("Agata card consent in PostgreSQL", () => {
  let pool: Pool;
  const users: string[] = [];
  beforeAll(() => {
    if (process.env.NODE_ENV !== "test") throw Error("TEST_DB_ONLY");
    pool = new Pool({ connectionString: process.env.DATABASE_URL, connectionTimeoutMillis: 5000 });
  });
  afterAll(async () => {
    if (!pool) return;
    await pool.query("DELETE FROM chat_agata_sessions WHERE user_id=ANY($1::text[])", [users]);
    await pool.query("DELETE FROM chat_messages WHERE user_id=ANY($1::varchar[])", [users]);
    await pool.query("DELETE FROM chat_conversations WHERE user_id=ANY($1::varchar[])", [users]);
    await pool.end();
  });
  async function fixture(executor: "hint" | "secretary" = "hint") {
    const user = `__agata_card_${randomUUID()}`; users.push(user);
    const repo = new ChatRepository(pool), store = new AgataStore(pool);
    const conversation = (await repo.create(user, randomUUID())).id;
    const pair = await repo.accept(user, conversation, sendMessage.parse({
      clientRequestId: randomUUID(), text: "Prepare a plan", mode: "voice",
    }), true);
    await repo.claim(user, pair.reply.id);
    const action = proposedPlan({ goal: "Ask availability in Tulsa", executor, language: "en",
      targetPhone: "+14055550123", ownerFacts: ["a2@example.com"], sayAsk: ["Ask price"],
      expectedQuestions: [], unknowns: [], disclosurePolicy: {allowed: [], forbidden: ["Do not pay"]} });
    action.voiceTransport = "agata";
    await repo.save(user, pair.reply.id, "Readback", "complete", null, {action});
    const session = randomUUID();
    const evidence = {joined: true, cardConfirmationVersion: 1, replyId: pair.reply.id, orbState: "listening",
      card: {messageId: pair.reply.id, planHash: action.planHash}, readbackComplete: true,
      approvalReady: true, approvalAt: Date.now(), approvalText: "Yes"};
    await pool.query(`INSERT INTO chat_agata_sessions
      (id,user_id,conversation_id,request_id,ticket_hash,day,state,agent_id,max_seconds,reserve_micro_usd,evidence)
      VALUES($1,$2,$3,$4,$5,'test','active','agent_fixture',60,0,$6::jsonb)`,
    [session,user,conversation,randomUUID(),randomUUID(),JSON.stringify(evidence)]);
    const backend = { saveHint: vi.fn(async () => ({id:"saved",status:"ready"})),
      reviewSecretary: vi.fn(async () => ({phoneNumber:action.plan.targetPhone!,instruction:"signed plan",confirmationToken:"fixture"})) };
    const service = new ChatService(repo, {} as any, {} as any, backend);
    service.agata = {store} as any;
    const confirm = (mode: "voice" | "tap" = "tap", as = user) => service.confirmPlan(
      as, conversation, pair.reply.id, action.planHash, undefined, {sessionId:session,mode});
    return {user,repo,store,conversation,session,pair,action,evidence,backend,confirm};
  }
  it("accepts an explicit tap only on a fully read current card", async () => {
    const f = await fixture();
    const result = await f.confirm("tap");
    expect(result.dialed).toBe(false);
    expect(result.message.action?.status).toBe("confirmed");
    expect(f.backend.saveHint).toHaveBeenCalledTimes(1);
    const history = await f.repo.messages(f.user,f.conversation);
    expect(history.messages.filter(m => m.text === "Yes")).toHaveLength(0);
    await f.confirm("tap");
    expect(f.backend.saveHint).toHaveBeenCalledTimes(1);
  });
  it("rejects legacy voice auto-confirm even with valid playback and a matching yes", async () => {
    const f = await fixture("secretary");
    await expect(f.confirm("voice")).rejects.toThrow("PLAN_BUTTON_REQUIRED");
    expect(f.backend.reviewSecretary).not.toHaveBeenCalled();
    expect(f.backend.saveHint).not.toHaveBeenCalled();
  });
  it("returns an ordinary signed review, not a telephone call, for Secretary", async () => {
    const f = await fixture("secretary");
    const result = await f.confirm();
    expect(result.dialed).toBe(false); expect(result.review?.confirmationToken).toBe("fixture");
    expect(f.backend.saveHint).not.toHaveBeenCalled();
    expect(f.backend.reviewSecretary).toHaveBeenCalledTimes(1);
  });
  it("cannot bypass the Agata gate using the ordinary text confirmation endpoint, even after confirmation", async () => {
    const f = await fixture();
    const unscoped = () => f.repo.confirmPlan(f.user,f.conversation,f.pair.reply.id,f.action.planHash,f.backend.saveHint);
    await expect(unscoped()).rejects.toThrow("AGATA_CARD_SESSION_REQUIRED");
    expect(f.backend.saveHint).not.toHaveBeenCalled();
    await f.confirm();
    await expect(unscoped()).rejects.toThrow("AGATA_CARD_SESSION_REQUIRED");
    expect(f.backend.saveHint).toHaveBeenCalledTimes(1);
  });
  it.each([
    {readbackComplete:false}, {cardConfirmationVersion:null}, {card:null}, {card:{messageId:"other",planHash:"other"}},
    {replyId:"other"}, {joined:false}, {orbState:"reconnecting"},
  ])("rejects incomplete/stale card evidence %j before backend side effects", async patch => {
    const f = await fixture();
    await f.store.evidence(f.session,patch);
    await expect(f.confirm()).rejects.toThrow("AGATA_READBACK_NOT_CONFIRMED");
    expect(f.backend.saveHint).not.toHaveBeenCalled();
    expect(f.backend.reviewSecretary).not.toHaveBeenCalled();
  });
  it("does not let tap bypass incomplete playback, or require spoken yes for an explicit tap", async () => {
    const f = await fixture();
    await f.store.evidence(f.session,{approvalReady:false,approvalText:null,readbackComplete:false});
    await expect(f.confirm("tap")).rejects.toThrow("AGATA_READBACK_NOT_CONFIRMED");
    await f.store.evidence(f.session,{readbackComplete:true});
    expect((await f.confirm("tap")).message.action?.status).toBe("confirmed");
  });
  it("rejects stopped sessions, another owner and any newer user correction", async () => {
    const f = await fixture();
    await expect(f.confirm("tap","different-owner")).rejects.toThrow("NOT_FOUND");
    await pool.query("UPDATE chat_agata_sessions SET state='ended' WHERE id=$1",[f.session]);
    await expect(f.confirm()).rejects.toThrow("AGATA_READBACK_NOT_CONFIRMED");
    await pool.query("UPDATE chat_agata_sessions SET state='active' WHERE id=$1",[f.session]);
    await f.repo.accept(f.user,f.conversation,sendMessage.parse({clientRequestId:randomUUID(),text:"Use another city"}),true);
    await expect(f.confirm()).rejects.toThrow("PLAN_STALE");
    expect(f.backend.saveHint).not.toHaveBeenCalled();
  });
  it("holds session evidence locked until the plan transaction commits", async () => {
    const f = await fixture();
    let release!: () => void, entered!: () => void;
    const held = new Promise<void>(resolve => { release = resolve; });
    const inside = new Promise<void>(resolve => { entered = resolve; });
    f.backend.saveHint.mockImplementation(async () => { entered(); await held; return {id:"saved",status:"ready"}; });
    const confirmation = f.confirm();
    await inside;
    let changed = false;
    const correction = f.store.evidence(f.session,{readbackComplete:false}).then(() => { changed = true; });
    try {
      await new Promise(resolve => setTimeout(resolve,30));
      expect(changed).toBe(false);
    } finally { release(); }
    await confirmation; await correction;
    expect(changed).toBe(true);
    expect((await f.store.own(f.user,f.session)).evidence.readbackComplete).toBe(false);
  });
});
