import { afterEach, describe, expect, it, vi } from "vitest";
import express from "express";
import request from "supertest";
import { chatRouter } from "./routes";
import { chatVoiceAvailable, isChatVoiceOwner, requireChatVoiceOwner } from "./voiceAccess";

const owner = "owner@example.invalid";
const conversation = "11111111-1111-4111-8111-111111111111";
const message = "22222222-2222-4222-8222-222222222222";
const prefix = `/api/chat-v1/conversations/${conversation}`;
afterEach(() => vi.unstubAllEnvs());

function fixture(email: string | null = owner) {
  vi.stubEnv("NODE_ENV", "production");
  vi.stubEnv("BENCHMARK_ADMIN_EMAILS", owner);
  const svc = {
    send: vi.fn().mockResolvedValue({ created: true, message: {}, reply: {} }),
    cancelVoice: vi.fn().mockResolvedValue({ message: {} }),
    confirmPlan: vi.fn().mockResolvedValue({ message: {}, dialed: false }),
    agata: { recover: vi.fn().mockResolvedValue({ state: "ready" }) },
    repo: { one: vi.fn().mockResolvedValue({ id: message }) },
    speech: {
      stream: vi.fn(async (_u, _e, _c, _m, _b, res) => { res.status(204).end(); }),
      budget: { status: vi.fn().mockResolvedValue({ limitUsd: 5 }) },
      saveLatency: vi.fn().mockResolvedValue(undefined),
    },
  };
  const app = express();
  app.use(express.json());
  app.use("/api/chat-v1", chatRouter((req, _res, next) => {
    if (email) (req as any).user = { id: "authenticated-user", email };
    next();
  }, async () => svc as any));
  return { app, svc };
}
function post(app: express.Express, path: string, body = {}) {
  return request(app).post(path).set("Authorization", "Bearer native-test-fixture").send(body);
}

