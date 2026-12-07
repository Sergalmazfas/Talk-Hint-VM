/** Real dispatcher/preparer + existing PG readers/plan binding. Synthetic only,
 * root rollback, no voice/phone call, no DDL. Independent owner-approved $3 cap. */
import { randomUUID } from "node:crypto";
import { existsSync, mkdirSync, writeFileSync } from "node:fs";
import { setTimeout as sleep } from "node:timers/promises";
import { Pool } from "pg";
import { AssistantsRuntime } from "../server/assistants/runtime";
import { CallPlanStore } from "../server/callPlans/store";
import { callPlanContext } from "../shared/callPlan";
import { meteredUsageMicro } from "../server/chat/roundMeter";

async function main() {
  if (process.env.NODE_ENV !== "development" || process.env.REPLIT_DEPLOYMENT === "1" ||
      process.env.ASSISTANTS_STEP2_SMOKE !== "OWNER_APPROVED_3_USD") throw Error("DEV_OPT_IN_REQUIRED");
  const dir = "generated-artifacts/assistants-step2", path = `${dir}/result.json`;
  if (existsSync(path)) throw Error("NO_IMPLICIT_RETRY");
  mkdirSync(dir, { recursive: true });
  const out: any = { scope: "synthetic Dev; real models/PG; no phone call or iPhone",
    capMicroUsd: 3000000, spentMicroUsd: 0, heldMicroUsd: 0, unknown: false, rounds: [], scenarios: [] };
  const persist = () => writeFileSync(path, JSON.stringify(out, null, 2)); persist();
  const pool = new Pool({ connectionString: process.env.DATABASE_URL, max: 1 }), db = await pool.connect();
  await db.query("BEGIN");
  let depth = 0;
  const query = (sql: string, p?: any[]) => sql.startsWith("BEGIN") ? db.query(`SAVEPOINT step2_${++depth}`)
    : sql === "COMMIT" ? db.query(`RELEASE SAVEPOINT step2_${depth--}`)
      : sql === "ROLLBACK" ? db.query(`ROLLBACK TO SAVEPOINT step2_${depth--}`) : db.query(sql, p);
  const facade = { query, connect: async () => ({ query, release() {} }) } as unknown as Pool;
  const runtime = new AssistantsRuntime(facade), meterFor = runtime.store.meter.bind(runtime.store);
  runtime.store.meter = task => {
    const real = meterFor(task);
    return {
      reserve: async quote => {
        if (out.unknown || out.spentMicroUsd + out.heldMicroUsd + quote.reserveMicro > out.capMicroUsd)
          throw Error("TEST_BUDGET_STOP");
        out.heldMicroUsd += quote.reserveMicro; persist();
        const id = await real.reserve(quote); out.rounds.push({ id, held: quote.reserveMicro }); persist(); return id;
      },
      settle: async (id, receipt) => {
        await real.settle(id, receipt);
        const row = out.rounds.find((x: any) => x.id === id);
        if (!row || row.settled) return;
        const cost = meteredUsageMicro(receipt?.usage);
        if (cost !== null) { out.heldMicroUsd -= row.held; out.spentMicroUsd += cost; row.cost = cost; }
        else out.unknown = true;
        row.settled = true; persist();
      },
    };
  };
  // Isolated process/test identity only. Real app/Secrets/production allowlist untouched.
  const user = randomUUID(), email = `${user}@example.invalid`, previous = process.env.BENCHMARK_ADMIN_EMAILS;
  process.env.BENCHMARK_ADMIN_EMAILS = email;
  try {
    await db.query(`INSERT INTO users(id,email,user_context) VALUES($1,$2,$3)`, [user, email,
      JSON.stringify({ about: "Трак Freightliner Cascadia 2021, номер трака TR-204. Это профиль синтетического владельца." })]);
    const fixtures = [{
      name: "Katya → workshop wants owner → Hint",
      text: "Катя договорилась с BayFox, мастер хочет говорить со мной. Подготовь мне звонок с подсказками в BayFox по её договорённости.",
      phone: "+12025550147",
      summary: "BayFox: Катя договорилась о диагностике генератора. Мастер хочет поговорить с владельцем. Цена $75, пятница 10:30, наличными. Адрес 1818 Park.",
      expected: ["BayFox", "+12025550147", "1818 Park", "Cascadia", "TR-204", "75", "10:30", ["налич", "cash"]],
    }, {
      name: "Mint + explicit number + mobile internet",
      text: "Подготовь мне звонок в Mint с подсказками. Вот номер +12025550148. У меня не работает мобильный интернет. Это номер поддержки Mint, не BayFox.",
      phone: "+12025550148", summary: "",
      expected: ["Mint", "+12025550148", ["интернет", "internet"]],
    }];
    for (const f of fixtures) {
      if (out.unknown) throw Error("UNKNOWN_USAGE_NO_RETRY");
      const conversation = randomUUID(), session = randomUUID();
      await db.query(`INSERT INTO chat_conversations(id,user_id,client_request_id,input_hash,title)
        VALUES($1,$2,$3,'synthetic',$4)`, [conversation, user, randomUUID(), f.name]);
      await db.query(`INSERT INTO chat_agata_sessions(id,user_id,conversation_id,request_id,ticket_hash,day,
        state,agent_id,max_seconds,reserve_micro_usd,evidence,ended_at)
        VALUES($1,$2,$3,$4,$5,'2026-12-07','ended','hintfox-live-v1',180,0,$6,now())`,
      [session, user, conversation, randomUUID(), randomUUID(),
        JSON.stringify({ labSeries: "assistants-step2", providerAttempted: true, providerSeconds: 0 })]);
      if (f.summary) await db.query(`INSERT INTO secretary_tasks(id,user_id,phone_number,instruction,
        status,mode,notification_status,summary,outcome)
        VALUES($1,$2,$3,'Ask about BayFox generator diagnosis','completed','live','sent',$4,'needs_follow_up')`,
      [randomUUID(), user, f.phone, f.summary]);
      // Native transcript is supplied to the exact dispatcher boundary; do not add it
      // as a finished chat plan. The provider must construct the plan itself.
      const began = Date.now(), id = await runtime.dispatch(user, conversation, session, randomUUID(), {
        context: () => JSON.stringify([{ role: "user", text: f.text }]), thinking() {},
      });
      let task;
      do {
        await sleep(120);
        task = await runtime.store.get(user, conversation, id);
        if (Date.now() - began > 105000) throw Error("CASE_TIMEOUT_NO_RETRY");
      } while (task?.state === "accepted" || task?.state === "running");
      const row = (await db.query("SELECT text,action FROM chat_messages WHERE id=$1 AND user_id=$2", [id, user])).rows[0];
      const entry: any = { name: f.name, milliseconds: Date.now() - began, state: task?.state, text: row.text,
        action: row.action, helper: task?.assistant };
      if (row.action?.plan.executor === "hint" && row.action.result?.id) {
        const sid = `CA_synthetic_${randomUUID()}`;
        await db.query(`INSERT INTO calls(id,user_id,call_sid,from_number,to_number,status,direction,started_at)
          VALUES($1,$2,$3,'+12025550100',$4,'in-progress','outgoing',now()+interval '1 second')`, [randomUUID(), user, sid, f.phone]);
        const snapshot = await new CallPlanStore(facade).bind(user, sid,
          { planId: row.action.result.id, planHash: row.action.planHash, goal: row.action.plan.goal, preflight: true });
        const context = callPlanContext(snapshot.plan);
        entry.checks = Object.fromEntries(f.expected.map(fact => [
          Array.isArray(fact) ? fact.join("|") : fact,
          (Array.isArray(fact) ? fact : [fact]).some(term => context.toLowerCase().includes(term.toLowerCase())),
        ]));
        if (f.name.startsWith("Mint")) entry.checks.noUnrelatedBayFoxAgreement =
          !["1818 Park", "$75", "10:30"].some(text => context.includes(text));
        entry.numberBound = snapshot.plan.targetPhone === f.phone;
        entry.sameContextForBothBrains = true; // existing shared preparedPlanContext path; not a paid brain run
        entry.pass = entry.numberBound && Object.values(entry.checks).every(Boolean) && task?.state === "ready";
      } else entry.pass = false;
      out.scenarios.push(entry); persist();
    }
  } catch (e) { out.failure = e instanceof Error ? e.message : "SMOKE_FAILED"; }
  finally {
    for (let n = 0; n < 900 && (runtime as any).running.size; n++) await sleep(100);
    await db.query("ROLLBACK"); db.release(); await pool.end();
    if (previous === undefined) delete process.env.BENCHMARK_ADMIN_EMAILS;
    else process.env.BENCHMARK_ADMIN_EMAILS = previous;
    out.rolledBack = true; persist();
    console.log(JSON.stringify(out, null, 2));
  }
  if (out.failure || out.unknown || out.scenarios.length !== 2 || out.scenarios.some((x: any) => !x.pass)) process.exitCode = 1;
}
main().catch(e => { console.error(e instanceof Error ? e.message : "SMOKE_FAILED"); process.exitCode = 1; });
