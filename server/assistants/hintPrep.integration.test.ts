import { describe, expect, it, vi } from "vitest";
import { randomUUID } from "node:crypto";
import { Pool } from "pg";
import { AssistantStore } from "./store";
import { CallPlanStore } from "../callPlans/store";
import { proposedPlan } from "../chat/plans";
import { callPlanContext } from "../../shared/callPlan";
import { questionnairePlan } from "../callPlans/questionnaire";

describe.skipIf(process.env.ASSISTANT_DB_TESTS !== "1")("Hint prep real existing-schema rollback", () => {
  it("commits card/number-bound plan atomically; binds facts; rejects stale/cross-owner; cancellation revokes only pending plan", async () => {
    if (process.env.NODE_ENV !== "test" || process.env.REPLIT_DEPLOYMENT === "1") throw Error("DEV_TEST_ONLY");
    const pool = new Pool({ connectionString: process.env.DATABASE_URL, max: 1 }), db = await pool.connect();
    await db.query("BEGIN");
    let n = 0;
    const query = (sql: string, args?: any[]) => sql.startsWith("BEGIN")
      ? db.query(`SAVEPOINT hint_prep_${++n}`) : sql === "COMMIT" ? db.query(`RELEASE SAVEPOINT hint_prep_${n--}`)
        : sql === "ROLLBACK" ? db.query(`ROLLBACK TO SAVEPOINT hint_prep_${n--}`) : db.query(sql, args);
    const facade = { query, connect: async () => ({ query, release() {} }) } as unknown as Pool;
    const store = new AssistantStore(facade), plans = new CallPlanStore(facade);
    const user = randomUUID(), conversation = randomUUID(), session = randomUUID(), email = `${user}@example.invalid`;
    vi.stubEnv("BENCHMARK_ADMIN_EMAILS", email);
    try {
      await db.query("INSERT INTO users(id,email) VALUES($1,$2)", [user, email]);
      await db.query(`INSERT INTO chat_conversations(id,user_id,client_request_id,input_hash,title)
        VALUES($1,$2,$3,'synthetic','Hint prep rollback')`, [conversation, user, randomUUID()]);
      await db.query(`INSERT INTO chat_agata_sessions(id,user_id,conversation_id,request_id,ticket_hash,day,state,
        agent_id,max_seconds,reserve_micro_usd,evidence) VALUES($1,$2,$3,$4,$5,'2026-12-07','ended','hintfox-live-v1',180,0,'{}')`,
      [session, user, conversation, randomUUID(), randomUUID()]);
      expect(await store.authorized(user, conversation, session)).toBe(true);
      expect(await store.authorized("other", conversation, session)).toBe(false);
      const task = await store.accept(user, conversation, session, "hint", "Prepare Hint");
      await store.claim(task); await store.assign(task, "hint_prep");
      const plan = questionnairePlan({
        goal: "BayFox: уточнить диагностику генератора после договорённости Кати",
        history: [{ role: "user", content: "BayFox +12025550147; 1818 Park; Cascadia 2021; $75 Friday 10:30 cash." }],
        opening: { phraseEn: "I'm calling about the agreed diagnosis.", translation: "" },
      });
      expect(await store.finish(task, "Hint готов", proposedPlan(plan))).toBe(true);
      const message = (await db.query("SELECT action FROM chat_messages WHERE id=$1", [task.id])).rows[0];
      const id = message.action.result.id;
      expect((await plans.pending(user)).map(p => p.id)).toContain(id);
      expect(await plans.pending("other")).toEqual([]);
      const sid = `CA_synthetic_${randomUUID()}`;
      await db.query(`INSERT INTO calls(id,user_id,call_sid,from_number,to_number,status,direction,started_at)
        VALUES($1,$2,$3,'+12025550100',$4,'in-progress','outgoing',now()+interval '1 second')`, [randomUUID(), user, sid, plan.targetPhone]);
      const snapshot = await plans.bind(user, sid, { planId: id, planHash: message.action.planHash, preflight: true });
      const context = callPlanContext(snapshot.plan);
      for (const fact of ["+12025550147", "1818 Park", "Cascadia 2021", "$75", "10:30", "cash"])
        expect(context).toContain(fact);
      expect((await db.query("SELECT metadata FROM calls WHERE call_sid=$1", [sid])).rows[0].metadata.goalText).toBe(plan.goal);
      await store.cancel({ ...task, generation: 1 });
      expect((await db.query("SELECT status FROM hint_call_plans WHERE id=$1", [id])).rows[0].status).toBe("consumed");
      const next = await store.accept(user, conversation, session, "mint", "Mint");
      await store.claim(next); await store.assign(next, "hint_prep");
      const mint = { ...plan, goal: "Mint: интернет не работает", targetPhone: "+12025550148" };
      await store.finish(next, "Mint готов", proposedPlan(mint));
      const mintId = (await db.query("SELECT action FROM chat_messages WHERE id=$1", [next.id])).rows[0].action.result.id;
      await store.cancel(next);
      expect((await db.query("SELECT status FROM hint_call_plans WHERE id=$1", [mintId])).rows[0].status).toBe("superseded");
      expect(await store.finish(next, "late", proposedPlan(mint))).toBe(false);
      expect((await db.query("SELECT count(*)::int AS n FROM hint_call_plans WHERE user_id=$1", [user])).rows[0].n).toBe(2);
      // Deliberate save failure must roll back the ready card as well.
      const fail = await store.accept(user, conversation, session, "bad", "Bad number");
      await store.claim(fail); await store.assign(fail, "hint_prep");
      await expect(store.finish(fail, "must not be ready", { ...proposedPlan(plan), plan: { ...plan, targetPhone: undefined } }))
        .rejects.toThrow("HINT_TARGET_REQUIRED");
      expect((await store.get(user, conversation, fail.id))?.state).toBe("running");
    } finally { await db.query("ROLLBACK"); db.release(); await pool.end(); vi.unstubAllEnvs(); }
  });
});