describe("Published owner-only voice pilot; all transports are fakes", () => {
  it("recovery uses server identity, rejects forged selectors, other users and anonymous requests", async () => {
    const path = "/api/chat-v1/agata/recovery";
    const {app,svc} = fixture();
    const response = await post(app,path);
    expect(response.status).toBe(200);
    expect(response.body).toEqual({state:"ready"});
    expect(svc.agata.recover).toHaveBeenCalledExactlyOnceWith("authenticated-user");
    svc.agata.recover.mockClear();
    for (const body of [{userId:"foreign"}, {sessionId:message}, {force:true}])
      expect((await post(app,path,body)).status).toBe(400);
    expect(svc.agata.recover).not.toHaveBeenCalled();
    for (const [email,status] of [[null,401],["other@example.invalid",403]] as const) {
      const other=fixture(email);
      expect((await post(other.app,path)).status).toBe(status);
      expect(other.svc.agata.recover).not.toHaveBeenCalled();
    }
    expect((await request(app).post(path).send({})).status).toBe(403);
    expect(svc.agata.recover).not.toHaveBeenCalled();
  });
  it("binds Agata consent to its session/card and rejects forged consent fields or non-owners", async () => {
    const {app,svc} = fixture();
    const path = `/api/chat-v1/agata/${message}/confirm`;
    const body = {conversationId:conversation,messageId:message,planHash:"a".repeat(64),mode:"voice"};
    expect((await post(app,path,body)).status).toBe(200);
    expect(svc.confirmPlan).toHaveBeenCalledWith("authenticated-user",conversation,message,body.planHash,
      undefined,{sessionId:message,mode:"voice"});
    svc.confirmPlan.mockClear();
    for (const invalid of [{...body,approvalText:"yes"},{...body,mode:"automatic"},{...body,planHash:"old"}])
      expect((await post(app,path,invalid)).status).toBe(400);
    expect(svc.confirmPlan).not.toHaveBeenCalled();
    const other = fixture("other@example.invalid");
    expect((await post(other.app,path,body)).status).toBe(403);
    expect(other.svc.confirmPlan).not.toHaveBeenCalled();
    const anonymous = fixture(null);
    expect((await post(anonymous.app,path,body)).status).toBe(401);
    expect(anonymous.svc.confirmPlan).not.toHaveBeenCalled();
  });
  it("voice approval is owner-only, exact, and still only prepares the existing signed review", async () => {
    const body = { planHash: "a".repeat(64), approvalText: "да" };
    const { app, svc } = fixture();
    expect((await post(app, `${prefix}/messages/${message}/confirm-plan`, body)).status).toBe(200);
    expect(svc.confirmPlan).toHaveBeenCalledWith("authenticated-user", conversation, message, body.planHash, "да");
    expect((await post(app, `${prefix}/messages/${message}/confirm-plan`, {
      ...body, approvalText: "да, но завтра",
    })).status).toBe(400);
    const other = fixture("other@example.invalid");
    expect((await post(other.app, `${prefix}/messages/${message}/confirm-plan`, body)).status).toBe(403);
    expect(other.svc.confirmPlan).not.toHaveBeenCalled();
  });
  it("keeps ambiguous or absent owner configuration closed", () => {
    fixture();
    expect(chatVoiceAvailable(isChatVoiceOwner(owner))).toBe(true);
    for (const value of ["", `${owner},second@example.invalid`]) {
      vi.stubEnv("BENCHMARK_ADMIN_EMAILS", value);
      expect(isChatVoiceOwner(owner)).toBe(false);
      expect(() => requireChatVoiceOwner(isChatVoiceOwner(owner))).toThrow("VOICE_OWNER_ONLY");
    }
  });
  it("can close production pilot without closing Dev voice", () => {
    fixture();
    expect(chatVoiceAvailable(true, false)).toBe(false);
    vi.stubEnv("NODE_ENV", "development");
    expect(chatVoiceAvailable(true, false)).toBe(true);
    expect(chatVoiceAvailable(false)).toBe(false);
  });
  it("rejects unauthenticated requests", async () => {
    const { app, svc } = fixture(null);
    expect((await request(app).get("/api/chat-v1/voice-budget")).status).toBe(401);
    expect(svc.speech.budget.status).not.toHaveBeenCalled();
  });
  it("rejects every voice endpoint for another authenticated user before work", async () => {
    const { app, svc } = fixture("other@example.invalid");
    expect((await request(app).get("/api/chat-v1/voice-budget")).status).toBe(403);
    for (const [path, body] of [
      [`${prefix}/messages`, { clientRequestId: message, text: "Hello", mode: "voice" }],
      [`${prefix}/messages/${message}/cancel-voice`, {}],
      [`${prefix}/messages/${message}/speech`, {}],
      [`${prefix}/voice-latency`, {}],
    ] as const) {
      const response = await post(app, path, body);
      expect(response.status).toBe(403);
      expect(response.body.error).toBe("VOICE_OWNER_ONLY");
    }
    for (const fn of [svc.send, svc.cancelVoice, svc.repo.one, svc.speech.stream,
      svc.speech.saveLatency, svc.speech.budget.status]) expect(fn).not.toHaveBeenCalled();
  });
  it("passes explicit owner authorization to existing voice send and cancellation", async () => {
    const { app, svc } = fixture();
    expect((await post(app, `${prefix}/messages`,
      { clientRequestId: message, text: "Hello", mode: "voice" })).status).toBe(202);
    expect(svc.send).toHaveBeenCalledWith("authenticated-user", conversation,
      expect.objectContaining({ mode: "voice" }), expect.any(Boolean), true);
    expect((await post(app, `${prefix}/messages/${message}/cancel-voice`)).status).toBe(200);
    expect(svc.cancelVoice).toHaveBeenCalledWith("authenticated-user", conversation, message, true);
  });
  it("uses the existing budget and speech paths only for the authenticated owner", async () => {
    const { app, svc } = fixture();
    expect((await request(app).get("/api/chat-v1/voice-budget")).body.limitUsd).toBe(5);
    expect(svc.speech.budget.status).toHaveBeenCalledWith("authenticated-user");
    expect((await post(app, `${prefix}/messages/${message}/speech`,
      { requestId: message, offset: 0, length: 6 })).status).toBe(204);
    expect(svc.speech.stream).toHaveBeenCalledWith("authenticated-user", owner,
      conversation, message, expect.any(Object), expect.any(Object));
  });
  it("checks owned message before saving production device timing", async () => {
    const { app, svc } = fixture();
    const timing = { requestId: message, messageId: message, speechEndToVadMs: 1200,
      sttMs: 100, submissionMs: 20, acceptedToFirstSentenceMs: 200,
      handoffWaitMs: 0, ttsToFirstRenderMs: 150, estimatedOutputLatencyMs: 10,
      speechEndToEstimatedFirstSoundMs: 1680 };
    expect((await post(app, `${prefix}/voice-latency`, timing)).status).toBe(200);
    expect(svc.repo.one).toHaveBeenCalledWith("authenticated-user", conversation, message);
    expect(svc.speech.saveLatency).toHaveBeenCalledWith("authenticated-user", timing);
    svc.repo.one.mockRejectedValueOnce(Error("storage unavailable"));
    expect((await post(app, `${prefix}/voice-latency`, timing)).status).toBe(503);
    expect(svc.speech.saveLatency).toHaveBeenCalledOnce();
  });
  it("does not accept a client-supplied owner flag or grant text messages call authority", async () => {
    const { app, svc } = fixture("other@example.invalid");
    expect((await post(app, `${prefix}/messages`,
      { clientRequestId: message, text: "Hello", mode: "voice", voiceOwner: true })).status).toBe(400);
    expect(svc.send).not.toHaveBeenCalled();
    expect((await post(app, `${prefix}/messages`,
      { clientRequestId: message, text: "Hello" })).status).toBe(202);
    expect(svc.send).toHaveBeenLastCalledWith("authenticated-user", conversation,
      expect.any(Object), expect.any(Boolean), false);
  });
});
