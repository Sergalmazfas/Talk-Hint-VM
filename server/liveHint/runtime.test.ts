import { afterAll, beforeAll, beforeEach, expect, it, vi } from "vitest";
import express from "express";
import type { Server } from "node:http";

const db = vi.hoisted(() => ({ query: vi.fn() }));
const calls = vi.hoisted(() => ({ getUser: vi.fn(), mergeCallMetadataByCallSid: vi.fn(async () => {}) }));
const prefs = vi.hoisted(() => ({ preference: vi.fn(async () => "deepHint"), set: vi.fn(async (_o: string, p: string) => p),
  status: vi.fn(async () => ({ remainingMicroUsd: 20e6 })) }));
vi.mock("../db", () => ({ pool: db }));
vi.mock("../storage", () => ({ storage: calls }));
vi.mock("./store", () => ({ LiveHintStore: class {
  preference = prefs.preference; set = prefs.set; status = prefs.status;
} }));
import { registerLiveHintRoutes, startHintProvider, stopHintProvider, recordHintDeviceTiming } from "./runtime";

let server: Server, base: string;
beforeAll(async () => {
  const app = express(); app.use(express.json());
  registerLiveHintRoutes(app, (req, res, next) => {
    const email = req.headers["x-test-email"];
    if (!email) { res.sendStatus(401); return; }
    (req as any).user = { id: "owner-test", email }; next();
  });
  await new Promise<void>(resolve => { server = app.listen(0, "127.0.0.1", resolve); });
  base = `http://127.0.0.1:${(server.address() as any).port}/api/settings/hint-provider`;
});
afterAll(() => new Promise<void>((resolve, reject) => server.close(e => e ? reject(e) : resolve())));
beforeEach(() => {
  vi.stubEnv("NODE_ENV", "development"); vi.stubEnv("REPLIT_DEPLOYMENT", "0");
  vi.stubEnv("BENCHMARK_ADMIN_EMAILS", "test-owner@example.invalid");
  vi.stubEnv("LIVEHINT_DEV_VERIFIED", "true");
  vi.stubEnv("HINT_EAGER_DEV_ENABLED", "");
  vi.stubEnv("HINT_EAGER_OWNER_PILOT", "");
  vi.stubEnv("REALHINT_PRODUCTION_OWNER_PILOT", "");
  db.query.mockReset(); db.query.mockResolvedValue({ rows: [], rowCount: 1 });
  prefs.status.mockResolvedValue({ remainingMicroUsd: 20e6 });
  prefs.preference.mockResolvedValue("deepHint");
  calls.getUser.mockResolvedValue({ email: "test-owner@example.invalid" });
});
const req = (path = "", body?: any, owner = true) => fetch(base + path, {
  method: body ? "POST" : "GET",
  headers: { "x-test-email": owner ? "test-owner@example.invalid" : "other@example.invalid", "content-type": "application/json" },
  ...(body ? { body: JSON.stringify(body) } : {}),
});
it("auth, sole owner and deployment marker guard every settings route", async () => {
  expect((await fetch(base)).status).toBe(401);
  expect((await req("", undefined, false)).status).toBe(403);
  vi.stubEnv("REPLIT_DEPLOYMENT", "1");
  expect((await req()).status).toBe(404);
  expect((await req("", { provider: "liveHint" })).status).toBe(404);
  expect((await req("/start", { provider: "liveHint" })).status).toBe(404);
});
it("default and strict settings format; persistent setting is per owner", async () => {
  expect((await (await req()).json()).provider).toBe("deepHint");
  expect((await req("", { provider: "other" })).status).toBe(400);
  expect((await req("", { provider: "liveHint", model: "other" })).status).toBe(400);
  expect((await req("", { provider: "liveHint" })).status).toBe(200);
  expect(prefs.set).toHaveBeenCalledWith("owner-test", "liveHint");
});
it("per-start selection is idempotent, conflicting tap rejected, consumed once", async () => {
  const input = { provider: "deepHint", clientRequestId: "4a0bbb0b-5c5b-488c-8dbd-a8460ad4b5a8" };
  expect((await req("/start", input)).status).toBe(200);
  expect((await req("/start", input)).status).toBe(200);
  expect((await req("/start", { ...input, provider: "liveHint" })).status).toBe(409);
  const sid = `CA${"a".repeat(32)}`;
  expect(await startHintProvider("owner-test", sid, () => "", () => {})).toBeUndefined();
  const timing = { callSid: sid, provider: "deepHint", utteranceId: 1,
    speechEndMonoMs: 100, cardVisibleMonoMs: 1100, clockId: input.clientRequestId };
  expect(await recordHintDeviceTiming("wrong-owner", timing)).toBe(false);
  expect(await recordHintDeviceTiming("owner-test", { ...timing, provider: "liveHint" })).toBe(false);
  expect(await recordHintDeviceTiming("owner-test", timing)).toBe(true);
  stopHintProvider(sid);
});
it("production never binds a call or starts Live even for sole owner", async () => {
  vi.stubEnv("REPLIT_DEPLOYMENT", "1");
  expect(await startHintProvider("owner-test", `CA${"b".repeat(32)}`, () => "", () => {})).toBeUndefined();
  expect(db.query).not.toHaveBeenCalled();
});
it("failed real validation cannot be selected or started by default", async () => {
  vi.stubEnv("LIVEHINT_DEV_VERIFIED", "");
  expect((await (await req()).json()).liveHintAvailable).toBe(false);
  expect((await req("", { provider: "liveHint" })).status).toBe(503);
  expect((await req("/start", { provider: "liveHint", clientRequestId: "4a0bbb0b-5c5b-488c-8dbd-a8460ad4b5a8" })).status).toBe(503);
});
it("exhausted test reserve blocks Live BEFORE an ordinary phone call, never DeepHint", async () => {
  prefs.status.mockResolvedValue({ remainingMicroUsd: 450_000 });
  expect(await (await req()).json()).toMatchObject({ provider: "deepHint", liveHintVerified: true,
    liveHintAvailable: false, unavailableReason: "LIVEHINT_TEST_BUDGET_BLOCKED" });
  expect((await req("/start", { provider: "liveHint", clientRequestId: "4a0bbb0b-5c5b-488c-8dbd-a8460ad4b5a8" })).status).toBe(503);
});
it("a legacy call without /start stays DeepHint even when the saved preference is LiveHint", async () => {
  prefs.preference.mockResolvedValue("liveHint");
  const sid = `CA${"c".repeat(32)}`;
  expect(await startHintProvider("owner-test", sid, () => "", () => {})).toBeUndefined();
  expect(calls.mergeCallMetadataByCallSid).toHaveBeenCalledWith(sid,
    expect.objectContaining({ hintProvider: "deepHint", liveHintModel: null }));
  stopHintProvider(sid);
});
it("v2 exposes the same pipeline for both models only behind the Dev gate", async () => {
  expect((await (await req("?contractVersion=2")).json()).sharedHintAvailable).toBe(false);
  vi.stubEnv("HINT_EAGER_DEV_ENABLED", "true");
  expect(await (await req("?contractVersion=2")).json()).toMatchObject({
    provider: "deepHint", sharedHintAvailable: true, liveHintAvailable: true, contractVersion: 2,
    labels: { deepHint: "DeepHint", liveHint: "RealHint" }, budgetScope: "hint-eager-dev-15",
  });
  const body = { provider: "deepHint", clientRequestId: "43d94521-baf0-4477-b58d-186740def41d",
    contractVersion: 2, supportsHintRevisions: true };
  expect((await req("/start", { ...body, supportsHintRevisions: false })).status).toBe(400);
  expect((await req("/start", body)).status).toBe(200);
  const s = await startHintProvider("owner-test", `CA${"d".repeat(32)}`, () => "", () => {});
  expect(s && "flux" in s).toBe(true);
  stopHintProvider(`CA${"d".repeat(32)}`);
});
it("production v2 uses voiceMonthly; deployment marker suffices and018 never gets new frames", async () => {
  vi.stubEnv("REPLIT_DEPLOYMENT", "1"); vi.stubEnv("NODE_ENV", undefined);
  vi.stubEnv("HINT_EAGER_OWNER_PILOT", "true"); vi.stubEnv("REALHINT_PRODUCTION_OWNER_PILOT", "true");
  expect((await req()).status).toBe(404);
  expect(await (await req("?contractVersion=2")).json()).toMatchObject({
    environment: "production", ownerPilot: true, budgetScope: "voiceMonthly", liveHintAvailable: true,
  });
  expect(db.query.mock.calls.some(([sql]) => String(sql).includes("chat_agata_sessions"))).toBe(true);
  expect((await req("?contractVersion=2", undefined, false)).status).toBe(403);
  vi.stubEnv("REALHINT_PRODUCTION_OWNER_PILOT", "");
  expect((await req("/start", { provider: "liveHint", clientRequestId: "43d94521-baf0-4477-b58d-186740def41d",
    contractVersion: 2, supportsHintRevisions: true })).status).toBe(503);
});
