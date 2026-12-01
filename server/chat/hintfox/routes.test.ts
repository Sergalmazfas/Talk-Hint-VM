import express from "express";
import request from "supertest";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { randomUUID } from "node:crypto";
import { chatRouter } from "../routes";
import { HintFoxRuntime } from "./runtime";
import { revision } from "./policy";

const OWNER = "owner@example.invalid", OTHER = "other@example.invalid";
function app(email = OWNER, ready = true) {
  const runtime = new HintFoxRuntime({} as any, async () => ready);
  vi.spyOn(runtime.store, "refreshBudget").mockResolvedValue({ blockedByUnknown: false,
    remainingMicroUsd: 5_000_000, activeSession: null } as any);
  const create = vi.spyOn(runtime, "create").mockResolvedValue({ sessionId: randomUUID() } as any);
  const service = { hintfox: runtime, capabilities: vi.fn(async () => ({ ai: { available: true } })) };
  const a = express(); a.use(express.json());
  a.use("/api/chat-v1", chatRouter((req, _res, next) => { (req as any).user = { id: "owner", email }; next(); },
    async () => service as any));
  return { a, runtime, create };
}
function body() { return { clientRequestId: randomUUID(), contractVersion: 1, language: "ru",
  consent: { accepted: true, budgetScope: "chat-voice-shared", budgetRevision: revision() } }; }
const path = () => `/api/chat-v1/conversations/${randomUUID()}/hintfox/sessions`;
beforeEach(() => {
  vi.stubEnv("NODE_ENV", "development"); vi.stubEnv("REPLIT_DEPLOYMENT", "0");
  vi.stubEnv("BENCHMARK_ADMIN_EMAILS", OWNER); vi.stubEnv("OPENAI_API_KEY", "offline-fixture-not-a-real-key");
});
afterEach(() => { vi.restoreAllMocks(); vi.unstubAllEnvs(); });
describe("HintFox REST access gates", () => {
  it("preserves existing capabilities and adds an owner Dev-only contract", async () => {
    const f = app(); const r = await request(f.a).get("/api/chat-v1/capabilities");
    expect(r.status).toBe(200);
    expect(r.body).toMatchObject({ ai: { available: true }, hintFoxVoice: {
      available: true, contractVersion: 1, clientRevisionRequired: 8, voice: "marin", transport: "talkhint-live-ws" } });
    expect(f.create).not.toHaveBeenCalled();
  });
  it.each(["production", "test"])("never advertises availability in %s", async env => {
    vi.stubEnv("NODE_ENV", env); const f = app();
    expect((await request(f.a).get("/api/chat-v1/capabilities")).body.hintFoxVoice.available).toBe(false);
    const r = await request(f.a).post(path()).set("Authorization", "Bearer app").set("X-TalkHint-Voice-Revision", "8").send(body());
    expect(r.status).toBe(403); expect(f.create).not.toHaveBeenCalled();
  });
  it("rejects deployment even if NODE_ENV says development", async () => {
    vi.stubEnv("REPLIT_DEPLOYMENT", "1"); const f = app();
    expect((await request(f.a).get("/api/chat-v1/capabilities")).body.hintFoxVoice.available).toBe(false);
  });
  it("does not grant another admin/ordinary user the owner's voice", async () => {
    const f = app(OTHER);
    expect((await request(f.a).get("/api/chat-v1/capabilities")).body.hintFoxVoice.available).toBe(false);
    const r = await request(f.a).post(path()).set("Authorization", "Bearer app").set("X-TalkHint-Voice-Revision", "8").send(body());
    expect(r.status).toBe(403); expect(r.body.error).toBe("OWNER_ONLY"); expect(f.create).not.toHaveBeenCalled();
  });
  it("requires release evidence even if client forges available:true", async () => {
    const f = app(OWNER, false);
    const r = await request(f.a).post(path()).set("Authorization", "Bearer app").set("X-TalkHint-Voice-Revision", "8")
      .send({ ...body(), hintFoxVoice: true });
    expect(r.status).toBe(503); expect(f.create).not.toHaveBeenCalled();
  });
  it("blocks iOS007 before any create or microphone admission", async () => {
    const f = app(); const r = await request(f.a).post(path()).set("Authorization", "Bearer app").send(body());
    expect(r.status).toBe(426); expect(f.create).not.toHaveBeenCalled();
  });
  it("passes the approved immutable request only after all gates", async () => {
    const f = app(); const url = path(), b = body();
    const r = await request(f.a).post(url).set("Authorization", "Bearer app").set("X-TalkHint-Voice-Revision", "8").send(b);
    expect(r.status).toBe(201); expect(r.headers["cache-control"]).toBe("no-store");
    expect(f.create).toHaveBeenCalledWith("owner", url.split("/")[4], b);
  });
  it("keeps status/stop/reconcile usable when release later closes", async () => {
    const f = app(OWNER, false), id = randomUUID();
    const stop = vi.spyOn(f.runtime, "stop").mockResolvedValue({ state: "ended" } as any);
    const r = await request(f.a).post(`/api/chat-v1/hintfox/sessions/${id}/stop`).set("Authorization", "Bearer app").send({});
    expect(r.status).toBe(200); expect(stop).toHaveBeenCalledWith("owner", id);
  });
  it("rejects cookie mutation without same-origin explicit intent", async () => {
    const f = app(); const r = await request(f.a).post(path()).set("X-TalkHint-Voice-Revision", "8").send(body());
    expect(r.status).toBe(403); expect(f.create).not.toHaveBeenCalled();
  });
  it("returns explicit missing-configuration denial, no provider probe", async () => {
    vi.stubEnv("OPENAI_API_KEY", ""); const f = app();
    const r = await request(f.a).post(path()).set("Authorization", "Bearer app").set("X-TalkHint-Voice-Revision", "8").send(body());
    expect(r.status).toBe(503); expect(r.body.error).toBe("NOT_CONFIGURED");
  });
});
