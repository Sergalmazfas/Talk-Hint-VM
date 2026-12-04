import express from "express";
import request from "supertest";
import {afterEach,beforeEach,describe,expect,it,vi} from "vitest";
vi.mock("../adminWeb",()=>({
  adminWebAccess:(req:any,res:any,next:any)=>{
    if(req.get("x-fixture-owner")){req.user={id:req.get("x-fixture-owner"),email:req.get("x-fixture-owner")==="owner"?"owner@example.invalid":"other@example.invalid"};next();}else res.sendStatus(401);
  },
  adminActionOrigin:(_req:any,_res:any,next:any)=>next(),
}));
import {registerMeetingApi} from "./api";
import {CONFIGURATION_ID,PAID_LAUNCH_APPROVED} from "./config";
const id="10000000-0000-4000-8000-000000000001";
const base="/api/admin/meeting";
const body={mode:"meeting",auto:true,guestVoice:false,hints:false,goal:"",consent:true,reconnectConsent:true,configurationId:CONFIGURATION_ID};
function setup(approved=false,db=true){
  const store:any={create:vi.fn(async()=>({id})),get:vi.fn(async(owner,requested)=>{
    if(owner!=="owner"||requested!==id)throw Error("MEETING_NOT_FOUND");
    return{id,status:"active"};}),end:vi.fn(),event:vi.fn(),report:vi.fn(async()=>({audioStored:false,events:[]}))};
  const engine:any={turn:vi.fn(async(_owner,_id,_body,emit)=>{emit({type:"source",text:"fixture"});})};
  const app=express();app.use(express.json());
  registerMeetingApi(app,async()=>({store,engine,paidApproved:approved,databaseReady:async()=>db}));
  return {app,store,engine};
}
beforeEach(()=>{vi.stubEnv("NODE_ENV","development");vi.stubEnv("REPLIT_DEPLOYMENT","0");vi.stubEnv("BENCHMARK_ADMIN_EMAILS","owner@example.invalid");});
afterEach(()=>vi.unstubAllEnvs());
describe("meeting admission and owner scope",()=>{
  it("refuses Hint in stage B even with fixture permission for paid translation",async()=>{
    const f=setup(true);
    const r=await request(f.app).post(base+"/sessions").set("x-fixture-owner","owner").send({...body,hints:true});
    expect(r.status).toBe(503);expect(r.body.error).toBe("HINT_STAGE_NOT_ENABLED");
    expect(f.store.create).not.toHaveBeenCalled();expect(f.engine.turn).not.toHaveBeenCalled();
  });
  it("enables owner-approved Dev Start, independently blocked in production",()=>{
    expect(PAID_LAUNCH_APPROVED).toBe(true);
  });
  it("status is unpaid, describes reserve and never creates a meeting",async()=>{
    const f=setup(),r=await request(f.app).get(base+"/status").set("x-fixture-owner","owner");
    expect(r.body).toMatchObject({paidApproved:false,paidReady:false,meetingCapMicro:40000000,rehearsalCapMicro:10000000,maxSeconds:5400});
    expect(r.body.translationReserveMicro).toBeGreaterThan(1000000);
    expect(f.store.create).not.toHaveBeenCalled();expect(f.engine.turn).not.toHaveBeenCalled();
  });
  it("rejects every unauthenticated endpoint",async()=>{
    const f=setup();
    for(const path of ["/status",`/sessions/${id}`,`/sessions/${id}/export`]){
      expect((await request(f.app).get(base+path)).status).toBe(401);
    }
    expect((await request(f.app).post(base+"/sessions").send(body)).status).toBe(401);
  });
  it.each(["production","test"])("does not expose the APIs under NODE_ENV %s",async(env)=>{
    vi.stubEnv("NODE_ENV",env);
    expect((await request(setup().app).get(base+"/status").set("x-fixture-owner","owner")).status).toBe(404);
  });
  it("also blocks an explicitly deployed development environment",async()=>{
    vi.stubEnv("REPLIT_DEPLOYMENT","1");
    expect((await request(setup().app).get(base+"/status").set("x-fixture-owner","owner")).status).toBe(404);
  });
  it("does not let forged UI consent override paid release",async()=>{
    const f=setup();
    expect((await request(f.app).post(base+"/sessions").set("x-fixture-owner","owner").send(body)).status).toBe(403);
    expect((await request(f.app).post(base+`/sessions/${id}/turn`).set("x-fixture-owner","owner").send({})).status).toBe(403);
    expect(f.store.create).not.toHaveBeenCalled();expect(f.engine.turn).not.toHaveBeenCalled();
  });
  it.each([{consent:false},{reconnectConsent:false},{mode:"unlimited"},{guestVoice:"true"},{goal:"x".repeat(801)},{configurationId:"old-prices"}])(
    "checks immutable contract %j before creating a meeting",async(change)=>{
      const f=setup(true);
      const r=await request(f.app).post(base+"/sessions").set("x-fixture-owner","owner").send({...body,...change});
      expect(r.status).toBe(503);expect(f.store.create).not.toHaveBeenCalled();
    });
  it("unavailable DB is not bypassed by consent",async()=>{
    const f=setup(true,false);
    expect((await request(f.app).post(base+"/sessions").set("x-fixture-owner","owner").send(body)).status).toBe(503);
    expect(f.store.create).not.toHaveBeenCalled();
  });
  it("creates only bounded config; ignores injected prices/limits",async()=>{
    const f=setup(true);
    const r=await request(f.app).post(base+"/sessions").set("x-fixture-owner","owner")
      .send({...body,budget_limit_micro_usd:999999999,tariffs:{audio:0}});
    expect(r.status).toBe(201);
    expect(f.store.create.mock.calls[0][0]).toBe("owner");
    expect(f.store.create.mock.calls[0][1]).not.toHaveProperty("budget_limit_micro_usd");
  });
  it("does not stream another owner's meeting or start a provider",async()=>{
    const f=setup(true);
    const r=await request(f.app).post(base+`/sessions/${id}/turn`).set("x-fixture-owner","other").send({});
    expect(r.status).toBe(403);expect(f.engine.turn).not.toHaveBeenCalled();
  });
  it("streams actual events and explicit done receipt",async()=>{
    const f=setup(true);
    const r=await request(f.app).post(base+`/sessions/${id}/turn`).set("x-fixture-owner","owner").send({});
    expect(r.text.trim().split("\n").map(s=>JSON.parse(s).type)).toEqual(["source","done"]);
  });
  it("validates playback latency, never accepts NaN/missing as zero",async()=>{
    const f=setup(true);
    const r=await request(f.app).post(base+`/sessions/${id}/receipt`).set("x-fixture-owner","owner")
      .send({turnId:id,speaker:"owner",delivery:"completed"});
    expect(r.status).toBe(503);expect(f.store.event).not.toHaveBeenCalled();
  });
  it("owner receives a downloadable text-only report",async()=>{
    const f=setup();
    const r=await request(f.app).get(base+`/sessions/${id}/export`).set("x-fixture-owner","owner");
    expect(r.body.audioStored).toBe(false);expect(r.headers["content-disposition"]).toContain("attachment");
    expect(f.store.report).toHaveBeenCalledWith("owner",id);
  });
});
