import { randomUUID } from "node:crypto";
import express, { type RequestHandler } from "express";
import request from "supertest";
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { dbReady, pool } from "../db";
import { LabStore } from "./store";
import { ChatLab } from "./service";
import { LabRunner } from "./runner";
import { syntheticCases } from "./fixtures";
import { labVariantInput } from "../../shared/chatLab";
import { snapshotVariant } from "./snapshots";
import { registerChatLabRoutes } from "./routes";
import { hash } from "./contracts";
import { ExistingProviderAdapter, type LabAdapter } from "./adapters";
import { QA_CRITERIA } from "./evaluation";
import { getTableConfig } from "drizzle-orm/pg-core";
import * as labSchema from "../../shared/chatLabSchema";
import { getWriteHealth } from "../storage";

const owners: string[] = [], prefix = `synthetic-chat-lab-${randomUUID()}-`;
const owner = () => { const id = prefix + randomUUID(); owners.push(id); return id; };
const store = new LabStore();
const disposals: (() => void)[] = [];
const adapter: LabAdapter = {
  preflight: async () => ({ available: true, provider: "synthetic", note: "Test only, no provider request." }),
  generate: vi.fn(async () => ({ text: "van flatbed", calls: [], complete: true, requestId: "req_test",
    usage: { input: 20, output: 4, raw: { synthetic: true } } })),
};
const variant = (more = {}) => labVariantInput.parse({
  name: "Synthetic test", model: "gpt-6-sol", track: "text", promptKind: "draft", maxOutputTokens: 256,
  tariff: { inputPerMillion: 2.5, outputPerMillion: 10, source: "Synthetic fixture tariff", confirmedAt: new Date().toISOString() }, ...more,
});
beforeAll(async () => { await dbReady; if (!pool) throw Error("Dev database is required for chat lab integration tests");
  await pool.query("SELECT 1 FROM chat_lab_runs LIMIT 1"); }, 30000);
