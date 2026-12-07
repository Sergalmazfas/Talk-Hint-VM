/** Dev-only text replay of the captured Mint STT. No Twilio, audio, DB, mail
 * or GitHub APIs. Private inputs/results stay in ignored generated-artifacts.
 * The historical profile was not captured: owner-reaffirmed phone/device form
 * an EXPLICIT fixture, never claimed as a production profile snapshot. */
import { readFile, writeFile, mkdir } from "node:fs/promises";
import { randomUUID } from "node:crypto";
import { SharedHintSession } from "../server/hintEager/controller";
import { EagerTestBudget } from "../server/hintEager/budget";
import { EAGER_HOLD } from "../server/hintEager/policy";
import { eagerPrompt } from "../server/hintEager/policy";
import { brainFor } from "../server/hintEager/brains";
import type { Brain } from "../server/hintEager/brains";
import { parseHintCard } from "../server/liveHint/policy";
import { prepareOpeningPhrase, getPrepareHistory, clearPrepareState, PREPARE_MODEL } from "../server/prepare";
import { questionnairePlan } from "../server/callPlans/questionnaire";
import { callPlanContext, callPlanSchema, type CallPlan } from "../shared/callPlan";
import { confirmedHintOwnerFacts } from "../shared/hintOwnerFacts";

const step3 = process.argv.includes("--step3");
const step2 = process.argv.includes("--step2") || step3;
const root = step3 ? "generated-artifacts/mint-step3" : step2 ? "generated-artifacts/mint-step2" : "generated-artifacts/mint-step1";
const budget = new EagerTestBudget(`${root}/budget.json`, 3_000_000);
const runId = new Date().toISOString().replace(/[:.]/g, "-") + "-" + randomUUID().slice(0, 6);
const safe = (s: string) => s.replace(/\d(?:[\s()+.-]*\d){7,}/g, "[PHONE]")
  .replace(/\b(ZIP code)\s+(?:\d{5}|(?:zero|one|two|three|four|five|six|seven|eight|nine)(?:\s+(?:zero|one|two|three|four|five|six|seven|eight|nine)){4})\b/gi, "$1 [ZIP]")
  .replace(/\b(?:zero|one|two|three|four|five|six|seven|eight|nine|oh)(?:[,\s.-]+(?:zero|one|two|three|four|five|six|seven|eight|nine|oh)){6,}\b/gi, "[PHONE spoken]")
  .replaceAll("|", "\\|").replaceAll("\n", " ");

