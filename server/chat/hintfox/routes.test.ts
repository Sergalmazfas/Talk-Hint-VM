import express from "express";
import request from "supertest";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { randomUUID } from "node:crypto";
import { chatRouter } from "../routes";
import { HintFoxRuntime } from "./runtime";
import { revision } from "./policy";
import { voicePhoneContexts } from "../../assistants/phoneContext";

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
  vi.stubEnv("HINTFOX_PRODUCTION_OWNER_PILOT", "false"); vi.stubEnv("HINTFOX_PRODUCTION_RELEASE_VERIFIED", "false");
  vi.stubEnv("BENCHMARK_ADMIN_EMAILS", OWNER); vi.stubEnv("OPENAI_API_KEY", "offline-fixture-not-a-real-key");
});
afterEach(() => { vi.restoreAllMocks(); vi.unstubAllEnvs(); });
describe("HintFox REST access gates", () => {
  it("accepts only the owner's active voice context and supports permission revocation", async () => {
    const f = app(), id = randomUUID();
    vi.spyOn(f.runtime.store, "own").mockResolvedValue({ id, conversation_id: "chat", state: "active" } as any);
    const context = { localTime: new Date().toISOString(), timeZone: "UTC",
      location: { latitude: 41.9, longitude: -87.6, accuracyMeters: 10, capturedAt: new Date().toISOString() } };
    expect((await request(f.a).post(`/api/chat-v1/hintfox/sessions/${id}/context`).set("Authorization", "Bearer app").send(context)).status).toBe(200);
    expect(voicePhoneContexts.get("owner", "chat", id)?.location).toBeDefined();
    expect((await request(f.a).post(`/api/chat-v1/hintfox/sessions/${id}/context`).set("Authorization", "Bearer app").send({ ...context, location: undefined })).status).toBe(200);
    expect(voicePhoneContexts.get("owner", "chat", id)?.location).toBeUndefined();
    const other = app(OTHER);
    expect((await request(other.a).post(`/api/chat-v1/hintfox/sessions/${id}/context`).set("Authorization", "Bearer app").send(context)).status).toBe(403);
    expect((await request(f.a).post(`/api/chat-v1/hintfox/sessions/${id}/context`).set("Authorization", "Bearer app").send({ ...context, location: { ...context.location, latitude: 200 } })).status).toBe(400);
  });
  it("preserves existing capabilities and adds an owner Dev-only contract", async () => {
    const f = app(); const r = await request(f.a).get("/api/chat-v1/capabilities");
    expect(r.status).toBe(200);
    expect(r.body).toMatchObject({ ai: { available: true }, hintFoxVoice: {
      available: true, contractVersion: 1, clientRevisionRequired: 8, voice: "marin", transport: "talkhint-live-ws" } });
    expect(f.create).not.toHaveBeenCalled();
  });
  it.each(["production", "test"])("supports production by default but not an unknown %s environment", async env => {
    vi.stubEnv("NODE_ENV", env); const f = app();
    expect((await request(f.a).get("/api/chat-v1/capabilities")).body.hintFoxVoice.available).toBe(env === "production");
    const r = await request(f.a).post(path()).set("Authorization", "Bearer app")
      .set("X-TalkHint-Voice-Revision", env === "production" ? "9" : "8").send(body());
    expect(r.status).toBe(env === "production" ? 201 : 403);
    if (env === "production") expect(f.create).toHaveBeenCalledOnce();
    else expect(f.create).not.toHaveBeenCalled();
  });
  it("recognizes deployment even if NODE_ENV says development", async () => {
    vi.stubEnv("REPLIT_DEPLOYMENT", "1"); const f = app();
    expect((await request(f.a).get("/api/chat-v1/capabilities")).body.hintFoxVoice.available).toBe(true);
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

describe("HintFox production owner pilot v2", () => {
  function production(pilot = "true", verified = "true") {
    vi.stubEnv("NODE_ENV", "production"); vi.stubEnv("REPLIT_DEPLOYMENT", "1");
    vi.stubEnv("HINTFOX_PRODUCTION_OWNER_PILOT", pilot);
    vi.stubEnv("HINTFOX_PRODUCTION_RELEASE_VERIFIED", verified);
  }
  it.each([["false", "false"], ["true", "false"], ["false", "true"], ["TRUE", "true"], ["true", "1"]])(
    "ignores retired pilot=%s verified=%s flags", async (p, v) => {
      production(p, v); const f = app();
      const cap = (await request(f.a).get("/api/chat-v1/capabilities")).body.hintFoxVoice;
      expect(cap).toMatchObject({ available: true, environment: "production", contractVersion: 2, ownerPilot: true });
      expect((await request(f.a).post(path()).set("Authorization", "Bearer app")
        .set("X-TalkHint-Voice-Revision", "9").send({ ...body(), contractVersion: 2 })).status).toBe(201);
      expect(f.create).toHaveBeenCalledOnce();
    });
  it("advertises exact v2/revision9 for the sole owner only", async () => {
    production(); const f = app();
    expect((await request(f.a).get("/api/chat-v1/capabilities")).body.hintFoxVoice).toMatchObject({
      available: true, environment: "production", contractVersion: 2, clientRevisionRequired: 9, ownerPilot: true,
    });
    const b = { ...body(), contractVersion: 2 }, url = path();
    expect((await request(f.a).post(url).set("Authorization", "Bearer app")
      .set("X-TalkHint-Voice-Revision", "9").send(b)).status).toBe(201);
    expect(f.create).toHaveBeenCalledWith("owner", url.split("/")[4], b);
    const other = app(OTHER);
    expect((await request(other.a).get("/api/chat-v1/capabilities")).body.hintFoxVoice)
      .toMatchObject({ available: false, ownerPilot: false });
    expect((await request(other.a).post(path()).set("Authorization", "Bearer app")
      .set("X-TalkHint-Voice-Revision", "9").send(b)).status).toBe(403);
    vi.stubEnv("BENCHMARK_ADMIN_EMAILS", `${OWNER},${OTHER}`);
    expect((await request(f.a).get("/api/chat-v1/capabilities")).body.hintFoxVoice.available).toBe(false);
  });
  it("rejects iOS008 header and v1 body even if flags/capability are forged", async () => {
    production(); const f = app();
    expect((await request(f.a).post(path()).set("Authorization", "Bearer app")
      .set("X-TalkHint-Voice-Revision", "8").send(body())).status).toBe(426);
    expect(f.create).not.toHaveBeenCalled();
    f.create.mockRestore();
    const prepare = vi.spyOn(f.runtime.store, "prepare");
    expect((await request(f.a).post(path()).set("Authorization", "Bearer app")
      .set("X-TalkHint-Voice-Revision", "9").send(body())).status).toBe(426);
    expect(prepare).not.toHaveBeenCalled();
  });
  it("keeps recovery and budget readable when either flag is OFF", async () => {
    production("false", "true"); const f = app();
    const stop = vi.spyOn(f.runtime, "stop").mockResolvedValue({ state: "ended" } as any);
    expect((await request(f.a).get("/api/chat-v1/voice-sessions/budget")).status).toBe(200);
    expect((await request(f.a).post(`/api/chat-v1/hintfox/sessions/${randomUUID()}/stop`)
      .set("Authorization", "Bearer app").send({})).status).toBe(200);
    expect(stop).toHaveBeenCalledOnce();
  });
  it("retains key/release gates but ignores retired unknown/active/daily budget blockers", async () => {
    production();
    for (const flags of [{ blockedByUnknown: true }, { activeSession: { persona: "agata" } }, { remainingMicroUsd: 0 }]) {
      const f = app();
      vi.mocked(f.runtime.store.refreshBudget).mockResolvedValue({ remainingMicroUsd: 5_000_000,
        blockedByUnknown: false, activeSession: null, ...flags } as any);
      expect((await request(f.a).get("/api/chat-v1/capabilities")).body.hintFoxVoice.available).toBe(true);
    }
    expect((await request(app(OWNER, false).a).get("/api/chat-v1/capabilities")).body.hintFoxVoice.available).toBe(false);
    vi.stubEnv("OPENAI_API_KEY", "");
    expect((await request(app().a).get("/api/chat-v1/capabilities")).body.hintFoxVoice.available).toBe(false);
  });
  it("advertises direct-start and never reads or enforces a monthly budget in capability", async () => {
    production(); const f = app();
    expect((await request(f.a).get("/api/chat-v1/capabilities")).body.hintFoxVoice)
      .toMatchObject({ available: true, consentRequired: false, budgetPolicy: "monthly-postpaid-v1" });
    vi.mocked(f.runtime.store.refreshBudget).mockResolvedValue({ blocked: true } as any);
    expect((await request(f.a).get("/api/chat-v1/capabilities")).body.hintFoxVoice)
      .toMatchObject({ available: true, budgetEnforced: false });
    expect(f.runtime.store.refreshBudget).not.toHaveBeenCalled();
  });
});