afterEach(() => { vi.unstubAllEnvs(); for (const dispose of disposals.splice(0)) dispose(); });
afterAll(async () => {
  if (!pool) return;
  // Only synthetic rows created by this suite, in new lab tables; no application data touched.
  for (const table of ["chat_lab_charges", "chat_lab_reviews", "chat_lab_evaluations", "chat_lab_turns", "chat_lab_runs", "chat_lab_cases", "chat_lab_variants"]) {
    await pool.query(`DELETE FROM ${table} WHERE owner_id=ANY($1::text[])`, [owners]);
  }
}, 30000);
describe("real PostgreSQL ownership, atomic budget, persistence", () => {
  it("stores immutable versions and cannot read another owner's case", async () => {
    const a = owner(), b = owner(), payload = syntheticCases()[0];
    const first = await store.put(a, "cases", payload), same = await store.put(a, "cases", payload);
    expect(same.id).toBe(first.id);
    expect((await new LabStore().get(a, "cases", first.id)).hash).toBe(hash(payload));
    await expect(store.get(b, "cases", first.id)).rejects.toThrow("LAB_NOT_FOUND");
    expect(await store.list(b, "cases")).toEqual([]);
    await expect(store.put(a, "cases", { ...payload, source: "A silently changed source" })).rejects.toThrow("LAB_CASE_VERSION_EXISTS");
    expect((await store.put(a, "cases", { ...payload, version: 2 })).id).not.toBe(first.id);
  });
  it("records a failed write with its PostgreSQL code, but never private values", async () => {
    const secretText = "private-synthetic-value-not-for-logs", before = getWriteHealth().chat_lab_reviews?.writeFailures ?? 0;
    const fakePool = { query: vi.fn().mockRejectedValue(Object.assign(Error(secretText), { code: "42P01", detail: secretText })) };
    const failing = new LabStore(() => fakePool as any);
    const log = vi.spyOn(console, "error").mockImplementation(() => {});
    try {
      await expect(failing.child(owner(), randomUUID(), "reviews", {})).rejects.toThrow(secretText);
      const health = getWriteHealth().chat_lab_reviews;
      expect(health.writeFailures).toBe(before + 1); expect(health.lastError?.code).toBe("42P01");
      expect(JSON.stringify(health)).not.toContain(secretText);
      expect(JSON.stringify(log.mock.calls)).not.toContain(secretText);
    } finally { log.mockRestore(); }
  });
  it("Dev columns, indexes and owner foreign keys match the declared Publish schema", async () => {
    for (const table of Object.values(labSchema)) {
      const cfg = getTableConfig(table);
      const columns = (await pool!.query("SELECT column_name,is_nullable,data_type FROM information_schema.columns WHERE table_schema='public' AND table_name=$1 ORDER BY ordinal_position", [cfg.name])).rows;
      expect(columns.map(c => c.column_name)).toEqual(cfg.columns.map(c => c.name));
      expect(columns.map(c => c.data_type)).toEqual(cfg.columns.map(c => c.getSQLType()));
      expect(columns.map(c => c.is_nullable)).toEqual(cfg.columns.map(c => c.notNull ? "NO" : "YES"));
      const indexes = (await pool!.query("SELECT indexname FROM pg_indexes WHERE schemaname='public' AND tablename=$1 AND indexname NOT LIKE '%_pkey'", [cfg.name])).rows;
      expect(indexes.map(i => i.indexname).sort()).toEqual([
        ...cfg.indexes.map(i => i.config.name), ...cfg.uniqueConstraints.map(c => c.name),
      ].sort());
      const uniqueConstraints = (await pool!.query(
        "SELECT conname, convalidated, condeferrable, pg_get_constraintdef(oid) AS definition FROM pg_constraint WHERE contype='u' AND conrelid=$1::regclass",
        [cfg.name])).rows;
      expect(uniqueConstraints.map(c => c.conname).sort()).toEqual(cfg.uniqueConstraints.map(c => c.name).sort());
      if (cfg.name === "chat_lab_runs") expect(uniqueConstraints).toEqual([{
        conname: "chat_lab_runs_owner_id", convalidated: true, condeferrable: false,
        definition: "UNIQUE (owner_id, id)",
      }]);
      const fks = (await pool!.query("SELECT conname FROM pg_constraint WHERE contype='f' AND conrelid=$1::regclass", [cfg.name])).rows;
      expect(fks.length).toBe(cfg.foreignKeys.length);
      expect(fks.map(f => f.conname).sort()).toEqual(cfg.foreignKeys.map(f => f.getName()).sort());
    }
  });
  it("one owner cannot create parallel or conflicting batches across tabs", async () => {
    const a = owner();
    const [x, y] = await Promise.allSettled([store.createRun(a, randomUUID(), {}), store.createRun(a, randomUUID(), {})]);
    expect([x, y].filter(r => r.status === "fulfilled")).toHaveLength(1);
    expect([x, y].filter(r => r.status === "rejected")).toHaveLength(1);
  });
  it("idempotency survives another store instance and claim happens only once", async () => {
    const a = owner(), key = randomUUID(), r = await store.createRun(a, key, {});
    expect((await new LabStore().createRun(a, key, {})).id).toBe(r.id);
    const claims = await Promise.all([store.claim(a, r.id), new LabStore().claim(a, r.id)]);
    expect(claims.filter(Boolean)).toHaveLength(1);
  });
  it("concurrent reservations cannot cross $5 and settlement is idempotent", async () => {
    const a = owner(), r = await store.createRun(a, randomUUID(), {});
    await store.claim(a, r.id);
    const results = await Promise.allSettled([store.reserve(a, r.id, 2800000, {}), store.reserve(a, r.id, 2800000, {})]);
    expect(results.filter(x => x.status === "fulfilled")).toHaveLength(1);
    const charge = results.find(x => x.status === "fulfilled") as PromiseFulfilledResult<string>;
    await store.settle(a, r.id, charge.value, 1000, { requestId: "synthetic" });
    await store.settle(a, r.id, charge.value, 1000, { requestId: "synthetic" });
    const saved = await store.run(a, r.id); expect(saved.spent_micros).toBe(1000); expect(saved.held_micros).toBe(0);
  });
  it("unknown usage retains the entire hold and blocks blind new paid batches", async () => {
    const a = owner(), r = await store.createRun(a, randomUUID(), {});
    await store.claim(a, r.id);
    const charge = await store.reserve(a, r.id, 700000, {});
    await store.settle(a, r.id, charge, null, { timeout: true });
    await store.finish(a, r.id, "failed");
    const details = await store.details(a, r.id);
    expect(details.run.held_micros).toBe(700000);
    expect(details.charges[0].status).toBe("unknown");
    await expect(store.createRun(a, randomUUID(), {})).rejects.toThrow("LAB_ACTIVE_OR_UNRECONCILED_RUN");
  });
  it("rejects invalid amounts and owner substitution on charges/children/reviews", async () => {
    const a = owner(), b = owner(), r = await store.createRun(a, randomUUID(), {});
    await store.claim(a, r.id);
    await expect(store.reserve(a, r.id, -1, {})).rejects.toThrow();
    await expect(store.reserve(b, r.id, 100, {})).rejects.toThrow("LAB_NOT_FOUND");
    await expect(store.child(b, r.id, "reviews", {})).rejects.toThrow("LAB_NOT_FOUND");
    await expect(store.details(b, r.id)).rejects.toThrow("LAB_NOT_FOUND");
  });
  it("stop prevents any new paid request reservation", async () => {
    const a = owner(), r = await store.createRun(a, randomUUID(), {});
    await store.claim(a, r.id); await store.stop(a, r.id);
    await expect(store.reserve(a, r.id, 100, {})).rejects.toThrow("LAB_STOPPED");
  });
  it("restart marks expired work interrupted, holds unknown cost and never requeues it", async () => {
    const a = owner(), r = await store.createRun(a, randomUUID(), {});
    await store.claim(a, r.id); await store.reserve(a, r.id, 500, {});
    await pool!.query("UPDATE chat_lab_runs SET lease_until=now()-interval '1 second' WHERE owner_id=$1 AND id=$2", [a, r.id]);
    await store.recover();
    expect((await store.run(a, r.id)).status).toBe("interrupted");
    expect((await store.details(a, r.id)).charges[0].status).toBe("unknown");
    expect((await store.queued()).some(x => x.id === r.id)).toBe(false);
  });
});
describe("real runner, synthetic adapter only", () => {
  async function setup(more: Record<string, unknown> = {}) {
    const a = owner(), c = await store.put(a, "cases", syntheticCases()[0]);
    const v = await store.put(a, "variants", await snapshotVariant(variant()));
    const r = await store.createRun(a, randomUUID(), { snapshot: { cases: [c], variants: [v], judge: null }, ...more });
    return { a, c, v, r };
  }
  it("runs the same case A/B, persists answers, receipts, code checks and costs", async () => {
    const { a, c, v, r } = await setup();
    const w = await store.put(a, "variants", await snapshotVariant(variant({ name: "B" })));
    await pool!.query("UPDATE chat_lab_runs SET payload=$3 WHERE owner_id=$1 AND id=$2",
      [a, r.id, { snapshot: { cases: [c], variants: [v, w], judge: null } }]);
    await new LabRunner(store, adapter, () => true).execute(a, r.id);
    const d = await new LabStore().details(a, r.id);
    expect(d.run.status).toBe("completed"); expect(d.turns).toHaveLength(2);
    expect(d.run.spent_micros).toBeGreaterThan(0); expect(d.run.held_micros).toBe(0);
    expect(d.turns[0].payload.checks.some((c: any) => c.verdict === "unknown")).toBe(true);
  });
  it("records actual sandbox writes/tool results before continuing", async () => {
    const { a, r } = await setup(); let count = 0;
    const fake: LabAdapter = { ...adapter, generate: async () => ({
      text: ++count === 1 ? "" : "van flatbed", complete: true, usage: { input: 30, output: 4, raw: {} },
      calls: count === 1 ? [{ id: "tool1", name: "read_user_profile", args: {} }] : [],
    }) };
    await new LabRunner(store, fake, () => true).execute(a, r.id);
    const d = await store.details(a, r.id);
    expect(d.turns[0].payload.tools[0].sandboxOnly).toBe(true); expect(count).toBe(2);
  });
  it("unknown paid usage ends the run with a hold, never retries the answer", async () => {
    const { a, r } = await setup(), generate = vi.fn(async () => ({ text: "answer", calls: [], complete: true }));
    await new LabRunner(store, { ...adapter, generate }, () => true).execute(a, r.id);
    const saved = await store.run(a, r.id);
    expect(saved.status).toBe("failed"); expect(saved.held_micros).toBeGreaterThan(0);
    expect(generate).toHaveBeenCalledTimes(1);
  });
  it("unavailable/malformed judge stays unknown and cannot be accepted", async () => {
    const { a, c, v, r } = await setup();
    const judge = await store.put(a, "variants", await snapshotVariant(variant({ model: "claude-opus-5-5" })));
    await pool!.query("UPDATE chat_lab_runs SET payload=$3 WHERE owner_id=$1 AND id=$2",
      [a, r.id, { snapshot: { cases: [c], variants: [v], judge } }]);
    await new LabRunner(store, adapter, () => true).execute(a, r.id); // synthetic answer is intentionally not judge JSON
    const d = await store.details(a, r.id);
    expect(d.run.status).toBe("qa_incomplete"); expect(d.evaluations[0].payload.verdict).toBe("unknown");
    await expect(new ChatLab(store).review(a, r.id, { verdict: "accept", variantHash: v.hash, note: "Test" })).rejects.toThrow("LAB_ACCEPTANCE_NOT_READY");
  });
  it("acceptance pins a passing independently judged candidate, never changes production", async () => {
    const { a, c, v, r } = await setup();
    const judge = await store.put(a, "variants", await snapshotVariant(variant({ model: "claude-opus-5-5" })));
    await pool!.query("UPDATE chat_lab_runs SET payload=$3 WHERE owner_id=$1 AND id=$2",
      [a, r.id, { snapshot: { cases: [c], variants: [v], judge }, evidenceHash: "synthetic-evidence" }]);
    const fake: LabAdapter = { ...adapter, generate: async candidate => ({
      text: candidate.model === "claude-opus-5-5" ? JSON.stringify({ verdict: "pass", checks: QA_CRITERIA.map(name =>
        ({ name, verdict: "pass", sourceRefs: ["equipment"], reason: "Synthetic QA fixture" })) }) : "van flatbed",
      complete: true, calls: [], usage: { input: 100, output: 40, raw: { synthetic: true } },
    }) };
    await new LabRunner(store, fake, () => true).execute(a, r.id);
    const result = await new ChatLab(store).review(a, r.id, { verdict: "accept", variantHash: v.hash, note: "Synthetic acceptance" });
    expect(result.payload.productionChanged).toBe(false); expect(result.payload.proposedForRelease).toBe(true);
    expect(result.payload.variantHash).toBe(v.hash);
  });
  it("actual judge runner path satisfies a strict tool-less Anthropic HTTP contract", async () => {
    vi.stubEnv("OPENAI_API_KEY", "synthetic-key"); vi.stubEnv("ANTHROPIC_API_KEY", "synthetic-key");
    const { a, c, v, r } = await setup();
    const judge = await store.put(a, "variants", await snapshotVariant(variant({ model: "claude-opus-5-5" })));
    await pool!.query("UPDATE chat_lab_runs SET payload=$3 WHERE owner_id=$1 AND id=$2",
      [a, r.id, { snapshot: { cases: [c], variants: [v], judge } }]);
    const http = vi.fn(async (url: any, init: any) => {
      const body = JSON.parse(init.body);
      if (String(url).includes("api.anthropic.com")) {
        // Reject exactly as a strict provider would, rather than returning
        // unconditional success for an invalid request.
        if ("tools" in body || "tool_choice" in body) return new Response("tools required", { status: 400 });
        expect(body.model).toBe("claude-opus-5-5");
        expect(body.system).toContain(QA_CRITERIA[0]);
        return new Response(JSON.stringify({ stop_reason: "end_turn", content: [{ type: "text", text: JSON.stringify({
          verdict: "pass", checks: QA_CRITERIA.map(name => ({ name, verdict: "pass", sourceRefs: ["equipment"], reason: "Synthetic fixture" })),
        }) }], usage: { input_tokens: 100, output_tokens: 40 } }));
      }
      expect(url).toBe("https://api.openai.com/v1/responses");
      return new Response(JSON.stringify({ status: "completed", output: [{ type: "message",
        content: [{ type: "output_text", text: "van flatbed" }] }], usage: { input_tokens: 100, output_tokens: 40 } }));
    });
    await new LabRunner(store, new ExistingProviderAdapter(http), () => true).execute(a, r.id);
    const details = await store.details(a, r.id);
    expect(details.run.status).toBe("completed");
    expect(details.evaluations[0].payload.verdict).toBe("pass");
    expect(http.mock.calls.filter(([url]) => String(url).includes("api.anthropic.com"))).toHaveLength(1);
    expect(details.charges).toHaveLength(2);
  });
  it("drafts, mixed tracks, self-judging and changed extraction are rejected before admission", async () => {
    const a = owner(), lab = new ChatLab(store, adapter, () => false); lab.control(a, true);
    const c = await lab.putCase(a, syntheticCases()[0]);
    const draft = await lab.putCase(a, { ...syntheticCases()[0], name: "draft", status: "draft" });
    const v = await lab.putVariant(a, variant());
    const w = await lab.putVariant(a, variant({ track: "agata-text" }));
    await expect(lab.quote(a, { caseIds: [draft.id], variantIds: [v.id] })).rejects.toThrow("LAB_CASE_DRAFT");
    await expect(lab.quote(a, { caseIds: [c.id], variantIds: [v.id, w.id] })).rejects.toThrow("LAB_TRACKS_MUST_MATCH");
    await expect(lab.quote(a, { caseIds: [c.id], variantIds: [v.id], judgeVariantId: w.id })).rejects.toThrow("LAB_QA_MUST_BE_INDEPENDENT");
    const bad = syntheticCases()[1]; bad.attachments[0].extractionHash = "a".repeat(64);
    await expect(lab.putCase(a, bad)).rejects.toThrow("LAB_EXTRACTION_HASH_MISMATCH");
    const q = await lab.quote(a, { caseIds: [c.id], variantIds: [v.id] });
    expect(q.estimatedMicros).toBeGreaterThan(0); expect(q.capMicros).toBe(5_000_000);
  });
  it("paid admission requires fresh tariffs, preflight, prompt review and matching quote", async () => {
    const a = owner(), lab = new ChatLab(store, adapter, () => true); lab.control(a, true);
    const c = await lab.putCase(a, syntheticCases()[0]);
    const stale = await lab.putVariant(a, variant({ tariff: { inputPerMillion: 2.5, outputPerMillion: 10, source: "Unconfirmed",
      confirmedAt: "1970-01-01T00:00:00.000Z" } }));
    const s1 = { caseIds: [c.id], variantIds: [stale.id] }, q1 = await lab.quote(a, s1);
    await expect(lab.start(a, { selection: s1, quoteHash: q1.hash, consent: true, promptReviewed: true, idempotencyKey: randomUUID() }))
      .rejects.toThrow("LAB_TARIFF_CONFIRMATION_REQUIRED");
    const fresh = await lab.putVariant(a, variant()), selection = { caseIds: [c.id], variantIds: [fresh.id] };
    const q = await lab.quote(a, selection), body = { selection, quoteHash: q.hash, consent: true, promptReviewed: true, idempotencyKey: randomUUID() };
    await expect(lab.start(a, body)).rejects.toThrow("LAB_PREFLIGHT_REQUIRED");
    await lab.preflight(a, "gpt-6-sol");
    await expect(lab.start(a, { ...body, promptReviewed: false })).rejects.toThrow();
    await expect(lab.start(a, { ...body, quoteHash: "f".repeat(64) })).rejects.toThrow("LAB_QUOTE_CHANGED");
    // Admission test only: don't start even the synthetic runner concurrently with assertions.
    const execute = vi.spyOn(lab.runner, "execute").mockResolvedValue(undefined);
    try {
      const first = await lab.start(a, body), replay = await lab.start(a, body);
      expect(replay.id).toBe(first.id);
      expect((await store.run(a, first.id)).budget_micros).toBe(5_000_000);
    } finally { execute.mockRestore(); }
  });
  it("enabling or reopening the lab never automatically spends on an old queued batch", async () => {
    const a = owner(), generate = vi.fn(), fake = { ...adapter, generate };
    const lab = new ChatLab(store, fake, () => true);
    await store.createRun(a, randomUUID(), {});
    lab.control(a, true); await lab.tick();
    expect(generate).not.toHaveBeenCalled();
  });
  it("real private material cannot silently extend its retention through a corpus copy", async () => {
    vi.stubEnv("CHAT_LAB_PRIVATE_CORPUS_ENABLED", "");
    const a = owner(), lab = new ChatLab(store, adapter); lab.control(a, true);
    await expect(lab.putCase(a, { ...syntheticCases()[0], scope: "private" }))
      .rejects.toThrow("LAB_PRIVATE_RETENTION_APPROVAL_REQUIRED");
  });
});
describe("private Dev-only HTTP API", () => {
  function appFor(a: string, gate?: RequestHandler) {
    const app = express(), lab = new ChatLab(store, adapter, () => false);
    const gateFn: RequestHandler = gate ?? ((req, _res, next) => { (req as any).user = { id: a, email: "synthetic@invalid.test" }; next(); });
    const registered = registerChatLabRoutes(app, lab, gateFn); disposals.push(registered.dispose); return { app, lab };
  }
  it("is absent in production and deployments even when a paid flag is supplied", async () => {
    const { app } = appFor(owner()); vi.stubEnv("NODE_ENV", "production");
    expect((await request(app).get("/api/admin/chat-lab/status")).status).toBe(404);
    vi.stubEnv("NODE_ENV", "development"); vi.stubEnv("REPLIT_DEPLOYMENT", "1");
    expect((await request(app).get("/api/admin/chat-lab/status")).status).toBe(404);
  });
  it("enforces auth gate, header and JSON on writes; no-store on reads", async () => {
    vi.stubEnv("NODE_ENV", "development"); vi.stubEnv("REPLIT_DEPLOYMENT", "");
    const denied = appFor(owner(), (_req, res) => { res.sendStatus(401); });
    expect((await request(denied.app).get("/api/admin/chat-lab/catalog")).status).toBe(401);
    const { app } = appFor(owner());
    expect((await request(app).post("/api/admin/chat-lab/control").send({ enabled: true })).status).toBe(403);
    const s = await request(app).get("/api/admin/chat-lab/status");
    expect(s.headers["cache-control"]).toBe("no-store"); expect(s.body.enabled).toBe(false);
    expect((await request(app).post("/api/admin/chat-lab/control").set("X-Chat-Lab", "1").send({ enabled: true })).status).toBe(200);
  });
  it("free verify makes zero model requests and paid start is rejected", async () => {
    vi.stubEnv("NODE_ENV", "development"); vi.stubEnv("REPLIT_DEPLOYMENT", "");
    const a = owner(), { app, lab } = appFor(a); lab.control(a, true);
    const r = await request(app).post("/api/admin/chat-lab/verify").set("X-Chat-Lab", "1").send({});
    expect(r.body.paidRequests).toBe(0); expect(r.body.llmComparison).toBe(false);
    expect((await request(app).post("/api/admin/chat-lab/runs").set("X-Chat-Lab", "1").send({})).body.error).toBe("LAB_PAID_DISABLED");
  });
  it("full list/details never expose another owner", async () => {
    vi.stubEnv("NODE_ENV", "development"); vi.stubEnv("REPLIT_DEPLOYMENT", "");
    const a = owner(), b = owner(), run = await store.createRun(a, randomUUID(), {});
    const { app } = appFor(b);
    expect((await request(app).get(`/api/admin/chat-lab/runs/${run.id}`)).status).toBe(404);
    expect((await request(app).get("/api/admin/chat-lab/runs")).body.runs).toEqual([]);
  });
});
