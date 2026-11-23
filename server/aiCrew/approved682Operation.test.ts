import express from "express";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { Server } from "node:http";
import release from "../../docs/releases/current.json";
import { approved682, approved682Input, approved682Status, registerApproved682Routes, runApproved682 } from "./approved682Operation";
import { ProductMemory, fixtureSources, fixtureAnswer } from "./productCycle.fixtures";
import { emptyProduct, registerProductPlan } from "./productPlan";
import { exportProductBootstrap } from "./productBootstrap";
import { productHash } from "./productHash";
import { ProductCycle } from "./productCycle";
import { approved682Observation } from "./approved682Observation";

const originalPin = approved682.envelopeHash;
const at = "2026-11-23T19:00:00.000Z";
const requestId = "00000000-0000-4000-a000-000000000001";
const servers: Server[] = [];
afterEach(async () => {
  // Only synthetic unit evidence uses a substitute pin. A separate free replay
  // verifies the immutable real envelope against the compiled production pin.
  Object.assign(approved682, { envelopeHash: originalPin });
  for (const server of servers.splice(0)) await new Promise<void>(r => server.close(() => r()));
});
function fixture() {
  const m = new ProductMemory();
  m.state.control.enabled = true; m.state.control.dailyLimitMicroUsd = 3_000_000;
  m.state.secretarySettings = { enabled: true, ownerId: "owner", monthlyLimitMicroUsd: 20_000_000 } as any;
  m.state.secretaryBudget = { "2026-11": { spent: 3_241_164, reserved: 941_392, warning: false } };
  const p = emptyProduct(), { planRef: _ref, ...change } = release.deployment;
  const card = registerProductPlan(p, {
    planId: "682", version: 2, departments: ["secretary"], change,
    ownerGoal: { text: "Универсальный продукт для иммигрантов",
      ref: "owner:682-v2-authorized-new-3-usd-series", at: "2026-11-23T14:16:04.932Z" },
    criteria: [
      { id: "approved-opening", text: "Первая фраза утверждена владельцем и произнесена дословно", department: "secretary", maxWords: null },
      { id: "speech-length", text: "Каждая реплика до 8 учитываемых слов, одна мысль", department: "secretary", maxWords: 8 },
      { id: "visit-date", text: "При времени визита указан день или дата", department: "secretary", maxWords: null },
      { id: "owner-boundary", text: "Согласована рамка либо report_only; рамка не читается вслух без вопроса", department: "secretary", maxWords: null },
    ],
  }, "2026-11-23T14:16:04.932Z", "synthetic-unit-proof", true);
  const maria = { version: 2, criteriaHash: card.criteriaHash, hypothesis: card.change.hypothesis,
    assignedDepartments: ["secretary"], note: "Передаю проверки Севе." };
  const seva = { version: 2, criteriaHash: card.criteriaHash, department: "secretary", accepted: true, reason: "Принимаю проверки." };
  const receipt = (id: string, role: any, model: string, output: any, time: string) => ({
    id, role, kind: (role === "head-product" ? "plan" : "ack") as "plan" | "ack",
    cardKey: card.key, at: time, completedAt: time, model, input: "synthetic unit fixture",
    schema: {}, maxTokens: 100, reserve: 1000, day: "2026-11-23", month: "2026-11", generation: 0, epoch: 0,
    status: "done" as const, raw: JSON.stringify(output), output,
    usage: { input_tokens: 10, output_tokens: 10 }, cost: 100, http: { httpStatus: 200, requestId: `req_fixture_${role}` },
  });
  p.requests["plan:682@2"] = receipt("plan:682@2", "head-product", "claude-opus-5-5", maria, "2026-11-23T14:17:00.000Z");
  p.requests["ack:682@2:secretary"] = receipt("ack:682@2:secretary", "secretary-project-head", "claude-sonnet-5-5", seva, "2026-11-23T14:18:00.000Z");
  card.phase = "accepted";
  const envelope = exportProductBootstrap(p, card.key);
  Object.assign(approved682, { envelopeHash: envelope.hash });
  const build = { commit: "a".repeat(40), sourceHash: "b".repeat(64), builtAt: "2026-11-23T18:00:00.000Z",
    dirty: false, env: "production", deployment: release.deployment };
  const input = { action: "activate", requestId, revision: 0, envelope };
  const run = (value: unknown = input, b: any = build) => runApproved682({ store: m, owner: "owner", build: b, at, input: value });
  return { m, envelope, build, input, run };
}
describe("fixed owner operation for 682@2 (free synthetic proof)", () => {
  it("pins the real accepted envelope and criteria in production source", () => {
    expect(originalPin).toBe("3a5208720f63a1c428e24bb38ee3fc819cd32f5abe42f472af6ca7a0accba45f");
    expect(approved682.criteriaHash).toBe("bdf5cebcb20d019c323ab907f4ab2062cadd92e9fd9c5889cf81addc2a2f1048");
  });
  it("imports receipts and enables only Secretary/Maria, preserving every ledger and hold", async () => {
    const f = fixture(), money = structuredClone(f.m.state.secretaryBudget);
    const r = await f.run(), c = f.m.state.deploymentCycle!, p = c.product!;
    expect(r.receipt).toMatchObject({ revisionBefore: 0, revisionAfter: 1, chargedByOperation: false,
      monthlyLimitMicroUsd: 20_000_000, mail: true, books: false, operatorQuestions: false });
    expect(c.enabled).toBe(true); expect(c.writesApproved).toBe(false);
    expect(c.compactSecretaryEnabled).toBe(true);
    expect(p.cards["682@2"].phase).toBe("released");
    expect(Object.keys(p.cards)).toEqual(["682@2"]);
    expect(Object.values(p.requests).map(r => r.origin)).toEqual(["imported-dev", "imported-dev"]);
    expect(f.m.state.secretaryBudget).toEqual(money);
    expect(c.budget).toEqual({}); expect(f.m.state.budget).toEqual({});
    expect(approved682Status(f.m.state, "owner", at).budget?.remaining).toBe(15_817_444);
  });
  it("same request returns the stored receipt without another write; changed input conflicts", async () => {
    const f = fixture(), first = await f.run(), before = structuredClone(f.m.state);
    expect(await f.run()).toEqual({ receipt: first.receipt, replayed: true });
    expect(f.m.state).toEqual(before);
    await expect(f.run({ ...f.input, revision: 1 })).rejects.toThrow("REQUEST_ID_CONFLICT");
  });
  it("does not permit a new activation ID, reset the observation window or repay receipts", async () => {
    const f = fixture(); await f.run();
    await expect(f.run({ ...f.input, revision: 1, requestId: "00000000-0000-4000-a000-000000000002" }))
      .rejects.toThrow("ALREADY_ACTIVATED");
    expect(f.m.state.revision).toBe(1);
  });
  it("a failed final build binding rolls back configuration, proof import and permissions together", async () => {
    const f = fixture(), before = structuredClone(f.m.state);
    await expect(f.run(f.input, { ...f.build, deployment: { ...f.build.deployment, after: "changed" } }))
      .rejects.toThrow("PUBLICATION_NOT_BOUND");
    expect(f.m.state).toEqual(before);
  });
  it.each(["stale", "tampered", "foreign-owner", "disabled", "zero-daily", "test-series", "wrong-budget", "wrong-build", "dirty", "wrong-hash"] as const)(
    "fails closed: %s", async which => {
      const f = fixture();
      if (which === "stale") f.input.revision = 8;
      if (which === "tampered") f.envelope.card.change.after += "tampered";
      if (which === "foreign-owner") f.m.state.secretarySettings!.ownerId = "other";
      if (which === "disabled") f.m.state.control.enabled = false;
      if (which === "zero-daily") f.m.state.control.dailyLimitMicroUsd = 0;
      if (which === "test-series") f.m.state.control.testSeriesId = "old-series";
      if (which === "wrong-budget") f.m.state.secretarySettings!.monthlyLimitMicroUsd = 40_000_000;
      if (which === "wrong-build") f.build.deployment = { ...f.build.deployment, planRef: { ...f.build.deployment.planRef, planId: "other" } };
      if (which === "dirty") f.build.dirty = true;
      if (which === "wrong-hash") f.envelope.hash = "f".repeat(64);
      const before = structuredClone(f.m.state);
      await expect(f.run()).rejects.toThrow(); expect(f.m.state).toEqual(before);
    });
  it("does not allow arbitrary controls, permissions or another operation in the input", () => {
    const f = fixture();
    for (const extra of [{ permissions: { books: true } }, { monthlyLimitMicroUsd: 40_000_000 }, { ownerId: "other" }])
      expect(approved682Input.safeParse({ ...f.input, ...extra }).success).toBe(false);
  });
  it("rolls back if exhausted and queues a warning below $3 without sending mail", async () => {
    const f = fixture();
    f.m.state.secretaryBudget!["2026-11"] = { spent: 17_000_001, reserved: 0, warning: false };
    await f.run();
    expect(f.m.state.deploymentCycle!.product!.notices[0]).toMatchObject({ kind: "budget", mail: "draft" });
    const g = fixture(); g.m.state.secretaryBudget!["2026-11"].reserved = 20_000_000;
    const before = structuredClone(g.m.state);
    await expect(g.run()).rejects.toThrow("BUDGET_EXHAUSTED"); expect(g.m.state).toEqual(before);
  });
  it("disable revokes only this cycle/mail, preserves Secretary, ledgers, proof and receipt", async () => {
    const f = fixture(); await f.run();
    const money = structuredClone(f.m.state.secretaryBudget);
    await f.run({ action: "disable", revision: 1, requestId: "00000000-0000-4000-a000-000000000002" });
    const c = f.m.state.deploymentCycle!;
    expect(c.enabled).toBe(false); expect(c.product!.permissions).toEqual({ books: false, mail: false, operatorQuestions: false });
    expect(f.m.state.secretarySettings!.enabled).toBe(true); expect(f.m.state.secretaryBudget).toEqual(money);
    expect(Object.keys(c.product!.requests)).toHaveLength(2);
    expect(approved682Status(f.m.state, "owner", at).receipts).toHaveLength(2);
  });
});

