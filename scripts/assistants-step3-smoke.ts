/** Owner-approved $3: real dispatcher/Tables model, synthetic XLSX/PG, no Live audio/phone/mail. */
import { existsSync, mkdirSync, writeFileSync, readFileSync, copyFileSync, constants } from "node:fs";
import { randomUUID } from "node:crypto";
import { AssistantsRuntime } from "../server/assistants/runtime";
import { meteredUsageMicro } from "../server/chat/roundMeter";
import { withTableLab } from "./assistants-step3-fixture";

async function main() {
  if (process.env.NODE_ENV !== "development" || process.env.REPLIT_DEPLOYMENT === "1" ||
    process.env.ASSISTANTS_STEP3_SMOKE !== "OWNER_APPROVED_3_USD") throw Error("DEV_OPT_IN_REQUIRED");
  const dir = "generated-artifacts/assistants-step3", file = `${dir}/result.json`;
  let previous: any;
  if (existsSync(file)) {
    if (process.argv[2] !== "context-fix") throw Error("NO_IMPLICIT_RETRY");
    previous = JSON.parse(readFileSync(file, "utf8"));
    if (previous.pass || previous.unknown || previous.heldMicroUsd || !previous.rolledBack) throw Error("NO_UNSAFE_RETRY");
    copyFileSync(file, `${dir}/attempt1.json`, constants.COPYFILE_EXCL);
  }
  mkdirSync(dir, { recursive: true });
  const out: any = { capMicroUsd: 3000000, spentMicroUsd: previous?.spentMicroUsd ?? 0,
    priorSpentMicroUsd: previous?.spentMicroUsd ?? 0, heldMicroUsd: 0, unknown: false, rounds: [],
    scope: "Synthetic XLSX made by Python/openpyxl, real unchanged models/PG; no phone/Live audio/mail or production",
    operations: [], restartedWhileWaiting: false, pass: false };
  const persist = () => writeFileSync(file, JSON.stringify(out, null, 2)); persist();
  try {
    await withTableLab(async l => {
      writeFileSync(`${dir}/statement.xlsx`, l.bytes[0]); writeFileSync(`${dir}/plan.xlsx`, l.bytes[1]);
      const original = l.tables.tool.bind(l.tables);
      l.tables.tool = async (...args) => { out.operations.push({ name: args[1], args: args[2] }); persist(); return original(...args); };
      const create = () => {
        const runtime = new AssistantsRuntime(l.pool, undefined, undefined, l.tables);
        const originalMeter = runtime.store.meter.bind(runtime.store);
        runtime.store.meter = task => {
          const real = originalMeter(task);
          return { reserve: async quote => {
            if (out.unknown || out.spentMicroUsd + out.heldMicroUsd + quote.reserveMicro > out.capMicroUsd)
              throw Error("TEST_BUDGET_STOP");
            out.heldMicroUsd += quote.reserveMicro; persist();
            const id = await real.reserve(quote); out.rounds.push({ id, held: quote.reserveMicro }); persist(); return id;
          }, settle: async (id, receipt) => {
            await real.settle(id, receipt);
            const record = out.rounds.find((x: any) => x.id === id);
            if (!record || record.settled) return;
            const cost = meteredUsageMicro(receipt?.usage);
            if (cost === null) out.unknown = true;
            else { out.heldMicroUsd -= record.held; out.spentMicroUsd += cost; record.cost = cost; record.usage = receipt?.usage; }
            record.settled = true; persist();
          } };
        };
        return runtime;
      };
      let runtime = create();
      const began = Date.now(), id = await runtime.dispatch(l.user, l.conversation, l.session, randomUUID(), {
        context: () => JSON.stringify([{ role: "user", text: l.command }]),
        thinking: (_id, text) => { out.acceptedBeforeResult = !text.includes("готово."); },
      });
      out.admissionMs = Date.now() - began; persist();
      try {
        for (;;) {
          const task = await runtime.store.get(l.user, l.conversation, id);
          if (task?.state === "waiting_jobs" && !out.restartedWhileWaiting) {
            while ((runtime as any).running.size) await new Promise(r => setTimeout(r, 10));
            runtime = create(); out.restartedWhileWaiting = true; persist();
          }
          if (task && ["ready", "failed", "cancelled", "needs_input"].includes(task.state)) {
            const row = (await l.pool.query("SELECT text FROM chat_messages WHERE id=$1 AND user_id=$2", [id, l.user])).rows[0];
            out.state = task.state; out.helper = task.assistant; out.text = row.text;
            const json = row.text.split("Источники и строки: ")[1]?.split("\n")[0];
            if (json) out.codeResult = JSON.parse(json);
            const first = await runtime.store.delivery(l.user, l.conversation, l.session);
            const second = await runtime.store.delivery(l.user, l.conversation, randomUUID());
            out.deliveryOnce = first?.task.id === id && !second;
            const jobs = (await l.pool.query("SELECT id,status,kind FROM user_workbook_jobs WHERE user_id=$1", [l.user])).rows;
            const exported = jobs.find((j: any) => j.kind === "export" && j.status === "complete");
            if (exported) {
              const download = await l.tables.download(l.user, exported.id);
              writeFileSync(`${dir}/export.xlsx`, download.bytes); out.xlsxDownload = download.bytes.subarray(0, 2).toString() === "PK";
            }
            out.backgroundMs = Date.now() - began;
            out.noForbiddenSQL = !l.sql.some(s => /^\s*(ALTER|DROP|DELETE|CREATE)\b/i.test(s));
            out.pass = task.state === "ready" && task.assistant === "tables" &&
              out.codeResult?.totalDelta === "10.15" && out.codeResult?.different === 2 &&
              out.codeResult?.unknown === 0 && out.restartedWhileWaiting && out.xlsxDownload &&
              out.deliveryOnce && out.noForbiddenSQL && !out.unknown;
            persist(); break;
          }
          if (Date.now() - began > 240000) throw Error("SMOKE_TIMEOUT_NO_RETRY");
          await runtime.poll(); await new Promise(r => setTimeout(r, 100));
        }
      } finally {
        for (const abort of Array.from((runtime as any).running.values()) as AbortController[]) abort.abort();
        while ((runtime as any).running.size) await new Promise(r => setTimeout(r, 25));
      }
    });
  } catch (e) { out.failure = e instanceof Error ? e.message : "SMOKE_FAILED"; }
  finally { out.rolledBack = true; persist(); }
  console.log(JSON.stringify(out, null, 2));
  if (!out.pass || out.unknown || out.failure) process.exitCode = 1;
}
main().catch(e => { console.error(e instanceof Error ? e.message : "SMOKE_FAILED"); process.exitCode = 1; });
