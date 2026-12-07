/** Synthetic Agata ChatService brain path (voice=true), not a Retell/PSTN call.
 * Existing provider/tools/model; no storage save, dial, mail, profile writes. */
import assert from "node:assert/strict";
import { readFile, writeFile } from "node:fs/promises";
import { randomUUID } from "node:crypto";
import { ResponsesChatProvider, CHAT_MODEL } from "../server/chat/provider";
import { meteredUsageMicro, type ChatRoundMeter } from "../server/chat/roundMeter";
import { EagerTestBudget } from "../server/hintEager/budget";

async function main() {
  if (process.env.NODE_ENV !== "development" || process.env.REPLIT_DEPLOYMENT === "1" ||
    !process.argv.includes("--paid")) throw Error("DEV_PAID_ONLY");
  process.umask(0o077);
  const root = "generated-artifacts/mint-step2";
  const input = JSON.parse(await readFile(`${root}/input.json`, "utf8"));
  const proof = JSON.parse(await readFile(`${root}/bound-plans.json`, "utf8"));
  const plan = proof.plans[0].plan;
  const budget = new EagerTestBudget(`${root}/budget.json`, 3_000_000);
  const meter: ChatRoundMeter = {
    async reserve(q) {
      const id = "agata-" + randomUUID(); await budget.reserve(id, q.model, q.reserveMicro); return id;
    },
    async settle(id, receipt) {
      const charge = meteredUsageMicro(receipt?.usage);
      const state = await budget.read();
      await budget.settle(id, { microUsd: charge ?? state.attempts[id].held,
        estimated: charge === null, model: CHAT_MODEL, cancelled: false,
        usage: receipt?.usage, basis: charge === null ? "unmeasured_round_hold" : "existing_Agata_frozen_usage_tariff" });
    },
  };
  const provider = new ResponsesChatProvider({ available: () => false,
    search: async () => { throw Error("EXTERNAL_TOOLS_NOT_ALLOWED_IN_FIXTURE"); } } as any);
  const history = [{ role: "user", status: "complete",
    text: `Подготовь карточку Hint: я позвоню сам, Катя не звонит. ${plan.goal}
Номер поддержки: ${plan.targetPhone}. Мой собственный номер: ${input.knownBeforeReplay.phone}.
${plan.ownerFacts.join("\n")} Всё, что неизвестно, оставь неизвестным. Больше уточнений не нужно, покажи карточку.` } as any];
  const events = [];
  for await (const e of provider.generate(history, [], AbortSignal.timeout(60_000),
    undefined, undefined, true, { language: "ru" }, meter)) events.push(e);
  const action = events.find(e => e.action)?.action;
  await writeFile(`${root}/agata-voice-brain.json`, JSON.stringify({ events, model: CHAT_MODEL,
    voice: true, basis: "synthetic_text_input_voice_true_NOT_live_Retell" }, null, 2), { mode: 0o600 });
  assert(action, "AGATA_CARD_MISSING");
  assert.equal(action.plan.executor, "hint");
  assert.equal(action.plan.targetPhone, plan.targetPhone);
  assert.notEqual(action.plan.targetPhone.replace(/\D/g, ""), input.knownBeforeReplay.phone);
  assert.equal(action.status, "proposed");
  assert.equal(action.result, undefined);
  console.log(JSON.stringify({ voicePath: true, executor: "hint", targetCorrect: true,
    noSaveOrDial: true, occupiedUsd: (await budget.read()).occupied / 1e6 }));
}
main().catch(e => { console.error(String(e?.code ?? e?.name ?? "MINT_STEP2_AGATA_FAILED")); process.exitCode = 1; });