async function main() {
  const renderInput = process.argv.find(a => a.startsWith("--render="));
  if (renderInput) {
    const result = JSON.parse(await readFile(renderInput.slice(9), "utf8"));
    await writeFile(`${root}/replay-${result.runId}-redacted.md`, renderReport(result, await budget.read()));
    return;
  }
  if (process.env.NODE_ENV !== "development" || process.env.REPLIT_DEPLOYMENT === "1" ||
    !process.argv.includes("--paid")) throw Error("DEV_PAID_ONLY");
  process.umask(0o077);
  const input = JSON.parse(await readFile(`${root}/input.json`, "utf8"));
  if (input.calls.length !== 2 || !input.knownBeforeReplay.phone) throw Error("INPUT_EVIDENCE_MISSING");
  if (process.argv.includes("--probe-phone")) {
    const original = JSON.parse(await readFile(process.argv.find(a => a.startsWith("--from="))!.slice(7), "utf8"));
    const conversation: { speaker: string; text: string }[] = [];
    let guest = "";
    for (const line of input.calls[0].transcript.split("\n")) {
      const m = /^(Guest|Owner):\s*(.+)$/.exec(line);
      if (!m) continue;
      conversation.push({ speaker: m[1], text: m[2] });
      if (m[1] === "Guest" && conversation.filter(t => t.speaker === "Guest").length === 3) { guest = m[2]; break; }
    }
    const context = JSON.stringify({ goal: "",
      ownerContext: `Owner-confirmed phone: ${input.knownBeforeReplay.phone}. Phone model: ${input.knownBeforeReplay.device}.`,
      plan: "", conversation });
    const unanswered = original.rows.slice(0, 2).map((r: any) => r.after.en.toLowerCase().replace(/[^a-z0-9]+/g, " ").trim());
    const id = "phone-probe-" + runId, brain = brainFor("liveHint");
    await budget.reserve(id, "RealHint-phone-raw-capture", EAGER_HOLD);
    try {
      const r = await brain({ system: eagerPrompt(context, unanswered, false, guest), text: guest,
        signal: AbortSignal.timeout(15_000), delta: () => {} });
      await budget.settle(id, r.charge);
      let parsed: unknown, reason: unknown;
      try { parsed = parseHintCard(r.raw); } catch (e: any) { reason = e.message; }
      await writeFile(`${root}/probe-${runId}.json`, JSON.stringify({ ...r, parsed, reason }, null, 2));
      console.log(JSON.stringify({ probe: true, completed: r.completed, raw: safe(r.raw), reason,
        budgetUsd: (await budget.read()).occupied / 1e6 }));
    } finally { brain.close?.(); }
    return;
  }
  const baseline = await readFile("team/review/2026-12-07-mint-calls.md", "utf8");
  const oldRows = baseline.split("\n").filter(s => /^\|\d+\|/.test(s)).slice(0, 44);
  if (oldRows.length !== 44) throw Error("BASELINE_INCOMPLETE");
  const result: any = { runId, basis: "captured_STT_text_replay_NOT_audio_screen_or_production",
    profileFixture: input.knownBeforeReplay.source, rows: [], preparation: {} };
  await mkdir(root, { recursive: true });
  const checkpoint = async () => writeFile(`${root}/run-${runId}.json`,
    JSON.stringify({ ...result, budget: await budget.read() }, null, 2));
  const preparedFrom = process.argv.find(a => a.startsWith("--prepared-from="));
  let plan: CallPlan | undefined, boundPlans: CallPlan[] | undefined;
  if (step2) {
    const proof = JSON.parse(await readFile(`${root}/bound-plans.json`, "utf8"));
    if (proof.rolledBack !== true || proof.remainingFixtureCalls !== 0 || proof.plans?.length !== 2)
      throw Error("DEV_BIND_PROOF_REQUIRED");
    boundPlans = proof.plans.map((p: any) => {
      const value = callPlanSchema.parse(p.plan);
      if (!p.boundAndReadBack || value.targetPhone !== input.calls[1].plan.targetPhone ||
        value.goal !== p.goalText || p.hash !== p.transmitted.HintPlanHash ||
        p.id !== p.transmitted.HintPlanId) throw Error("DEV_BIND_PROOF_MISMATCH");
      return value;
    });
    plan = boundPlans![1];
    result.preparation = { plan, boundPlans, reusedFrom: "real_Dev_store_save_GET_wire_bind_metadata_ROLLBACK" };
    await checkpoint();
  } else if (preparedFrom) {
    const previous = JSON.parse(await readFile(preparedFrom.slice(16), "utf8"));
    plan = callPlanSchema.parse(previous.preparation.plan);
    const verified = confirmedHintOwnerFacts(plan.ownerAnswerFacts, [input.calls[1].plan.ownerFacts.join(" ")]);
    if (JSON.stringify(verified) !== JSON.stringify(plan.ownerAnswerFacts) ||
      plan.goal !== input.calls[1].plan.goal || plan.targetPhone !== input.calls[1].plan.targetPhone)
      throw Error("CACHED_PREPARATION_EVIDENCE_MISMATCH");
    result.preparation = { plan, reusedFrom: previous.runId, additionalCost: 0 };
    await checkpoint();
  } else {
  // Actual existing Sol opening request + fact extraction. No additional
  // extractor/model request. Its tariff isn't configured in the Hint ledger:
  // retain the ENTIRE $0.30 test envelope; never label unpriced usage $0.
  const prepareId = "prepare-" + runId;
  await budget.reserve(prepareId, PREPARE_MODEL + "-opening-and-facts", EAGER_HOLD);
  const user = "mint-private-replay-" + runId;
  getPrepareHistory(user).push({ role: "user",
    content: input.calls[1].plan.ownerFacts.join(" ") });
  let prepareUsage: unknown;
  const originalFetch = globalThis.fetch;
  globalThis.fetch = async (...args) => {
    const response = await originalFetch(...args);
    if (String(args[0]).startsWith("https://api.openai.com/v1/responses")) {
      const body = await response.clone().json();
      prepareUsage = body.usage; result.preparation.raw = body.output;
    }
    return response;
  };
  try {
    await prepareOpeningPhrase(user, input.calls[1].plan.goal, undefined, "hint", undefined, async p => {
      plan = questionnairePlan(p, input.calls[1].plan.targetPhone);
      return { id: "replay-plan", planHash: "not-a-production-plan" };
    });
  } finally {
    globalThis.fetch = originalFetch; clearPrepareState(user);
    await budget.settle(prepareId, { microUsd: EAGER_HOLD, model: PREPARE_MODEL,
      cancelled: false, estimated: true, usage: prepareUsage, basis: "unpriced_usage_test_envelope_not_invoice" });
    result.preparation.plan = plan; await checkpoint();
  }
  }
  if (!plan?.ownerAnswerFacts?.some(f => f.kind === "phone" &&
    f.value.replace(/\D/g, "") === input.knownBeforeReplay.phone)) throw Error("PREPARATION_OWNER_PHONE_MISSING");
  let baselineIndex = 0;
  for (const [callIndex, call] of input.calls.entries()) {
    const conversation: { speaker: string; text: string }[] = [];
    const cards: any[] = [];
    const rawRequests: any[] = [], base = brainFor(call.provider);
    const brain: Brain = Object.assign(async (r: Parameters<Brain>[0]) => {
      const response = await base(r);
      rawRequests.push({ system: r.system, guest: r.text, ...response });
      return response;
    }, { prepare: () => base.prepare?.(), close: () => base.close?.() });
    const session = new SharedHintSession("CA" + String(callIndex).padStart(32, "0"), call.provider, {
      brain,
      context: () => JSON.stringify({
        goal: boundPlans ? boundPlans[callIndex].goal : callIndex === 1 ? plan!.goal : "",
        ownerContext: `Owner-confirmed phone: ${input.knownBeforeReplay.phone}. Phone model: ${input.knownBeforeReplay.device}.`,
        plan: boundPlans ? callPlanContext(boundPlans[callIndex]) : callIndex === 1 ? callPlanContext(plan!) : "",
        conversation: conversation.slice(-24),
      }),
      emit: e => { if (e.type === "suggestion") cards.push(e); },
      reserve: id => budget.reserve(id, `call${callIndex + 1}:${call.provider}`, EAGER_HOLD),
      settle: (id, charge) => budget.settle(id, charge),
    });
    let turn = 0;
    try {
      for (const line of call.transcript.split("\n")) {
        const match = /^(Guest|Owner):\s*(.+)$/.exec(line);
        if (!match) continue;
        const [, speaker, text] = match;
        conversation.push({ speaker, text });
        if (speaker === "Owner") { session.ownerText(text); continue; }
        const start = cards.length, eventStart = session.events.length, rawStart = rawRequests.length;
        session.flux("StartOfTurn", "", turn);
        session.flux("EndOfTurn", text, turn++);
        await session.drain();
        const frames = cards.slice(start), events = session.events.slice(eventStart);
        result.rows.push({ call: callIndex + 1, g: turn, provider: call.provider,
          text, before: oldRows[baselineIndex++].split("|")[3].trim(),
          after: frames.at(-1), frames, events, rawRequests: rawRequests.slice(rawStart) });
        await checkpoint();
        console.log(JSON.stringify({ call: callIndex + 1, g: turn,
          final: frames.at(-1)?.hintPhase === "final",
          requestCostEnvelopeUsd: (await budget.read()).occupied / 1e6 }));
      }
    } finally { session.stop(); await session.drain(); }
  }
  if (result.rows.length !== 44) throw Error("REPLAY_INCOMPLETE");
  result.phoneAnswers = result.rows.filter((r: any) =>
    r.call === 1 && r.g === 3 || r.call === 2 && r.g === 3).map((r: any) => ({
      call: r.call, g: r.g, correct: r.after?.en?.replace(/\D/g, "") === input.knownBeforeReplay.phone,
    }));
  await checkpoint();
  const state = await budget.read();
  await writeFile(`${root}/replay-${runId}-redacted.md`, renderReport(result, state));
  console.log(JSON.stringify({ runId, rows: result.rows.length, phoneAnswers: result.phoneAnswers,
    budgetUsd: state.occupied / 1e6, report: `${root}/replay-${runId}-redacted.md` }));
  if (result.phoneAnswers.some((r: any) => !r.correct)) throw Error("PHONE_ANSWER_ACCEPTANCE_FAILED");
}
function renderReport(result: any, state: Awaited<ReturnType<EagerTestBudget["read"]>>) {
  const runId = result.runId;
  const charges = Object.values(state.attempts);
  return [
    `Прочитал перед работой: паспорт v${step2 ? 33 : 32}, последние записи журнала решений 07.12.2026, hint-experiments.`,
    "", `# Шаг${step3 ? 3 : step2 ? 2 : 1}: Mint, по каждой реплике было → стало`, "",
    "**Текстовый Dev-replay**, не аудиоперепроверка/STT/экран iPhone и не новый звонок.",
    "Было — сохранённый production-результат из c1a0e2a5, не повторный запуск старого кода.",
    "Стало — текущий SharedHintSession и реальные API неизменённых моделей.",
    "Call1: RealHint; call2: DeepHint без принудительного воспроизведения старого schema fallback.",
    "Профиль для replay — явно заданные владельцем номер/модель телефона,",
    "**не** восстановленный historical ownerContext.",
    step2 ? "Оба плана реально прошли новое сохранение/GET/параметры/bind/metadata в Dev с итоговым ROLLBACK. Старый production-план не изменялся."
      : "Шаг2/bind не исправлялся: первый звонок по-прежнему без плана; профиль не заменяет его цель.",
    "Исторические ответы владельца подаются только после соответствующей реплики:",
    "не симулируем, будто он произнёс новые карточки, и не подглядываем в будущие ответы.",
    result.preparation.reusedFrom
      ? `План повторно использован из ${result.preparation.reusedFrom}; дополнительного запроса подготовки для replay нет.`
      : "Первая фраза/факты получены одним прежним Sol-запросом, sourceQuote сверены.",
    "Личные номера в этом документе маскированы.", "",
    `Run: \`${runId}\`. Реплик ${result.rows.length}; ответы со своим номером: ${result.phoneAnswers.filter((r: any) => r.correct).length}/2.`,
    `Финальных новых карточек: ${result.rows.filter((r: any) => r.after?.hintPhase === "final").length}/44; отсутствие новой карточки и причины показаны отдельно, не выданы за успех.`,
    `Бюджет всей серии: $${(state.occupied / 1e6).toFixed(6)} / $3.`,
    `${step3 ? "Учтённых попыток (с отдельной synthetic fault без provider-запроса)" : "Квитанций"} ${charges.length}; оценочных ${charges.filter(a => a.charge?.estimated).length}; незавершённых ${charges.filter(a => !a.charge).length}.`,
    ...(step3 ? ["Подготовка/Агата повторно не вызывались: те же два плана из проверенной цепочки шага2, без новых DB-записей."]
      : step2 ? ["Агата: usage по существующему frozen-тарифу gpt-6-sol ($2.50/$10 за1M input/output); тестовый резерв возвращён после квитанции."]
      : ["Sol: usage сохранён, тариф в Hint ledger не задан — оставлен полный",
        "$0.30 тестовый конверт, **не** выдан за фактический счёт/voiceMonthly."]),
    "Hint usage посчитан существующим тарифным учётом; расходы всех попыток в одном ledger.", "",
    "| Звонок / G | Mint (STT) | Было: EN | Стало: EN / RU | Состояние / причина |",
    "|---|---|---|---|---|",
    ...result.rows.map((r: any) => {
      const f = r.after;
      const rejection = Array.from(new Set<string>(r.events
        .filter((e: any) => /reject|cancel|failed|error|suppressed/.test(e.stage))
        .map((e: any) => e.stage + (e.reason ? ":" + e.reason : ""))));
      const state = f?.hintPhase ?? "новой карточки нет";
      return `|${r.call}/${r.g}|${safe(r.text)}|${safe(r.before)}|${f ? safe(f.en + " / " + f.translation) : "—"}|${safe(state + "; " + rejection.join(", "))}|`;
    }),
    "", ...(step3 ? ["Видимые результаты, исправления schema и причины подавления приведены выше.",
      "Это не новая приёмка общего качества; остаток3/44 шага1 не закрывался. Перевод/журнал — следующие шаги."]
      : ["Streaming без final, schema/duplicate и смысловые дефекты не объявляются исправленными этим шагом:",
        "их видимые результаты приведены выше; общий отказ/fallback — отдельный шаг3."]),
    "Нет измерения «конец физической речи → экран», прочтения/использования новых карточек владельцем.",
  ].join("\n") + "\n";
}
main().catch(e => { console.error(String(e?.message ?? e)); process.exitCode = 1; });
