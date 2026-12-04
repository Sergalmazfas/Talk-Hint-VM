import {randomUUID} from "node:crypto";
import {afterAll,beforeAll,describe,expect,it} from "vitest";
import {meetingSchemaReady,PgMeetingStore} from "./store";
let pool:any,store:PgMeetingStore;
const owners:string[]=[];
const identity=()=>{const id="meeting-offline-fixture-"+randomUUID();owners.push(id);return id;};
// Explicit opt-in: real Dev SQL only, synthetic fixture rows; never AI or production.
describe.skipIf(process.env.MEETING_PG_TEST!=="1")("real Dev meeting ledger",()=>{
  beforeAll(async()=>{
    const db=await import("../db");await db.dbReady;
    if(!db.isDevDatabase||process.env.REPLIT_DEPLOYMENT==="1"||!db.pool)throw Error("DEV_DATABASE_REQUIRED");
    pool=db.pool;store=new PgMeetingStore(pool);
    const q=await pool.query("SELECT to_regclass('meeting_sessions') AS table_name");
    if(!q.rows[0].table_name)throw Error("DEV_MEETING_SCHEMA_NOT_APPLIED");
  });
  afterAll(async()=>{
    // Only synthetic NEW meeting rows; no deletion, no other application's tables.
    for(const owner of owners)await pool?.query("UPDATE meeting_sessions SET status='ended',ended_at=now() WHERE owner_id=$1",[owner]);
    await pool?.end();
  });
  const create=(owner:string,mode="meeting")=>store.create(owner,{mode,auto:true},{fixture:true,noParticipantData:true});
  it("verifies every meeting column and idempotency constraint in real PostgreSQL",async()=>{
    expect(await meetingSchemaReady(pool)).toBe(true);
  });
  it("serializes simultaneous reserves so they cannot exceed $40",async()=>{
    const owner=identity(),m=await create(owner);
    const result=await Promise.allSettled([
      store.reserve(owner,m.id,m.id+":a","fixture",25000000),
      store.reserve(owner,m.id,m.id+":b","fixture",25000000),
    ]);
    expect(result.filter(r=>r.status==="fulfilled")).toHaveLength(1);
    expect(Number((await store.get(owner,m.id)).reserved_micro_usd)).toBe(25000000);
  });
  it("is idempotent on settlement but never silently retries an operation key",async()=>{
    const owner=identity(),m=await create(owner),key=m.id+":duplicate";
    await store.reserve(owner,m.id,key,"fixture",1000000);
    await expect(store.reserve(owner,m.id,key,"fixture",1000000)).rejects.toThrow();
    expect(Number((await store.get(owner,m.id)).reserved_micro_usd)).toBe(1000000);
    await store.settle(owner,m.id,key,200000);
    await store.settle(owner,m.id,key,0);
    const row=await store.get(owner,m.id);
    expect(Number(row.reserved_micro_usd)).toBe(0);expect(Number(row.settled_micro_usd)).toBe(200000);
  });
  it("keeps unknown money reserved and blocks new starts and retries",async()=>{
    const owner=identity(),m=await create(owner),key=m.id+":unknown";
    await store.reserve(owner,m.id,key,"fixture",1000000);
    await store.settle(owner,m.id,key,null);
    expect(Number((await store.get(owner,m.id)).reserved_micro_usd)).toBe(1000000);
    await expect(store.reserve(owner,m.id,m.id+":next","fixture",100)).rejects.toThrow();
    await store.end(owner,m.id);
    await expect(create(owner)).rejects.toThrow("UNRECONCILED");
  });
  it("ends an interrupted Hint by charging its full bound, without refunding translation unknowns",async()=>{
    const owner=identity();
    const m=await store.create(owner,{mode:"meeting",hintModel:"hint-fixture"},{fixture:true});
    const key=m.id+":turn:hint";
    await store.reserve(owner,m.id,key,"hint-fixture",50000);
    await store.settle(owner,m.id,key,null);
    await store.end(owner,m.id);
    await store.end(owner,m.id);
    const r=await store.get(owner,m.id);
    expect(r.status).toBe("ended");expect(Number(r.reserved_micro_usd)).toBe(0);
    expect(Number(r.settled_micro_usd)).toBe(50000);
    await expect(create(owner)).resolves.toBeDefined();
  });
  it("does not treat a crashed process's pending reservation as free capacity",async()=>{
    const owner=identity(),m=await create(owner);
    await store.reserve(owner,m.id,m.id+":old-boot","fixture",1000000);
    const restarted=new PgMeetingStore(pool);
    await expect(restarted.reserve(owner,m.id,m.id+":new-boot","fixture",100)).rejects.toThrow("UNRECONCILED");
  });
  it("shares the $10 rehearsal grant across rehearsal sessions",async()=>{
    const owner=identity(),m=await create(owner,"rehearsal"),key=m.id+":rehearsal";
    await store.reserve(owner,m.id,key,"fixture",6000000);await store.settle(owner,m.id,key,6000000);await store.end(owner,m.id);
    const second=await create(owner,"rehearsal");
    await expect(store.reserve(owner,second.id,second.id+":again","fixture",6000000)).rejects.toThrow("REHEARSAL_BUDGET");
  });
  it("rejects expired meetings on the server, not only the browser timer",async()=>{
    const owner=identity(),m=await create(owner);
    expect(m.max_duration_seconds).toBe(5400);
    await pool.query("UPDATE meeting_sessions SET created_at=now()-interval '61 minutes' WHERE id=$1",[m.id]);
    await store.reserve(owner,m.id,m.id+":past-hour","fixture",100);
    await store.settle(owner,m.id,m.id+":past-hour",0);
    await pool.query("UPDATE meeting_sessions SET created_at=now()-interval '91 minutes' WHERE id=$1",[m.id]);
    await expect(store.reserve(owner,m.id,m.id+":expired","fixture",100)).rejects.toThrow("MEETING_ENDED");
  });
  it("keeps text journals owner-scoped with null latency when no output was measured",async()=>{
    const owner=identity(),m=await create(owner);
    await expect(store.get("wrong-owner",m.id)).rejects.toThrow("NOT_FOUND");
    await expect(store.report("wrong-owner",m.id)).rejects.toThrow("NOT_FOUND");
    await store.event(owner,m.id,{speaker:"guest",kind:"self",source:"Synthetic offline fixture.",delivery:"transcribed"});
    const report=await store.report(owner,m.id) as any;
    expect(report.audioStored).toBe(false);expect(report.events[0].latency_ms).toBeNull();
    expect(report.events[0].source_text).toBe("Synthetic offline fixture.");
    expect((await store.list(owner)).map(m=>m.id)).toContain(m.id);
  });
});
