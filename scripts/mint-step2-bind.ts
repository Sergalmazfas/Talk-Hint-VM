/** Explicit Dev verification of existing tables. No DDL/TEMP/TRUNCATE/DELETE.
 * All INSERT/UPDATE run in one outer transaction, always ROLLBACK.
 * The real CallPlanStore uses savepoints inside that transaction. */
import { Pool } from "pg";
import express from "express";
import request from "supertest";
import { randomUUID } from "node:crypto";
import { readFile, writeFile } from "node:fs/promises";
import assert from "node:assert/strict";
import { proposedPlan } from "../server/chat/plans";
import { CallPlanStore, planHash } from "../server/callPlans/store";
import { registerPreparedHintPlans } from "../server/callPlans/routes";
import { callPlanContext } from "../shared/callPlan";

async function main() {
  const guard = { development: process.env.NODE_ENV === "development",
    notDeployment: process.env.REPLIT_DEPLOYMENT !== "1", explicit: process.argv.includes("--dev-bind"),
    devHost: new URL(process.env.DATABASE_URL!).hostname === "helium" };
  if (Object.values(guard).some(value => !value)) {
    console.error(JSON.stringify({ guard }));
    throw Error("DEV_HELIUM_ONLY");
  }
  process.umask(0o077);
  const root = "generated-artifacts/mint-step2";
  const input = JSON.parse(await readFile(`${root}/input.json`, "utf8"));
  const prepared = JSON.parse(await readFile(
    "generated-artifacts/mint-step1/run-2026-12-07T16-01-04-824Z-519853.json", "utf8"));
  const pool = new Pool({ connectionString: process.env.DATABASE_URL, max: 1 });
  const db = await pool.connect();
  const output: any = { basis: "real_Dev_tables_outer_ROLLBACK_NOT_PSTN_or_iPhone", plans: [], checks: [] };
  let transaction = false;
  try {
    // Pre-write identity/schema checks. Never create a user/table/schema.
    const user = (await db.query("SELECT id FROM users ORDER BY id LIMIT 1")).rows[0]?.id;
    assert(user, "EXISTING_DEV_USER_REQUIRED");
    await db.query("SELECT id,user_id,target_phone,status,plan,plan_hash FROM hint_call_plans LIMIT 0");
    await db.query("SELECT id,user_id,to_number,call_sid,started_at,metadata FROM calls LIMIT 0");
    await db.query("BEGIN"); transaction = true;
    const sqlKinds = new Set<string>();
    const query = async (sql: string, params?: any[]) => {
      if (/\b(CREATE|ALTER|DROP|DELETE|TRUNCATE)\b/i.test(sql)) throw Error("FORBIDDEN_SQL");
      sqlKinds.add(sql.trim().split(/\s+/)[0]);
      if (sql === "BEGIN") return db.query("SAVEPOINT mint_step2_store");
      if (sql === "COMMIT") return db.query("RELEASE SAVEPOINT mint_step2_store");
      if (sql === "ROLLBACK") {
        await db.query("ROLLBACK TO SAVEPOINT mint_step2_store");
        return db.query("RELEASE SAVEPOINT mint_step2_store");
      }
      return db.query(sql, params);
    };
    const store = new CallPlanStore({ connect: async () => ({ query, release() {} }) } as any);
    const calls: string[] = [];
    const call = async (to: string, owner = user) => {
      const sid = "CA" + randomUUID().replace(/-/g, ""); calls.push(sid);
      await db.query(`INSERT INTO calls(id,user_id,call_sid,from_number,to_number,direction,status,started_at,metadata)
        VALUES($1,$2,$3,$4,$5,'outgoing','completed',now()+interval '1 second',$6::jsonb)`,
      [randomUUID(), owner, sid, "+12025550101", to, JSON.stringify({ mode: "hint", fixture: "mint_step2" })]);
      return sid;
    };
    // Call1: the original production Agata plan (SELECT only), replayed as a
    // NEW reviewed proposal. Never mutate the old approved plan/hash.
    // Call2: the already verified step1 questionnaire plan.
    for (const [index, original] of [input.calls[0].plan, prepared.preparation.plan].entries()) {
      const action = proposedPlan(original);
      assert(action.plan.targetPhone, "RECIPIENT_NOT_EXTRACTED");
      assert.equal(action.plan.targetPhone, input.calls[1].plan.targetPhone);
      const plan = { ...action.plan, intakeOrigin: index === 0 ? "app_chat" as const : "preparation" as const };
      const saved = await store.save(user, randomUUID(), plan);
      assert.equal(saved.planHash, action.planHash);
      const app = express();
      registerPreparedHintPlans(app, (req, _res, next) => {
        (req as any).user = { id: user }; next(); // isolated verifier app, NOT app auth bypass
      }, async () => store);
      const response = await request(app).get("/api/prepare/hint-plans");
      assert.equal(response.status, 200);
      assert.equal(response.headers["cache-control"], "no-store");
      const visible = response.body.plans.find((p: any) => p.id === saved.id);
      assert.equal(visible.plan.targetPhone, plan.targetPhone);
      assert.equal(visible.planHash, saved.planHash);
      // Exact fields the existing iPhone/TwiML boundary uses.
      const transmitted = { HintPrepared: "1", HintPlanId: visible.id,
        HintPlanHash: visible.planHash, HintGoal: visible.plan.goal, To: visible.plan.targetPhone };
      const sid = await call(transmitted.To);
      const bound = await store.bind(user, sid, { preflight: true, planId: transmitted.HintPlanId,
        planHash: transmitted.HintPlanHash, goal: transmitted.HintGoal });
      const metadata = (await db.query("SELECT metadata FROM calls WHERE user_id=$1 AND call_sid=$2", [user, sid])).rows[0].metadata;
      assert.equal(bound.id, saved.id);
      assert.equal(metadata.callPlan.hash, visible.planHash);
      assert.equal(metadata.goalText, plan.goal);
      assert.equal(metadata.callPlan.plan.targetPhone, transmitted.To);
      assert.equal(metadata.goalIntakeOrigin, plan.intakeOrigin);
      const context = callPlanContext(metadata.callPlan.plan);
      assert(context.includes(plan.goal));
      assert(context.includes(transmitted.To));
      assert.equal(planHash(metadata.callPlan.plan), saved.planHash);
      assert.deepEqual(await store.bind(user, sid, { planId: saved.id, planHash: saved.planHash }), bound);
      output.plans.push({ id: saved.id, hash: saved.planHash, callSid: sid, plan: metadata.callPlan.plan,
        transmitted, goalText: metadata.goalText, preparedPlanContext: context, boundAndReadBack: true });
      output.checks.push(`call${index + 1}:proposal->save->GET->wire->bind->metadata->brain PASS`);
      const otherSid = await call("+12025550199");
      await assert.rejects(store.bind(user, otherSid, { planId: saved.id, planHash: saved.planHash }));
      await assert.rejects(store.bind(user, sid, { planId: saved.id, planHash: "0".repeat(64) }));
    }
    const specific = await store.save(user, randomUUID(), { ...output.plans[0].plan, targetPhone: "+12025550197" });
    const unselectedSid = await call("+12025550197");
    assert.equal(await store.bind(user, unselectedSid, { preflight: true }), null);
    const wrongSid = await call("+12025550196");
    await assert.rejects(store.bind(user, wrongSid, { planId: specific.id, planHash: specific.planHash }));
    assert.equal(await store.bind("unrelated-fixture-owner", wrongSid, {
      planId: specific.id, planHash: specific.planHash }), null);
    await db.query("UPDATE hint_call_plans SET expires_at=now()-interval '1 second' WHERE id=$1", [specific.id]);
    await assert.rejects(store.bind(user, unselectedSid, { planId: specific.id, planHash: specific.planHash }));
    const generic = await store.save(user, randomUUID(), { ...input.calls[0].plan, targetPhone: undefined });
    const genericSid = await call("+12025550195");
    assert.equal(await store.bind(user, genericSid), null);
    assert.equal(await store.bind(user, genericSid, { preflight: true }), null);
    output.checks.push("wrong_target/hash/owner/expired/consumed/no_selection/null_target PASS");
    output.sqlKinds = [...sqlKinds];
    output.fixtureCallIds = calls;
    await db.query("ROLLBACK"); transaction = false;
    const remaining = (await db.query("SELECT count(*)::int AS n FROM calls WHERE call_sid=ANY($1::text[])", [calls])).rows[0].n;
    assert.equal(remaining, 0);
    output.rolledBack = true; output.remainingFixtureCalls = remaining;
    await writeFile(`${root}/bound-plans.json`, JSON.stringify(output, null, 2), { mode: 0o600 });
    console.log(JSON.stringify({ checks: output.checks, rolledBack: true, remainingFixtureCalls: remaining,
      ddl: false, productionWrites: false, plans: output.plans.length }));
  } finally {
    if (transaction) await db.query("ROLLBACK");
    db.release(); await pool.end();
  }
}
main().catch(e => {
  console.error(JSON.stringify({ code: e.code ?? e.name ?? "MINT_STEP2_BIND_FAILED",
    site: e.stack?.split("\n").find((s: string) => s.includes("scripts/mint-step2-bind.ts"))?.trim() }));
  process.exitCode = 1;
});
