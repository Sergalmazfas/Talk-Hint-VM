import express from "express";
import request from "supertest";
import {afterEach,beforeEach,expect,it,vi} from "vitest";
vi.mock("./config",async original=>({...await original<any>(),MEETING_HINT_ENABLED:true}));
vi.mock("../adminWeb",()=>({
  adminWebAccess:(req:any,res:any,next:any)=>{
    if(!req.get("x-fixture"))return res.sendStatus(401);
    req.user={id:"fixture",email:req.get("x-fixture")};next();
  },adminActionOrigin:(_req:any,_res:any,next:any)=>next(),
}));
import {registerMeetingApi} from "./api";
const id="10000000-0000-4000-8000-000000000001",turnId="10000000-0000-4000-8000-000000000002";
function fixture(){
  const store:any={get:vi.fn(async()=>({id})),event:vi.fn()};
  const engine:any={suggest:vi.fn(async(_o:any,_i:any,t:string,emit:any)=>emit({type:"hint",turnId:t,cards:[{en:"Please clarify.",ru:"Уточните."}]}))};
  const app=express();app.use(express.json());
  registerMeetingApi(app,async()=>({store,engine,paidApproved:false,databaseReady:async()=>true}));
  return {app,store,engine};
}
beforeEach(()=>{vi.stubEnv("NODE_ENV","development");vi.stubEnv("REPLIT_DEPLOYMENT","0");vi.stubEnv("BENCHMARK_ADMIN_EMAILS","owner@example.invalid");});
afterEach(()=>vi.unstubAllEnvs());
it("permits only the sole owner; no admin shortcut or client-supplied source",async()=>{
  const f=fixture(),url=`/api/admin/meeting/sessions/${id}/hint`;
  expect((await request(f.app).post(url).send({turnId})).status).toBe(401);
  expect((await request(f.app).post(url).set("x-fixture","other@example.invalid").send({turnId})).status).toBe(403);
  expect(f.engine.suggest).not.toHaveBeenCalled();
  const r=await request(f.app).post(url).set("x-fixture","owner@example.invalid").send({turnId,source:"IGNORED"});
  expect(r.status).toBe(200);expect(r.body.events[0].cards[0].en).toBe("Please clarify.");
  expect(f.engine.suggest.mock.calls[0].slice(0,3)).toEqual(["fixture",id,turnId]);
});
it("never exposes the new endpoint in production even if flags were copied",async()=>{
  vi.stubEnv("NODE_ENV","production");const f=fixture();
  expect((await request(f.app).post(`/api/admin/meeting/sessions/${id}/hint`).set("x-fixture","owner@example.invalid").send({turnId})).status).toBe(404);
  expect(f.engine.suggest).not.toHaveBeenCalled();
});
it("rejects malformed turn before fetching a meeting or spending",async()=>{
  const f=fixture();
  expect((await request(f.app).post(`/api/admin/meeting/sessions/${id}/hint`).set("x-fixture","owner@example.invalid").send({turnId:"bad"})).status).toBe(400);
  expect(f.store.get).not.toHaveBeenCalled();
});
