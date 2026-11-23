import express from "express";
import { afterEach, describe, expect, it, vi } from "vitest";
import { registerProductRoutes } from "./productRoutes";
import { configuredProduct } from "./productCycle.fixtures";
import type { Server } from "node:http";
const servers: Server[]=[];
afterEach(async()=>{for(const s of servers.splice(0))await new Promise<void>(r=>s.close(()=>r()));});
async function api(user="owner"){
  const {m}=configuredProduct(),ask=vi.fn(async()=>({status:"done",output:"private-owner-result"}));
  const app=express();app.use(express.json());app.use((req,_res,next)=>{(req as any).user={id:user};next();});
  const protect:any=(req:any,res:any,next:any)=>req.get("x-owner-csrf")==="fixture"?next():res.status(403).end();
  registerProductRoutes(app,{owner:"owner",store:()=>m,cycle:()=>({ask} as any),protect,operatorKey:()=>"k".repeat(50)});
  const server=app.listen(0,"127.0.0.1");servers.push(server);
  await new Promise<void>(r=>server.once("listening",r));
  const url=`http://127.0.0.1:${(server.address() as any).port}`;
  return {m,ask,url};
}
describe("private product question and card boundaries",()=>{
  it("does not expose owner overview to another admin or to anonymous public MCP",async()=>{
    const a=await api("different-admin");
    expect((await fetch(a.url+"/api/admin/ai-crew/product")).status).toBe(403);
    expect((await fetch(a.url+"/api/product-crew/mcp")).status).toBe(404);
    expect(a.ask).not.toHaveBeenCalled();
  });
  it("owner mutations require the existing CSRF boundary",async()=>{
    const a=await api();
    const r=await fetch(a.url+"/api/admin/ai-crew/product/question",{method:"POST",headers:{"content-type":"application/json"},
      body:JSON.stringify({requestId:"00000000-0000-4000-a000-000000000001",caller:"owner",text:"Что с продуктом?"})});
    expect(r.status).toBe(403);expect(a.ask).not.toHaveBeenCalled();
  });
  it("operator key alone grants no new right; explicit permission cannot impersonate owner",async()=>{
    const a=await api(),call=(caller:string)=>fetch(a.url+"/api/crew-test/product-question",{method:"POST",
      headers:{"content-type":"application/json","x-api-key":"k".repeat(50)},
      body:JSON.stringify({requestId:"00000000-0000-4000-a000-000000000001",caller,text:"На чём основано?"})});
    expect((await call("claude")).status).toBe(403);expect(a.ask).not.toHaveBeenCalled();
    a.m.state.deploymentCycle!.product!.permissions.operatorQuestions=true;
    expect((await call("owner")).status).toBe(403);
    expect((await call("claude")).status).toBe(200);expect(a.ask).toHaveBeenCalledTimes(1);
  });
});
