/** Explicitly approved NEW $5 series. Same captured 9+3 Flux events, no new audio,
 * no PSTN/phone/prod. Factor tests: old -> short -> early; Real cold control. */
import { readFile, writeFile, mkdir } from "node:fs/promises";
import { performance } from "node:perf_hooks";
import { randomUUID, createHash } from "node:crypto";
import { channel } from "node:diagnostics_channel";
import { SharedHintSession } from "../server/hintEager/controller";
import { brainFor, realtimeBrain, type Brain } from "../server/hintEager/brains";
import { refinementBudget } from "../server/hintEager/budget";
import { EAGER_HOLD } from "../server/hintEager/policy";
const root = "generated-artifacts/hint-eager", target = `${root}/refinement`;
const runId = new Date().toISOString().replace(/[:.]/g, "-") + "-" + randomUUID().slice(0, 6);
const budget = refinementBudget();
const hash = (x: string | Buffer) => createHash("sha256").update(x).digest("hex");
const sleep = (n: number) => new Promise(r => setTimeout(r, Math.max(0, n)));
function clean(e: any) {
  return JSON.parse(JSON.stringify(e, (k, v) => /^(client_secret|api_key|authorization)$/i.test(k) ? "[redacted]" : v));
}
async function main() {
  if (!process.argv.includes("--paid") || process.env.NODE_ENV !== "development" ||
    process.env.REPLIT_DEPLOYMENT === "1") throw Error("DEV_PAID_ONLY");
  const legacyHash = hash(await readFile(`${root}/budget.json`));
  const profiles = process.argv.find(a => a.startsWith("--profiles="))?.split("=")[1].split(",")
    ?? ["before", "short", "early", "cold"];
  if (profiles.some(p => !["before", "short", "early", "cold"].includes(p))) throw Error("PROFILE_INVALID");
  const fixtures = process.argv.find(a => a.startsWith("--fixtures="))?.split("=")[1].split(",").map(Number)
    ?? Array.from({ length: 12 }, (_, i) => i + 1);
  await mkdir(`${target}/runs/${runId}`, { recursive: true });
  // First diagnostic predated the explicit hidden-output guard. Append ONLY a
  // Dev envelope delta using its captured input bytes; never edit its receipt.
  for (const [id, a] of Object.entries((await budget.read()).attempts)) {
    if (!a.charge?.estimated || !a.charge.observation || a.charge.testCeilingMicroUsd != null) continue;
    const guardId = `output-guard-${id}`;
    if ((await budget.read()).attempts[guardId]) continue;
    const [run, profile, fixture, provider] = a.label.split(":");
    const row = JSON.parse(await readFile(`${target}/runs/${run}/${profile}-${fixture}.json`, "utf8"));
    const index = row.audit[provider].filter((e: any) => e.stage === "request_started")
      .findIndex((e: any) => e.attemptId === id);
    const request = row.requests.filter((e: any) => e.provider === provider)[index];
    if (!request) throw Error("DIAGNOSTIC_INPUT_EVIDENCE_MISSING");
    const bytes = request.systemBytes + Buffer.byteLength(request.text);
    const ceiling = Math.ceil((bytes + 2048) * (provider === "deepHint" ? 2.5 : 4)
      + 512 * (provider === "deepHint" ? 12 : 24));
    const delta = Math.max(0, ceiling - a.charge.microUsd);
    if (!delta) continue;
    await budget.reserve(guardId, "diagnostic_dev_envelope_only", EAGER_HOLD);
    await budget.settle(guardId, { microUsd: delta, estimated: true, bounded: true, cancelled: false,
      model: "dev-envelope-not-monthly", basis: "diagnostic_unobserved_output_guard" });
  }
  for (const profile of profiles) for (const fixture of fixtures) {
    if ((await budget.read()).limit - (await budget.read()).occupied < EAGER_HOLD * 2) throw Error("TEST_ENVELOPE_STOP");
    const original = JSON.parse(await readFile(`${root}/fixture-${fixture}.json`, "utf8"));
    const ref = original.cards.find((c: any) => c.lane === "deep-after");
    const event = original.events.find((e: any) => e.lane === ref.lane && e.hintId === ref.hintId &&
      e.hintRevision === ref.hintRevision);
    const sourceEndOffset = original.sourceSpeechEndMono - (ref.mono - event.at);
    const row: any = { runId, profile, fixture, source: original.source, sourceEndOffset,
      basis: "EXACT_CAPTURED_FLUX_TIMING_NOT_NEW_AUDIO_NOT_PHONE", phoneLatencyMs: null,
      requests: [], raw: [], cards: [], events: [], transport: [], audit: {}, originalRun: original.runId };
    const start = performance.now();
    const connected = () => row.transport.push({ type: "http_connected", at: performance.now() - start });
    const headers = () => row.transport.push({ type: "http_headers", at: performance.now() - start });
    channel("undici:client:connected").subscribe(connected); channel("undici:request:headers").subscribe(headers);
    const providers = profile === "cold" ? ["liveHint"] as const : ["deepHint", "liveHint"] as const;
    const sessions = providers.map(provider => {
      const base = profile === "cold" ? realtimeBrain : brainFor(provider);
      const brain: Brain = Object.assign((r: any) => {
        row.requests.push({ provider, at: performance.now() - start, text: r.text,
          systemHash: hash(r.system), systemBytes: Buffer.byteLength(r.system) });
        return base({ ...r, trace: (e: any) => row.raw.push({ provider, at: performance.now() - start, e: clean(e) }) });
      }, { prepare: () => base.prepare?.(), close: () => base.close?.() });
      return new SharedHintSession("CA" + String(fixture).padStart(32, "0"), provider, {
        brain, profile: profile === "before" || profile === "short" ? profile : undefined,
        context: () => JSON.stringify({ goal: original.source.goal, ownerFacts: original.source.owner, conversation: [] }),
        reserve: request => budget.reserve(request, `${runId}:${profile}:${fixture}:${provider}`, EAGER_HOLD),
        settle: (request, charge) => budget.settle(request, charge),
        emit: e => {
          const at = performance.now() - start;
          row.events.push({ at, ...e });
          if (e.type === "suggestion") row.cards.push({ at, ...e, speechEndToCardMs: Math.round(at - sourceEndOffset) });
        },
      });
    });
    try {
      const flux = original.events.filter((e: any) => e.lane === "Flux" && e.type === "TurnInfo" &&
        (e.transcript?.trim() || e.event === "StartOfTurn" || e.event === "TurnResumed"));
      row.fluxHash = hash(JSON.stringify(flux));
      for (const e of flux) {
        await sleep(start + e.at - performance.now());
        for (const s of sessions) s.flux(e.event, e.transcript ?? "", e.turn_index);
      }
      await Promise.all(sessions.map(s => s.drain()));
    } finally {
      for (const s of sessions) { s.stop(); await s.drain(); row.audit[s.provider] = s.events; }
      channel("undici:client:connected").unsubscribe(connected);
      channel("undici:request:headers").unsubscribe(headers);
      await writeFile(`${target}/runs/${runId}/${profile}-${fixture}.json`, JSON.stringify(row, null, 2));
      await writeFile(`${target}/${profile}-${fixture}.json`, JSON.stringify(row, null, 2));
      if (hash(await readFile(`${root}/budget.json`)) !== legacyHash) throw Error("OLD_LEDGER_CHANGED");
    }
    const summary: any = { runId, profile, fixture, occupiedUsd: (await budget.read()).occupied / 1e6 };
    for (const provider of providers) {
      const last = row.audit[provider].filter((e: any) => e.stage === "request_started").at(-1);
      const cards = row.cards.filter((c: any) => c.provider === provider && c.hintId === last?.attemptId);
      summary[provider] = { first: cards[0]?.speechEndToCardMs,
        completeEN: cards.find((c: any) => c.englishComplete)?.speechEndToCardMs,
        final: cards.some((c: any) => c.hintPhase === "final"), en: cards.at(-1)?.en,
        cancelled: row.audit[provider].filter((e: any) => e.stage === "request_cancelled").length };
    }
    console.log(JSON.stringify(summary));
  }
}
void main().catch(e => { console.error(String(e?.message ?? e)); process.exitCode = 1; });
