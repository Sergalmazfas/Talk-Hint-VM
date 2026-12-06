/** Second paid round: EXACT captured Flux text/events/timing from the audio run,
 * no new TTS/STT, no synthetic replacement of the ears. Server-clock replay,
 * explicitly NOT a fresh PSTN/phone screen measurement. Same $15 journal. */
import { readFile, mkdir, writeFile } from "node:fs/promises";
import { performance } from "node:perf_hooks";
import { randomUUID, createHash } from "node:crypto";
import { SharedHintSession } from "../server/hintEager/controller";
import { brainFor, type Brain } from "../server/hintEager/brains";
import { EagerTestBudget } from "../server/hintEager/budget";
import { EAGER_HOLD } from "../server/hintEager/policy";

const budget = new EagerTestBudget(), root = "generated-artifacts/hint-eager";
const id = "replay-" + new Date().toISOString().replace(/[:.]/g, "-") + "-" + randomUUID().slice(0, 6);
const realOnly = process.argv.includes("--real-only");
const sleep = (n: number) => new Promise(r => setTimeout(r, Math.max(0, n)));
function clean(e: any) {
  const x = JSON.parse(JSON.stringify(e));
  if (x.session?.client_secret) x.session.client_secret = "[redacted]";
  if (/audio.*delta/.test(x.type) && typeof x.delta === "string") {
    const b = Buffer.from(x.delta, "base64");
    x.delta = { bytes: b.length, sha256: createHash("sha256").update(b).digest("hex") };
  }
  return x;
}
async function main() {
  if (process.env.NODE_ENV !== "development" || process.env.REPLIT_DEPLOYMENT === "1" ||
    !process.argv.includes("--paid")) throw Error("DEV_PAID_ONLY");
  await mkdir(`${root}/runs/${id}`, { recursive: true });
  const only = process.argv.find(a => a.startsWith("--fixtures="))?.split("=")[1]?.split(",").map(Number);
  for (let i = 1; i <= 12; i++) {
    if (only && !only.includes(i)) continue;
    const original = JSON.parse(await readFile(`${root}/fixture-${i}.json`, "utf8"));
    const c = original.cards.find((c: any) => c.lane === "deep-after");
    if (!c) throw Error("NO_CLOCK_REFERENCE");
    const e = original.events.find((e: any) => e.lane === c.lane && e.hintId === c.hintId &&
      e.hintRevision === c.hintRevision);
    if (!e) throw Error("NO_CLOCK_REFERENCE");
    const sourceEndOffset = original.sourceSpeechEndMono - (c.mono - e.at);
    const row: any = { fixture: i, runId: id, originalRun: original.runId,
      basis: "exact_Flux_trace_replay_server_monotonic_NOT_fresh_audio_or_phone",
      source: original.source, sourceEndOffset, phoneLatencyMs: null, cards: [], events: [], raw: [], requests: [] };
    const start = performance.now();
    const providers = realOnly ? ["liveHint"] as const : ["deepHint", "liveHint"] as const;
    const lanes = providers.map(p => p === "deepHint" ? "deep-after" : "real-after");
    const sessions = providers.map(provider => {
      const lane = provider === "deepHint" ? "deep-after" : "real-after", base = brainFor(provider);
      const brain: Brain = Object.assign((r: any) => {
        row.requests.push({ lane, at: performance.now() - start, text: r.text,
          systemHash: createHash("sha256").update(r.system).digest("hex") });
        return base({ ...r, trace: e => row.raw.push({ lane, at: performance.now() - start, e: clean(e) }) });
      }, { prepare: () => base.prepare?.(), close: () => base.close?.() });
      return new SharedHintSession("CA" + String(i).padStart(32, "0"), provider, {
        brain, context: () => JSON.stringify({ goal: original.source.goal, ownerFacts: original.source.owner, conversation: [] }),
        reserve: request => budget.reserve(request, lane + (realOnly ? "-minimal" : "-replay"), EAGER_HOLD),
        settle: (request, charge) => budget.settle(request, charge),
        emit: e => {
          const at = performance.now() - start;
          row.events.push({ lane, at, ...e });
          if (e.type === "suggestion") row.cards.push({ lane, at, ...e,
            speechEndToCardMs: Math.round(at - sourceEndOffset) });
        },
      });
    });
    const events = original.events.filter((e: any) => e.lane === "Flux" && e.type === "TurnInfo" &&
      (e.transcript?.trim() || e.event === "StartOfTurn" || e.event === "TurnResumed"));
    row.fluxEventHash = createHash("sha256").update(JSON.stringify(events)).digest("hex");
    for (const event of events) {
      await sleep(start + event.at - performance.now());
      for (const s of sessions) s.flux(event.event, event.transcript ?? "", event.turn_index);
    }
    await Promise.all(sessions.map(s => s.drain()));
    for (let j = 0; j < sessions.length; j++) {
      sessions[j].stop(); await sessions[j].drain();
      row.audit ??= {}; row.audit[lanes[j]] = sessions[j].events;
    }
    await writeFile(`${root}/runs/${id}/fixture-${i}.json`, JSON.stringify(row, null, 2));
    await writeFile(`${root}/${realOnly ? "real-minimal" : "after-fixed"}-${i}.json`, JSON.stringify(row, null, 2));
    const summary: any = { fixture: i, occupiedUsd: (await budget.read()).occupied / 1e6 };
    for (const lane of lanes) {
      const audit = row.audit[lane], last = audit.filter((e: any) => e.stage === "request_started").at(-1);
      const cs = row.cards.filter((c: any) => c.lane === lane && c.hintId === last?.attemptId);
      summary[lane] = { first: cs[0]?.speechEndToCardMs,
        enComplete: cs.find((c: any) => c.englishComplete)?.speechEndToCardMs,
        en: cs.at(-1)?.en, phase: cs.at(-1)?.hintPhase,
        cancelled: audit.filter((e: any) => e.stage === "request_cancelled").length,
        rejected: audit.filter((e: any) => e.stage === "card_rejected").length };
    }
    console.log(JSON.stringify(summary));
    if ((await budget.read()).occupied >= 14_500_000) break;
  }
}
void main().catch(e => { console.error(String(e?.message ?? e)); process.exitCode = 1; });
