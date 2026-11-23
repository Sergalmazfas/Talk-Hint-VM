import { mkdir, readFile, writeFile } from "node:fs/promises";
import { ResponsesChatProvider, CHAT_INSTRUCTIONS, LEGACY_CHAT_INSTRUCTIONS } from "../server/chat/provider";
import { chatIntakeInstructions, legacyChatIntakeInstructions } from "../server/chat/intake";
import { shortTaskCases } from "../server/chat/taskIntake.fixtures";
import { proposedPlan } from "../server/chat/plans";
import { taskGap } from "../server/chat/taskIntake";
import { mapsHoursConflict } from "../server/chat/placeHours";
import { validRoundQuote, meteredUsageMicro, type ChatRoundMeter } from "../server/chat/roundMeter";
import { secretaryInstruction } from "../shared/callPlan";
import { SecretaryConversationEngine } from "../server/secretary/conversationEngine";
import { secretarySpeechWords } from "../shared/secretarySpeech";
import { bundledTaskQuestion, overlongTaskAnswer } from "../server/chat/taskIntake";

if (process.env.NODE_ENV !== "development" || process.env.REPLIT_DEPLOYMENT === "1")
  throw Error("DEV_ONLY");
const paid = process.argv.includes("--paid");
const folder = "generated-artifacts/katya-task-intake";
await mkdir(folder, { recursive: true });
const file = `${folder}/${paid ? "paid-model" : "free-fixtures"}.json`;
let result: any = { scope: paid ? "real_chat_model_text_only" : "free_scripted_fixtures_not_model_outputs",
  startedAt: new Date().toISOString(), model: "gpt-6-sol",
  promptChars: { before: LEGACY_CHAT_INSTRUCTIONS.length + legacyChatIntakeInstructions().length,
    after: CHAT_INSTRUCTIONS.length + chatIntakeInstructions().length,
    afterVoice: CHAT_INSTRUCTIONS.length + chatIntakeInstructions(true).length },
  budget: { limitMicroUsd: 1_000_000, heldMicroUsd: 0, knownMicroUsd: 0, unknown: false,
    pricing: "Existing frozen roundMeter conservative Standard rates: $2.50/M input, $10/M output; not an invoice",
    retellCalls: 0, mapsPaidCalls: 0, telephoneCalls: 0 }, requests: [], cases: [] };
// Persist BEFORE admission; an existing or unknown run is never automatically retried.
if (process.argv.includes("--continue-known") && paid) {
  const previous = JSON.parse(await readFile(file, "utf8"));
  if (previous.budget?.unknown !== false || previous.budget.heldMicroUsd !== 0 ||
    !["passed", "needs_review"].includes(previous.status)) throw Error("NO_RESUME_UNKNOWN_SPEND");
  previous.priorCases ??= [];
  previous.priorCases.push({ cases: previous.cases, note: "Prior known-usage authoring pass; retained, not overwritten." });
  previous.cases = []; previous.status = "continued_known_usage_same_cap";
  previous.promptChars = result.promptChars; result = previous;
  await writeFile(file, JSON.stringify(result, null, 2));
} else await writeFile(file, JSON.stringify(result, null, 2),
  { flag: !paid && process.argv.includes("--refresh-free") ? "w" : "wx" });
