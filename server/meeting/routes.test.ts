import express from "express";
import request from "supertest";
import { afterEach, describe, expect, it, vi } from "vitest";
vi.mock("../adminWeb", () => ({
  adminWebAccess: (req:any,res:any,next:any) =>
    req.get("x-fixture-owner") === "yes" ? next() : res.sendStatus(401),
}));
import { registerMeetingPreflight } from "./routes";
afterEach(() => vi.unstubAllEnvs());
function app() {const app=express();registerMeetingPreflight(app);return app;}
describe("owner-only Dev preflight routes",()=>{
  it.each(["/admin/meeting","/admin/meeting/preflight.js","/admin/meeting/policy.mjs","/admin/meeting/style.css",
    "/admin/meeting/meeting.js","/admin/meeting/capture-worklet.js"])(
    "protects %s without relying on hidden links",async(path)=>{
      vi.stubEnv("NODE_ENV","development");
      expect((await request(app()).get(path)).status).toBe(401);
      const res=await request(app()).get(path).set("x-fixture-owner","yes");
      expect(res.status).toBe(200);
      expect(res.headers["cache-control"]).toContain("no-store");
      expect(res.headers["content-security-policy"]).toContain("connect-src 'self'");
    });
  it("never exposes the stand or assets in production",async()=>{
    vi.stubEnv("NODE_ENV","production");
    for(const path of ["/admin/meeting","/admin/meeting/preflight.js","/admin/meeting/policy.mjs","/admin/meeting/style.css",
      "/admin/meeting/meeting.js","/admin/meeting/capture-worklet.js"]){
      expect((await request(app()).get(path).set("x-fixture-owner","yes")).status).toBe(404);
    }
  });
  it("does not serve assets when a deployed process is misconfigured as development",async()=>{
    vi.stubEnv("NODE_ENV","development");vi.stubEnv("REPLIT_DEPLOYMENT","1");
    expect((await request(app()).get("/admin/meeting").set("x-fixture-owner","yes")).status).toBe(404);
  });
  it("has no paid action endpoint",async()=>{
    vi.stubEnv("NODE_ENV","development");
    expect((await request(app()).post("/admin/meeting/start").set("x-fixture-owner","yes")).status).toBe(404);
  });
});
