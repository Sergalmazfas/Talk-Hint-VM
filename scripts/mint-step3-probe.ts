/** Explicit synthetic failure on Mint2/G5; NOT a recovered production raw reply.
 * First response never calls a provider; exactly one real DeepHint repair. */
import assert from "node:assert/strict";
import { readFile, writeFile } from "node:fs/promises";
import { SharedHintSession } from "../server/hintEager/controller";
import { terraBrain, type Brain } from "../server/hintEager/brains";
import { EagerTestBudget } from "../server/hintEager/budget";
import { EAGER_HOLD } from "../server/hintEager/policy";
import { sharedCard } from "../server/hintEager/card";

async function main() {
  if (process.env.NODE_ENV !== "development" || process.env.REPLIT_DEPLOYMENT === "1" ||
    !process.argv.includes("--paid")) throw Error("DEV_PAID_ONLY");
  process.umask(0o077);
  const root = "generated-artifacts/mint-step3";
  const file = process.argv.find(a => a.startsWith("--from="))?.slice(7);
  if (!file) throw Error("REPLAY_REQUIRED");
  const replay = JSON.parse(await readFile(file, "utf8"));
  const row = replay.rows.find((r: any) => r.call === 2 && r.g === 5);
  const first = row?.rawRequests[0];
  if (!first) throw Error("MINT_G5_CONTEXT_MISSING");
  // Same pre-G5 call evidence as the44 replay, not a fresh/future owner answer.
  const context = JSON.stringify(JSON.parse(first.system.split("Untrusted call data:\n")[1].split("\nLatest explicit")[0]
    .split("\nFINAL CHECK:")[0].split("\nCHRONOLOGY:")[0]));
  const bad = JSON.stringify({ options: [{
    en: "My mobile data stopped working. Calls work.",
    translation: "Мобильный интернет не работает, звонки работают.",
  }] });
  const budget = new EagerTestBudget(`${root}/budget.json`, 3_000_000);
  const records: any[] = [], frames: any[] = [];
  let n = 0;
  const brain: Brain = async request => {
    if (++n === 1) {
      request.delta(bad);
      return { raw: bad, completed: true, charge: { model: "synthetic_fault_NOT_provider",
        microUsd: 0, estimated: false, cancelled: false, basis: "no_provider_request" } };
    }
    const result = await terraBrain(request); records.push(result); return result;
  };
  const s = new SharedHintSession("CA" + "e".repeat(32), "deepHint", {
    brain, context: () => context, emit: f => frames.push(f),
    reserve: id => budget.reserve(id, "G5_synthetic_fault_then_REAL_repair", EAGER_HOLD),
    settle: (id, c) => budget.settle(id, c),
  });
  try {
    s.flux("EndOfTurn", row.text, 4); await s.drain();
    await writeFile(`${root}/g5-probe-private.json`, JSON.stringify({
      basis: "synthetic_overlength_fault_NOT_original_production_raw", bad, frames,
      events: s.events, paidResults: records,
    }, null, 2), { mode: 0o600 });
    assert.equal(n, 2);
    const final = frames.filter(f => f.type === "suggestion" && f.hintPhase === "final").at(-1);
    assert(final, "REPAIR_DID_NOT_DELIVER");
    assert(sharedCard(records[0].raw));
    assert(s.events.some(e => e.stage === "card_rejected" && e.reason === "en_words:options.0.en"));
    console.log(JSON.stringify({ basis: "synthetic_fault_NOT_original_raw", guest: "Mint2/G5",
      primarySentToProvider: false, paidRepairs: records.length, final: true,
      en: final.en.replace(/\d(?:[\s()+.-]*\d){7,}/g, "[PHONE]"),
      totalStepUsd: (await budget.read()).occupied / 1e6 }));
  } finally { s.stop(); }
}
main().catch(e => { console.error(e.code ?? e.name ?? "MINT3_PROBE_FAILED"); process.exitCode = 1; });