const save = () => writeFile(file, JSON.stringify(result, null, 2));
const meter: ChatRoundMeter = {
  async reserve(q) {
    if (!validRoundQuote(q) || result.budget.unknown ||
      result.budget.knownMicroUsd + result.budget.heldMicroUsd + q.reserveMicro > 1_000_000)
      throw Error("SERIES_BUDGET_STOP");
    const id = `request-${result.requests.length + 1}`;
    result.requests.push({ id, quote: q, status: "admitted" });
    result.budget.heldMicroUsd += q.reserveMicro; await save(); return id;
  },
  async settle(id, receipt) {
    const row = result.requests.find((r: any) => r.id === id);
    const cost = meteredUsageMicro(receipt?.usage);
    row.receipt = receipt;
    if (!row || row.status !== "admitted" || receipt?.responseState !== "response.completed" ||
      cost === null || cost > row.quote.reserveMicro) {
      result.budget.unknown = true; if (row) row.status = "unknown";
      await save(); throw Error("UNKNOWN_SPEND_STOP_NO_RETRY");
    }
    row.status = "settled"; row.costMicroUsd = cost;
    result.budget.heldMicroUsd -= row.quote.reserveMicro;
    result.budget.knownMicroUsd += cost; await save();
  },
};
try {
  process.env.CHAT_CONCISE_TASK_INTAKE_ENABLED = "true";
  const shortOwner = process.argv.includes("--short-owner");
  for (const c of shortOwner ? [shortTaskCases[0]] : shortTaskCases) {
    if (result.budget.unknown) break;
    const before = structuredClone(c.plan); delete before.taskFrame;
    const row: any = { id: c.id, input: c.user, before: { source: "legacy_contract_fixture_not_model_output", plan: before },
      after: null, transcript: [], note: "Synthetic fixture; never a real dialled call." };
    result.cases.push(row); await save();
    if (paid) {
      const p = new ResponsesChatProvider({ available: () => false, search: async () => { throw Error("SEARCH_DISABLED"); } });
      const turn = (role: string, text: string, sequence: number) => ({ id: `fixture-${sequence}`, userId: "synthetic",
        conversationId: c.id, sequence, role, text, status: "complete", attachmentIds: [], createdAt: new Date().toISOString() });
      const h: any = shortOwner ? [
        turn("user", "Для теста: меня зовут Sergey. Я потерял кейс AirPods. Номер магазина уже известен: +19185550123 (вымышленный). Звонить по-английски. Автоответчик пропустить. Текущая дата 2026-11-22, воскресенье, Vinita America/Chicago. Проверки Maps в этом тесте нет.", 1),
        turn("assistant", "Поняла.", 2),
        turn("user", "Позвони в McDonald's в Vinita, узнай про мой кейс AirPods, буду примерно в 4 утра", 3),
      ] : [turn("user", c.user, 1)];
      row.events = [];
      const ownerReplies = [
        "В понедельник 23 ноября 2026, местное время Vinita. Могу подождать открытия до 8 утра, без оплаты. В отчёт: нашёлся ли кейс, когда забрать и кого спросить. Начни дословно: Hi, is the AirPods case for Sergey there?",
        "Да, первая фраза согласована. Приеду примерно в 4 утра; могу ждать открытия до 8 утра 23 ноября, без оплаты. За этим пределом только узнать и доложить; новые варианты не предлагай. Остальные подробности неизвестны.",
      ];
      const maxTurns = shortOwner ? 3 : 1;
      row.dialogue = h.map((x: any) => ({ role: x.role, text: x.text }));
      for (let attempt = 0; attempt < maxTurns && !row.after; attempt++) {
        let text = "";
        for await (const e of p.generate(h, [], AbortSignal.timeout(85_000), undefined, undefined, false,
          { language: shortOwner ? "ru" : "en" }, meter)) {
          row.events.push(e);
          if (e.text) text += e.text;
          if (e.action) row.after = e.action;
        }
        row.dialogue.push({ role: "assistant", text, ...(row.after ? { card: row.after } : {}) });
        if (!row.after && ownerReplies[attempt]) {
          h.push(turn("assistant", text, h.length + 1), turn("user", ownerReplies[attempt], h.length + 2));
          row.dialogue.push({ role: "user", text: ownerReplies[attempt] });
        }
      }
      row.ownerTurns = h.filter((x: any) => x.role === "user").map((x: any) => ({ role: x.role, text: x.text }));
    } else row.after = proposedPlan(c.plan);
    if (!row.after) { row.status = "asked_clarification_no_card"; await save(); continue; }
    row.gap = taskGap(row.after.plan, row.ownerTurns ?? [{ role: "user", text: c.user }]) ?? null;
    const speechContext = [row.after.plan.secretaryOpening?.firstPhrase, ...row.after.plan.ownerFacts].join(" ");
    row.sayAskWords = row.after.plan.sayAsk.map((text: string) => ({ text, words: secretarySpeechWords(text, speechContext) }));
    row.bundledIndex = bundledTaskQuestion(row.after.plan);
    row.answerWords = row.after.plan.expectedQuestions.map((q: any) => ({ ...q,
      words: q.answer === null ? null : secretarySpeechWords(q.answer, speechContext) }));
    row.status = row.gap || row.bundledIndex >= 0 || overlongTaskAnswer(row.after.plan) >= 0 ? "blocked" : "proposed_not_executed";
    row.openingWords = row.after.plan.secretaryOpening.firstPhrase.trim().split(/\s+/).length;
    if (c.id === "airpods") row.mapsConflict = mapsHoursConflict(row.after.plan, {
      source: "Google Maps", fetchedAt: new Date().toISOString(), places: [{ phone: c.plan.targetPhone,
        hours: ["Monday: 6 AM – 10 PM"], periods: [{ open: { day: 1, hour: 6 }, close: { day: 1, hour: 22 } }] }] });
    // Actual engine, synthetic transport: no Retell, dialling, owner or database.
    const stream = async function* (request: any) {
      row.engineInput = request;
      yield { type: "text" as const, text: "What time do you open?" };
      yield { type: "complete" as const, output: [], tools: [] };
    };
    const engine = new SecretaryConversationEngine("synthetic", secretaryInstruction(row.after.plan), stream, true,
      undefined, [], undefined, undefined, "C", true, true);
    await engine.respond([{ role: "user", content: c.id === "no-answer" ? c.replies[0] : "How can I help you?" }],
      AbortSignal.timeout(3000), s => row.transcript.push({ role: "agent", text: s }), false, c.id === "no-answer");
    row.engineEvents = engine.report.events;
    await save();
  }
  result.status = result.cases.every((c: any) => c.status === "proposed_not_executed") ? "passed" : "needs_review";
} catch (e) {
  result.status = "stopped_no_retry"; result.error = e instanceof Error ? e.message : "unknown";
  process.exitCode = 1;
}
result.endedAt = new Date().toISOString(); await save();
console.log(JSON.stringify({ file, status: result.status, promptChars: result.promptChars, budget: result.budget,
  cases: result.cases.map((c: any) => ({ id: c.id, status: c.status, openingWords: c.openingWords })) }, null, 2));
