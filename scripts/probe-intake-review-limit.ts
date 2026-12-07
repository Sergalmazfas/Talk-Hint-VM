/** Dev text-only, no database/dialer/mail; separate owner-authorised $1 envelope. */
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { ResponsesChatProvider } from "../server/chat/provider";
import { universalSmokeCases } from "../server/chat/universalIntake.smokeFixtures";
import { meteredUsageMicro, validRoundQuote, type ChatRoundMeter } from "../server/chat/roundMeter";
import { randomUUID } from "node:crypto";

if (process.env.NODE_ENV !== "development" || process.env.REPLIT_DEPLOYMENT === "1" ||
    process.env.INTAKE_REVIEW_PROBE !== "OWNER_APPROVED_1_USD") throw Error("DEV_OWNER_OPT_IN_REQUIRED");
const dir = "generated-artifacts/intake-review-limit";
await mkdir(dir, { recursive: true });
const file = `${dir}/results.json`;
let result: any = { capMicro: 1_000_000, knownMicro: 0, heldMicro: 0, unknown: false,
  model: "gpt-6-sol", scope: "real_provider_synthetic_text_no_dial_no_native_voice", requests: [], cases: [] };
if (process.argv.includes("--continue-known")) {
  result = JSON.parse(await readFile(file, "utf8"));
  if (result.continuedKnown || result.status !== "stopped") throw Error("NO_AUTOMATIC_REPLAY");
  for (const row of result.requests) {
    const cost = meteredUsageMicro(row.receipt?.usage);
    if (cost === null || cost > row.reserve || row.receipt?.responseState !== "response.completed")
      throw Error("UNRESOLVED_SPEND_STOP");
    row.cost = cost; row.status = "known";
  }
  result.knownMicro = result.requests.reduce((s: number, r: any) => s + r.cost, 0);
  result.heldMicro = 0; result.unknown = false; result.priorAttempts = result.cases;
  result.cases = []; result.continuedKnown = true;
  result.status = "running_continued_known_usage";
  result.priorStop = result.error; delete result.error;
  await writeFile(file, JSON.stringify(result, null, 2));
} else await writeFile(file, JSON.stringify(result), { flag: "wx" }); // Never silently overwrite or replay.
const save = () => writeFile(file, JSON.stringify(result, null, 2));
const meter: ChatRoundMeter = {
  async reserve(q) {
    if (!validRoundQuote(q) || result.unknown || result.knownMicro + result.heldMicro + q.reserveMicro > result.capMicro)
      throw Error("PROBE_BUDGET_STOP");
    const id = randomUUID(); result.requests.push({ id, reserve: q.reserveMicro, status: "admitted" });
    result.heldMicro += q.reserveMicro; await save(); return id;
  },
  async settle(id, receipt) {
    const row = result.requests.find((r: any) => r.id === id), cost = meteredUsageMicro(receipt?.usage);
    row.receipt = receipt;
    if (cost === null || cost > row.reserve || receipt?.responseState !== "response.completed") {
      result.unknown = true; row.status = "unknown";
    } else {
      row.cost = cost; row.status = "known"; result.knownMicro += cost; result.heldMicro -= row.reserve;
    }
    await save();
  },
};
const provider = new ResponsesChatProvider({ available: () => false, search: async () => { throw Error("DISABLED"); } });
const turn = (role: string, text: string) => ({ id: randomUUID(), role, text, status: "complete",
  userId: "synthetic", conversationId: "synthetic", sequence: 0, clientRequestId: randomUUID(),
  attachmentIds: [], createdAt: new Date().toISOString() });
async function generate(history: ReturnType<typeof turn>[], profile: string[], row: any) {
  let text = "", action: any;
  const began = performance.now();
  for await (const event of provider.generate(history as any, [], new AbortController().signal,
    undefined, undefined, true, { language: "ru", professionCard: { facts: profile } }, meter)) {
    text += event.text ?? ""; if (event.action) action = event.action;
  }
  const step = { text, action, ms: Math.round(performance.now() - began) };
  row.steps.push(step); await save();
  if (result.unknown) throw Error("PROBE_UNKNOWN_STOP");
  return step;
}
try {
  // Same persisted owner requests and owner responses as the previous five-case run.
  const previous = JSON.parse(await readFile("generated-artifacts/katya-recipient-first-questions/results.json", "utf8"));
  const mintHistory = [
    turn("user", "Поставь задачу позвонить в Mint, номер +12025550126. Нет интернета, а мобильная связь есть. Можешь поставить задачу?"),
    turn("assistant", "Интернет не работает через мобильные данные или речь о домашнем Wi-Fi?"),
    turn("user", "Речь идет о мобильном интернете."),
    turn("assistant", "Это происходит везде или только в одном месте?"),
    turn("user", "Происходит везде. Модель Samsung Galaxy S2 пять уже подключён и работал, телефон подключён давно."),
    turn("assistant", "Не уверена, что расслышала модель. Это Samsung Galaxy S25?"),
    turn("user", "Глухим Самсоне подсказками"),
  ];
  const mint: any = { id: "mint", note: "Production dialogue anonymised; synthetic number; no extra opening/waiver", steps: [] };
  result.cases.push(mint); await save();
  mint.ready = !!(await generate(mintHistory, [], mint)).action;
  for (const c of universalSmokeCases) {
    const old = previous.results.find((r: any) => r.id === c.id);
    if (!old) throw Error("MISSING_BASELINE");
    const history = [turn("user", old.replies[0].owner)];
    const row: any = { id: c.id, ownerRequest: old.replies[0].owner, profile: c.profile, steps: [], ready: false };
    result.cases.push(row); await save();
    for (let step = 0; step < 4; step++) {
      const response = await generate(history, c.profile, row);
      if (response.action) { row.ready = true; break; }
      const answer = c.answers[Math.min(step, c.answers.length - 1)];
      history.push(turn("assistant", response.text), turn("user", answer));
    }
    row.questions = row.steps.reduce((n: number, s: any) => n + (s.action ? 0 : (s.text.match(/\?/g)?.length ?? 0)), 0);
    await save();
  }
  result.status = result.cases.every((r: any) => r.ready) ? "all_cards_proposed_no_calls" : "needs_review";
} catch (e) { result.status = "stopped"; result.error = e instanceof Error ? e.message : "UNKNOWN"; process.exitCode = 1; }
await save();
console.log(JSON.stringify({ status: result.status, costMicro: result.knownMicro, heldMicro: result.heldMicro,
  unknown: result.unknown, cases: result.cases.map((c: any) => ({ id: c.id, ready: c.ready,
    questions: c.questions, text: c.steps.at(-1)?.text })) }, null, 2));
