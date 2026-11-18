import { beforeAll, afterAll, describe, expect, it, vi } from "vitest";
import { Pool } from "pg";
import { randomUUID } from "node:crypto";
import { ChatRepository } from "./repository";
import { DocumentReminders } from "./documentReminders";
import { ChatSpeech } from "./speech";
import { UserMemory } from "./memory/store";

describe.skipIf(!process.env.DATABASE_URL)("Readable-answer real Dev storage, no external calls",()=>{
  const user=randomUUID(),other=randomUUID(),email=`${user}@example.invalid`;
  let pool:Pool,repo:ChatRepository,conversation:string,document:string,message:string;
  const due="2090-01-02T09:00:00-06:00";
  const field={value:due,confidence:.99,page:1,evidence:due,needsReview:false};
  beforeAll(async()=>{
    if(process.env.NODE_ENV!=="test") throw Error("Synthetic Dev fixtures only");
    vi.stubEnv("ADMIN_PROVISION_USER","");
    vi.stubEnv("BENCHMARK_ADMIN_EMAILS",email);
    vi.stubGlobal("fetch",vi.fn(()=>{throw Error("External calls forbidden in this suite");}));
    pool=new Pool({connectionString:process.env.DATABASE_URL,connectionTimeoutMillis:5000});
    await pool.query("INSERT INTO users(id,email) VALUES($1,$2),($3,$4)",[user,email,other,`${other}@example.invalid`]);
    repo=new ChatRepository(pool); conversation=(await repo.create(user,randomUUID())).id;
    document=randomUUID();
    await pool.query(`INSERT INTO user_documents(id,user_id,content_hash,status,revision,saved_result)
      VALUES($1::varchar,$2,$1::text,'saved',$1::varchar,$3::jsonb)`,[document,user,JSON.stringify({fields:{deadlines:field},warnings:[]})]);
    const pair=await repo.accept(user,conversation,{clientRequestId:randomUUID(),text:"Read my document",language:"en",attachmentIds:[]},true);
    message=pair.message.id;
    await repo.claim(user,pair.reply.id);
    await repo.save(user,pair.reply.id,"Адрес: 001 First Rd\nPO: 000123","complete");
  });
  afterAll(async()=>{
    if(pool) {
      await pool.query("DELETE FROM chat_messages WHERE user_id=ANY($1)",[[user,other]]);
      await pool.query("DELETE FROM chat_conversations WHERE user_id=ANY($1)",[[user,other]]);
      await pool.query("DELETE FROM user_documents WHERE user_id=ANY($1)",[[user,other]]);
      await pool.query("DELETE FROM user_memory_states WHERE user_id=ANY($1)",[[user,other]]);
      await pool.query("DELETE FROM knowledge_cards WHERE user_id=ANY($1)",[[user,other]]);
      await pool.query("DELETE FROM users WHERE id=ANY($1)",[[user,other]]);
      await pool.end();
    }
    vi.unstubAllEnvs();vi.unstubAllGlobals();
  });
  const args=()=>({documentId:document,fieldId:"deadlines",dueAt:due,quote:due});
  it("returns raw typed copy values, never hidden originals in metadata",async()=>{
    const visible=await repo.messages(user,conversation);
    const reply=visible.messages.find(m=>m.role==="assistant")!;
    expect(reply.presentation?.copyItems).toContainEqual({kind:"reference",value:"000123"});
    await pool.query(`UPDATE chat_messages SET usage='{"documentHidden":true}'::jsonb WHERE id=$1`,[reply.id]);
    const hidden=(await repo.messages(user,conversation)).messages.find(m=>m.id===reply.id)!;
    expect(hidden.text).toBe("Документ скрыт.");
    expect(hidden.presentation).toBeUndefined();
    await pool.query("UPDATE chat_messages SET usage=NULL WHERE id=$1",[reply.id]);
  });
  it("reads old own complete answers but not foreign/hidden/admin/superseded/partial ones, with no TTS",async()=>{
    const id=(await repo.messages(user,conversation)).messages.find(m=>m.role==="assistant")!.id;
    await pool.query("UPDATE chat_messages SET created_at=now()-interval '30 days' WHERE id=$1",[id]);
    const speech=new ChatSpeech(pool);
    expect((await speech.readAloudManifest(user,email,conversation,id)).segments.length).toBeGreaterThan(0);
    await expect(speech.readAloudManifest(other,email,conversation,id)).rejects.toThrow("NOT_FOUND");
    for(const usage of [{documentHidden:true},{agataSuperseded:true},{visibility:"admin"}]) {
      await pool.query("UPDATE chat_messages SET usage=$2::jsonb WHERE id=$1",[id,JSON.stringify(usage)]);
      await expect(speech.readAloudManifest(user,email,conversation,id)).rejects.toThrow("NOT_FOUND");
    }
    await pool.query("UPDATE chat_messages SET usage=NULL,status='interrupted' WHERE id=$1",[id]);
    await expect(speech.readAloudManifest(user,email,conversation,id)).rejects.toThrow("VOICE_REPLY_INTERRUPTED");
    await pool.query("UPDATE chat_messages SET status='complete' WHERE id=$1",[id]);
    expect(fetch).not.toHaveBeenCalled();
  });
  it("does not apply scenarios for absent, inactive, unconfirmed or renamed profession cards",async()=>{
    const memory=new UserMemory(pool),card=randomUUID();
    expect(await memory.scenario(user)).toBeNull();
    await pool.query(`INSERT INTO knowledge_cards(id,user_id,card_type,title,body,profile_scope)
      VALUES($1,$2,'company','Трак-драйвер','Synthetic fixture','work')`,[card,user]);
    await pool.query(`INSERT INTO user_memory_states(user_id,kind,record_id,state) VALUES
      ($1,'profile',$1,$2::jsonb),($1,'card',$3,$4::jsonb)`,[user,JSON.stringify({professionCardId:card}),card,
      JSON.stringify({status:"active",certainty:"assumed",templateId:"truck_driver",profession:{profession:"Трак-драйвер"}})]);
    expect(await memory.scenario(user)).toBeNull();
    await pool.query(`UPDATE user_memory_states SET state=jsonb_set(state,'{certainty}','"confirmed"')
      WHERE user_id=$1 AND kind='card'`,[user]);
    expect((await memory.scenario(user))?.professionId).toBe("truck_driver");
    await pool.query(`UPDATE user_memory_states SET state=jsonb_set(state,'{status}','"inactive"')
      WHERE user_id=$1 AND kind='card'`,[user]);
    expect(await memory.scenario(user)).toBeNull();
    await pool.query(`UPDATE user_memory_states SET state=jsonb_set(state,'{status}','"active"')
      WHERE user_id=$1 AND kind='card'`,[user]);
    await pool.query("UPDATE knowledge_cards SET title='Other profession' WHERE id=$1",[card]);
    expect(await memory.scenario(user)).toBeNull();
  });
  it("requires an owned saved reliable source and exact time/zone, never a guessed due time",async()=>{
    const reminders=new DocumentReminders(pool,()=>new Date("2089-01-01T00:00:00Z"));
    await expect(reminders.schedule(other,conversation,message,args())).rejects.toThrow("REMINDER_SOURCE_INVALID");
    await expect(reminders.schedule(user,conversation,message,{...args(),dueAt:"2090-01-03T09:00:00-06:00"}))
      .rejects.toThrow("REMINDER_EXACT_TIME_ZONE_REQUIRED");
    await expect(reminders.schedule(user,conversation,message,{...args(),dueAt:"2090-01-02"})).rejects.toThrow();
    await pool.query("UPDATE user_documents SET hidden_at=now() WHERE id=$1",[document]);
    await expect(reminders.schedule(user,conversation,message,args())).rejects.toThrow("REMINDER_SOURCE_INVALID");
    await pool.query("UPDATE user_documents SET hidden_at=NULL WHERE id=$1",[document]);
  });
  it("stores once under parallel calls, preserves chat sequence, delivers once IN CHAT and never sends push/mail",async()=>{
    let now=new Date("2089-01-01T00:00:00Z");
    const reminders=new DocumentReminders(pool,()=>now);
    const [a,b]=await Promise.all([reminders.schedule(user,conversation,message,args()),reminders.schedule(user,conversation,message,args())]);
    expect(a.id).toBe(b.id);
    expect(a).toMatchObject({saved:true,delivery:"in_chat_when_open",pushScheduled:false,calendarCreated:false});
    expect(await reminders.sync(user,conversation)).toEqual({delivered:0});
    now=new Date("2090-01-03T00:00:00Z");
    expect(await reminders.sync(user,conversation)).toEqual({delivered:1});
    expect(await reminders.sync(user,conversation)).toEqual({delivered:0});
    const next=await repo.accept(user,conversation,{clientRequestId:randomUUID(),text:"Next message",language:"en",attachmentIds:[]},true);
    expect(next.created).toBe(true);
    const rows=(await repo.messages(user,conversation)).messages;
    expect(new Set(rows.map(m=>m.sequence)).size).toBe(rows.length);
    expect(fetch).not.toHaveBeenCalled();
  });
  it("does not fire a pending reminder for a hidden document",async()=>{
    const doc=randomUUID(),time="2091-01-02T09:00:00-06:00";
    await pool.query(`INSERT INTO user_documents(id,user_id,content_hash,status,revision,saved_result)
      VALUES($1::varchar,$2,$1::text,'saved',$1::varchar,$3::jsonb)`,
    [doc,user,JSON.stringify({fields:{deadlines:{...field,value:time,evidence:time}},warnings:[]})]);
    let now=new Date("2090-01-01T00:00:00Z");
    const reminders=new DocumentReminders(pool,()=>now);
    await reminders.schedule(user,conversation,message,{documentId:doc,fieldId:"deadlines",dueAt:time,quote:time});
    await pool.query("UPDATE user_documents SET hidden_at=now() WHERE id=$1",[doc]);
    now=new Date("2091-01-03T00:00:00Z");
    expect(await reminders.sync(user,conversation)).toEqual({delivered:0});
    expect(fetch).not.toHaveBeenCalled();
  });
  it("does not fire a stale reminder after the saved source field changed",async()=>{
    const doc=randomUUID(),time="2092-01-02T09:00:00-06:00";
    await pool.query(`INSERT INTO user_documents(id,user_id,content_hash,status,revision,saved_result)
      VALUES($1::varchar,$2,$1::text,'saved',$1::varchar,$3::jsonb)`,
    [doc,user,JSON.stringify({fields:{deadlines:{...field,value:time,evidence:time}},warnings:[]})]);
    let now=new Date("2091-01-01T00:00:00Z");
    const reminders=new DocumentReminders(pool,()=>now);
    const saved=await reminders.schedule(user,conversation,message,{documentId:doc,fieldId:"deadlines",dueAt:time,quote:time});
    await pool.query(`UPDATE user_documents SET saved_result=jsonb_set(saved_result,'{fields,deadlines,value}','"2093-01-02"'::jsonb) WHERE id=$1`,[doc]);
    now=new Date("2092-01-03T00:00:00Z");
    expect(await reminders.sync(user,conversation)).toEqual({delivered:0});
    expect((await pool.query("SELECT usage->'reminder'->>'status' AS status FROM chat_messages WHERE id=$1",[saved.id])).rows[0].status)
      .toBe("stale");
  });
});