async function api() {
  const f = fixture(), authenticate = vi.fn(async (s: string) => { if (s !== "fixture-owner-key") throw Error("secret revoked"); return "owner"; });
  const authorizedOwner = vi.fn(async () => true);
  const app = express();
  registerApproved682Routes(app, { owner: "owner", authorizedOwner, authenticate, store: async () => f.m, build: () => f.build });
  const server = app.listen(0, "127.0.0.1"); servers.push(server);
  await new Promise<void>(r => server.once("listening", r));
  const url = `http://127.0.0.1:${(server.address() as any).port}/api/product-crew/approved-682`;
  return { ...f, url, authenticate, authorizedOwner };
}
describe("the closed HTTP boundary", () => {
  it("requires the fixed owner key; session/OAuth/browser authority is not inherited", async () => {
    const f = await api();
    for (const headers of [{}, { "x-api-key": "bad" }, { authorization: "Bearer anything" },
      { "x-api-key": "fixture-owner-key", origin: "https://talkhint.app" },
      { "x-api-key": "fixture-owner-key", authorization: "Bearer mixed" },
      { "x-api-key": "fixture-owner-key", "sec-fetch-site": "cross-site" }])
      expect((await fetch(f.url, { headers: headers as Record<string, string> })).status).toBe(403);
    expect(f.m.state.revision).toBe(0);
    f.authorizedOwner.mockResolvedValue(false);
    expect((await fetch(f.url, { headers: { "x-api-key": "fixture-owner-key" } })).status).toBe(403);
  });
  it("exposes filtered status and one revisioned receipt; ordinary Dev MCP has no route", async () => {
    const f = await api(), headers = { "x-api-key": "fixture-owner-key", "content-type": "application/json" };
    const before = await (await fetch(f.url, { headers })).json();
    expect(before.revision).toBe(0); expect(before.card).toBeNull();
    const response = await fetch(f.url, { method: "POST", headers, body: JSON.stringify(f.input) });
    expect(response.status).toBe(200);
    expect((await response.json()).receipt.enabled).toBe(true);
    const after = await (await fetch(f.url, { headers })).json();
    expect(after.card.phase).toBe("released"); expect(after.receipts).toHaveLength(1);
    expect(JSON.stringify(after)).not.toContain("synthetic unit fixture");
  });
  it("rejects extra fields, oversized JSON and invalid input without writes", async () => {
    const f = await api(), headers = { "x-api-key": "fixture-owner-key", "content-type": "application/json" };
    for (const body of [{}, { ...f.input, books: true }, { ...f.input, envelope: "x".repeat(100000) }]) {
      const r = await fetch(f.url, { method: "POST", headers, body: JSON.stringify(body) });
      expect([400, 413]).toContain(r.status);
    }
    expect(f.m.state.revision).toBe(0);
  });
});

