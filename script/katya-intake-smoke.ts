/**
 * Explicit owner-authorized Dev-only synthetic model evaluation, never a phone call.
 * Run: NODE_ENV=development npx tsx script/katya-intake-smoke.ts --paid
 * Ledger survives retries; total conservative exposure <= $5, including unknown receipts.
 */
import { promises as fs } from "node:fs";
import { randomUUID } from "node:crypto";
import { ResponsesChatProvider } from "../server/chat/provider";
import { meteredUsageMicro, type ChatRoundMeter } from "../server/chat/roundMeter";
import { universalSmokeCases } from "../server/chat/universalIntake.smokeFixtures";

const dir = "generated-artifacts/katya-intake-smoke";
type Row = { id: string; reserve: number; cost: number; status: "held" | "known" | "unknown"; requestId?: string };
type Ledger = { limitMicro: number; rows: Row[] };
async function main() {
  if (!process.argv.includes("--paid") || process.env.NODE_ENV !== "development" || process.env.REPLIT_DEPLOYMENT === "1")
    throw Error("EXPLICIT_DEV_PAID_FLAG_REQUIRED");
  await fs.mkdir(dir, { recursive: true });
  let ledger: Ledger;
  try { ledger = JSON.parse(await fs.readFile(`${dir}/usage.json`, "utf8")); }
  catch (e: any) { if (e.code !== "ENOENT") throw e; ledger = { limitMicro: 5_000_000, rows: [] }; }
  if (ledger.limitMicro !== 5_000_000 || !Array.isArray(ledger.rows)) throw Error("BAD_SMOKE_LEDGER");
  const save = async () => {
    await fs.writeFile(`${dir}/usage.tmp`, JSON.stringify(ledger, null, 2));
    await fs.rename(`${dir}/usage.tmp`, `${dir}/usage.json`);
  };
  const exposure = () => ledger.rows.reduce((sum, r) => sum + (r.status === "known" ? r.cost : r.reserve), 0);
  const meter: ChatRoundMeter = {
    reserve: async q => {
      if (exposure() + q.reserveMicro > ledger.limitMicro || ledger.rows.length >= 40) throw Error("SMOKE_BUDGET_EXHAUSTED");
      const id = randomUUID(); ledger.rows.push({ id, reserve: q.reserveMicro, cost: 0, status: "held" });
      await save(); return id;
    },
    settle: async (id, receipt) => {
      const row = ledger.rows.find(r => r.id === id); if (!row) throw Error("MISSING_SMOKE_RESERVATION");
      const cost = meteredUsageMicro(receipt?.usage);
      row.cost = cost ?? row.reserve; row.status = cost === null ? "unknown" : "known"; row.requestId = receipt?.requestId;
      await save();
    },
  };
  const results: any[] = [];
  const selected = process.argv.find(a => a.startsWith("--case="))?.slice(7);
  for (const c of universalSmokeCases.filter(c => !selected || c.id === selected)) {
    const provider = new ResponsesChatProvider({ available: () => false, search: async () => { throw Error("MAPS_DISABLED"); } });
    const history: any[] = [];
    const replies: any[] = [];
    let ready = false, questions = 0, errorCode: string | null = null;
    const startExposure = exposure();
    for (let turn = 0; turn < 4; turn++) {
      const text = turn === 0 ? `${c.request} Это синтетическая проверка, не звони.
Получатель — Fictional Shop, номер +12025550100, язык звонка английский, автоответчик пропустить.
Первую фразу даю я: «${c.opening}». Известные факты есть в профиле.`
        : c.answers[Math.min(turn - 1, c.answers.length - 1)];
      history.push({ id: randomUUID(), userId: "synthetic-owner", conversationId: c.id,
        role: "user", text, status: "complete", sequence: history.length + 1,
        clientRequestId: randomUUID(), attachmentIds: [], createdAt: new Date().toISOString() });
      let answer = "", action: any;
      const started = Date.now();
      try {
        for await (const e of provider.generate(history, [], new AbortController().signal, undefined, undefined, true,
          { language: "ru", professionCard: { synthetic: true, confirmedFacts: c.profile } }, meter)) {
          if (e.text) answer += e.text;
          if (e.action) action = e.action;
        }
      } catch (e: any) { errorCode = typeof e?.code === "string" ? e.code : (e?.message === "SMOKE_BUDGET_EXHAUSTED" ? e.message : "MODEL_OR_PROTOCOL_ERROR"); }
      const count = (answer.match(/\?/g) ?? []).length; questions += count;
      replies.push({ owner: text, assistant: answer, questions: count, durationMs: Date.now() - started,
        knownFactReasked: c.knownQuestionPattern.test(answer), action: action ?? null, errorCode });
      history.push({ id: randomUUID(), userId: "synthetic-owner", conversationId: c.id,
        role: "assistant", text: answer, status: "complete", sequence: history.length + 1,
        clientRequestId: randomUUID(), attachmentIds: [], action, createdAt: new Date().toISOString() });
      ready = !!action;
      if (ready || errorCode || questions > 3) break;
    }
    results.push({ id: c.id, title: c.title, ready, questions, errorCode, replies,
      noKnownFactReasks: replies.every(r => !r.knownFactReasked),
      withinQuestionLimit: questions <= 3, costMicro: exposure() - startExposure });
    await fs.writeFile(`${dir}/results.json`, JSON.stringify({ synthetic: true, results, ledger }, null, 2));
    console.log(JSON.stringify({ case: c.id, ready, questions, errorCode, exposureMicro: exposure() }));
    if (exposure() >= ledger.limitMicro || errorCode) break;
  }
  console.log(JSON.stringify({ completed: results.length, limitMicro: ledger.limitMicro,
    usageCostMicro: ledger.rows.filter(r => r.status === "known").reduce((s, r) => s + r.cost, 0),
    unknownHeldMicro: ledger.rows.filter(r => r.status !== "known").reduce((s, r) => s + r.reserve, 0),
    exposureMicro: exposure() }));
}
main().catch(e => { console.error(JSON.stringify({ error: e?.message === "EXPLICIT_DEV_PAID_FLAG_REQUIRED"
  ? e.message : "SMOKE_ABORTED" })); process.exitCode = 1; });