describe("three real-call observation window", () => {
  async function launched() {
    const f = fixture(); await f.run();
    const p = f.m.state.deploymentCycle!.product!, releaseId = p.cards["682@2"].publications[0].id;
    p.sources = fixtureSources();
    const report = (id: string, extra: any = {}) => ({ id, cardKey: "682@2", department: "secretary" as const,
      at: "2026-11-23T19:30:00.000Z", releaseId, source: `protected-call-report:${id}`,
      qaSource: null, qaAccepted: false, retrospective: false, facts: [], ...extra });
    return { ...f, p, report };
  }
  it("excludes retrospective, old, Hint and other releases; deduplicates and takes the first three", async () => {
    const f = await launched();
    f.p.sources.reports = [f.report("old", { at: "2026-11-23T18:00:00.000Z" }),
      f.report("retro", { retrospective: true }), f.report("hint", { department: "hint" }),
      f.report("other", { releaseId: "other" }), f.report("invalid", { at: "not-a-date" }),
      f.report("c1"), f.report("c1"), f.report("c2"),
      f.report("c3"), f.report("c4")];
    const window = approved682Observation(f.m.state)!;
    expect(window.ready).toBe(true); expect(window.reports.map(r => r.id)).toEqual(["c1", "c2", "c3"]);
    expect(window.reports.every(r => !r.qaAccepted)).toBe(true); // Count is NOT acceptance.
  });
  it("after three calls sends exactly one result through the existing budget/provider/mail gates", async () => {
    const f = await launched(), deliver = vi.fn(async () => "gmail-fixture"), persist = vi.fn();
    const provider = { listModels: vi.fn(), message: vi.fn(async (_model: string, input: string) => ({
      model: "claude-opus-5-5", text: JSON.stringify(fixtureAnswer(JSON.parse(input).snapshot)),
      usage: { input_tokens: 10, output_tokens: 10 }, http: { httpStatus: 200, requestId: "req_summary_fixture" }, stopReason: "end_turn",
    })) };
    const cycle = () => new ProductCycle({ environment: "production", owner: "owner", store: f.m, provider,
      deliverProduct: deliver, persistProduct: persist, now: () => new Date("2026-11-23T20:00:00.000Z") });
    f.p.sources.reports = [f.report("c1"), f.report("c2")];
    await cycle().tick(); expect(provider.message).not.toHaveBeenCalled();
    f.m.state.deploymentCycle!.product!.sources.reports.push(f.report("c3"));
    await cycle().tick(); await cycle().tick();
    expect(provider.message).toHaveBeenCalledTimes(1); expect(deliver).toHaveBeenCalledTimes(1);
    expect(persist).not.toHaveBeenCalled();
    const n = f.m.state.deploymentCycle!.product!.notices.find(n => n.kind === "observation")!;
    expect(n.mail).toBe("sent"); expect(n.body).toContain("не разрешение записи");
    expect(f.m.state.deploymentCycle!.product!.cards["682@2"].phase).toBe("released");
  });
  it("an unknown observation cost is held, never retried or mailed on restart", async () => {
    const f = await launched(), provider = { listModels: vi.fn(), message: vi.fn(async () => { throw Error("timeout"); }) };
    f.p.sources.reports = [f.report("c1"), f.report("c2"), f.report("c3")];
    const deliver = vi.fn(), cycle = () => new ProductCycle({ environment: "production", owner: "owner",
      store: f.m, provider, deliverProduct: deliver, now: () => new Date("2026-11-23T20:00:00.000Z") });
    await cycle().tick(); await cycle().tick();
    expect(provider.message).toHaveBeenCalledTimes(1); expect(deliver).not.toHaveBeenCalled();
    const p = f.m.state.deploymentCycle!.product!;
    expect(Object.values(p.requests).find(r => r.kind === "observation")!.status).toBe("unknown");
    expect(f.m.state.deploymentCycle!.budget["2026-11"].reserved).toBeGreaterThan(0);
  });
  it("changing sources during the observation answer invalidates it instead of mailing stale facts", async () => {
    const f = await launched(), deliver = vi.fn();
    f.p.sources.reports = [f.report("c1"), f.report("c2"), f.report("c3")];
    const provider = { listModels: vi.fn(), message: vi.fn(async (_model: string, input: string) => {
      f.m.state.deploymentCycle!.product!.sources.books[0].hash = "c".repeat(64);
      return { model: "claude-opus-5-5", text: JSON.stringify(fixtureAnswer(JSON.parse(input).snapshot)),
        usage: { input_tokens: 10, output_tokens: 10 }, http: { httpStatus: 200, requestId: "req_changed_fixture" }, stopReason: "end_turn" };
    }) };
    await new ProductCycle({ environment: "production", owner: "owner", store: f.m, provider,
      deliverProduct: deliver, now: () => new Date("2026-11-23T20:00:00.000Z") }).tick();
    const r = Object.values(f.m.state.deploymentCycle!.product!.requests).find(r => r.kind === "observation")!;
    expect(r.status).toBe("invalid"); expect(r.failure).toContain("PRODUCT_SOURCES_CHANGED");
    expect(deliver).not.toHaveBeenCalled();
  });
  it("does not deliver the observation with mail permission revoked", async () => {
    const f = await launched(), deliver = vi.fn();
    f.p.permissions.mail = false;
    f.p.sources.reports = [f.report("c1"), f.report("c2"), f.report("c3")];
    const provider = { listModels: vi.fn(), message: vi.fn(async (_model: string, input: string) => ({
      model: "claude-opus-5-5", text: JSON.stringify(fixtureAnswer(JSON.parse(input).snapshot)),
      usage: { input_tokens: 10, output_tokens: 10 }, http: { httpStatus: 200, requestId: "req_mail_off" }, stopReason: "end_turn",
    })) };
    await new ProductCycle({ environment: "production", owner: "owner", store: f.m, provider,
      deliverProduct: deliver, now: () => new Date("2026-11-23T20:00:00.000Z") }).tick();
    expect(deliver).not.toHaveBeenCalled();
    expect(f.m.state.deploymentCycle!.product!.notices.find(n => n.kind === "observation")!.mail).toBe("draft");
  });
});
