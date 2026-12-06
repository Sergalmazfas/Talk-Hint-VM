/** Offline evidence summary only. No APIs, audio, database or budget mutation. */
import { readFile, mkdir, writeFile } from "node:fs/promises";
import { createHash } from "node:crypto";
const root = "generated-artifacts/hint-eager";
const names = ["Местоположение/адрес", "Оспоренное название дороги", "Предварительная цена",
  "Тип трака", "Отправка техника до цены", "185 и сборы", "200 и сборы",
  "Неизвестный собственный адрес", "Приезд через20 минут", "Поворот: визит≠вся услуга",
  "Поворот: сегодня→завтра", "Поворот: старый→новый документ"];
const load = async (name: string) => JSON.parse(await readFile(`${root}/${name}.json`, "utf8"));
const percentile = (a: number[], p: number) => a.length ? a.slice().sort((a, b) => a - b)[Math.ceil(a.length * p) - 1] : null;
function rawResponse(row: any, lane: string) {
  const e = row.raw.filter((x: any) => x.lane === lane && x.e?.type === "response.done").at(-1)?.e.response;
  return e ? { status: e.status, statusDetails: e.status_details, usage: e.usage,
    outputText: e.output?.flatMap((o: any) => o.content ?? []).filter((c: any) => c.type === "output_text").map((c: any) => c.text).join("") } : null;
}
function after(row: any, lane: string) {
  const audit = row.audit[lane], last = audit.filter((e: any) => e.stage === "request_started").at(-1);
  const cards = row.cards.filter((c: any) => c.lane === lane && c.hintId === last?.attemptId);
  const receipts = audit.filter((e: any) => e.stage === "request_settled");
  const invoked = row.requests?.filter((r: any) => r.lane === lane).at(-1)?.at;
  const displayed = new Map<string, any>();
  for (const c of row.cards.filter((c: any) => c.lane === lane && c.englishComplete)) displayed.set(c.hintId, c);
  const seen = new Set<string>(); let repeats = 0;
  for (const c of displayed.values()) {
    const key = c.en.toLowerCase().replace(new RegExp("[^\\p{L}\\p{N}]+", "gu"), " ").trim();
    if (seen.has(key)) repeats++; seen.add(key);
  }
  return { basis: row.basis, runId: row.runId, firstWordsMs: cards[0]?.speechEndToCardMs ?? null,
    completeEnglishMs: cards.find((c: any) => c.englishComplete)?.speechEndToCardMs ?? null,
    finalCardMs: cards.find((c: any) => c.hintPhase === "final")?.speechEndToCardMs ?? null,
    en: cards.at(-1)?.en ?? null, ru: cards.at(-1)?.translation ?? null,
    validFinal: cards.at(-1)?.hintPhase === "final", replacements: audit.filter((e: any) => e.stage === "card_replaced").length,
    requested: audit.filter((e: any) => e.stage === "request_started").length,
    cancelled: audit.filter((e: any) => e.stage === "request_cancelled").length,
    rejectedAttempts: new Set(audit.filter((e: any) => e.stage === "card_rejected").map((e: any) => e.attemptId)).size,
    duplicateAttemptsSuppressed: new Set(audit.filter((e: any) => e.stage === "duplicate_suppressed").map((e: any) => e.attemptId)).size,
    exactDisplayedRepeats: repeats, knownUsageMicroUsd: receipts.filter((e: any) => !e.estimated).reduce((n: number, e: any) => n + e.microUsd, 0),
    unknownUpperMicroUsd: receipts.filter((e: any) => e.estimated).reduce((n: number, e: any) => n + e.microUsd, 0),
    stages: { sourceEndToBrainInvokeMs: invoked == null ? null : Math.round(invoked - row.sourceEndOffset),
      brainInvokeToFirstWordsMs: invoked == null || !cards[0] ? null : Math.round(cards[0].at - invoked),
      brainInvokeToCompleteEnglishMs: invoked == null || !cards.find((c: any) => c.englishComplete) ? null
        : Math.round(cards.find((c: any) => c.englishComplete).at - invoked), phoneRenderMs: null },
    rawLastResponse: rawResponse(row, lane), phoneScreenLatencyMs: null };
}
async function main() {
  const cases: any[] = [];
  for (let i = 1; i <= 12; i++) {
    const original = await load(`fixture-${i}`), deep = await load(`after-fixed-${i}`), real = await load(`real-minimal-${i}`);
    const last = original.events.filter((e: any) => e.lane === "Flux" && e.event === "EndOfTurn").at(-1);
    const clockCard = original.cards.find((c: any) => c.lane === "deep-after");
    const clockEvent = original.events.find((e: any) => e.lane === clockCard.lane &&
      e.hintId === clockCard.hintId && e.hintRevision === clockCard.hintRevision);
    const sourceEndOffset = original.sourceSpeechEndMono - (clockCard.mono - clockEvent.at);
    const before = (lane: string) => {
      const cs = original.cards.filter((c: any) => c.lane === lane && (lane !== "deep-before" || c.sourceText === last.transcript));
      return { latencyMs: cs.at(-1)?.speechEndToCardMs ?? null, en: cs.at(-1)?.en,
        basis: lane === "deep-before" ? "reconstructed_legacy_model_path_NOT_full_PSTN" : "actual_legacy_independent_audio_harness_NOT_phone" };
    };
    cases.push({ fixture: i, name: names[i - 1], sourceText: original.source.guest,
      goal: original.source.goal, ownerFacts: original.source.owner, audioSha256: original.audioSha256,
      audioSeconds: original.audioSeconds, originalRun: original.runId,
      sourceEndToFluxFinalMs: Math.round(last.at - sourceEndOffset),
      deepBefore: before("deep-before"), realBefore: before("real-before"),
      deepAfter: after(deep, "deep-after"), realAfter: after(real, "real-after") });
  }
  const statistics: any = {};
  statistics.fluxFinal = { p50Ms: percentile(cases.map(c => c.sourceEndToFluxFinalMs), .5),
    p95Ms: percentile(cases.map(c => c.sourceEndToFluxFinalMs), .95) };
  for (const variant of ["deepBefore", "realBefore", "deepAfter", "realAfter"]) {
    const rows = cases.map(c => c[variant]);
    const measured = variant.endsWith("After");
    const values = rows.map(x => x.completeEnglishMs ?? x.latencyMs).filter(x => typeof x === "number");
    const first = rows.map(x => x.firstWordsMs ?? x.latencyMs).filter(x => typeof x === "number");
    statistics[variant] = { n: values.length, p50CompleteEnglishMs: percentile(values, .5),
      p95CompleteEnglishMs: percentile(values, .95), p50FirstWordsMs: percentile(first, .5), p95FirstWordsMs: percentile(first, .95),
      validFinal: measured ? rows.filter(x => x.validFinal).length : null,
      replacements: measured ? rows.reduce((n, x) => n + (x.replacements ?? 0), 0) : null,
      cancelled: measured ? rows.reduce((n, x) => n + (x.cancelled ?? 0), 0) : null,
      exactRepeats: measured ? rows.reduce((n, x) => n + (x.exactDisplayedRepeats ?? 0), 0) : null,
      rejectedAttempts: measured ? rows.reduce((n, x) => n + (x.rejectedAttempts ?? 0), 0) : null,
      duplicateAttemptsSuppressed: measured ? rows.reduce((n, x) => n + (x.duplicateAttemptsSuppressed ?? 0), 0) : null };
  }
  const ledgerText = await readFile(`${root}/budget.json`, "utf8"), ledger = JSON.parse(ledgerText);
  const budget: any = { limitMicroUsd: ledger.limit, occupiedMicroUsd: ledger.occupied,
    remainingMicroUsd: ledger.limit - ledger.occupied, ledgerSha256: createHash("sha256").update(ledgerText).digest("hex"),
    knownUsageMicroUsd: 0, boundedEstimatesMicroUsd: 0, unknownUpperMicroUsd: 0, unsettled: 0, byLabel: {} };
  for (const a of Object.values(ledger.attempts) as any[]) {
    const key = !a.charge ? "unknownUpperMicroUsd" : !a.charge.estimated ? "knownUsageMicroUsd"
      : a.charge.bounded ? "boundedEstimatesMicroUsd" : "unknownUpperMicroUsd";
    const value = a.charge?.microUsd ?? a.held; budget[key] += value; if (!a.charge) budget.unsettled++;
    budget.byLabel[a.label] ??= { count: 0, knownUsageMicroUsd: 0, boundedEstimatesMicroUsd: 0, unknownUpperMicroUsd: 0 };
    budget.byLabel[a.label].count++; budget.byLabel[a.label][key] += value;
  }
  const result = { generatedAtUtc: new Date().toISOString(), diffBase: "905c174e", task: "721",
    method: "nearest-rank p50/p95; n=12; first complete EN; latest non-obsolete request only; different correction rounds disclosed per row",
    phoneSlaVerified: false, phoneLatencyMs: null, noOriginalCallAudioAvailable: true,
    scope: "Dev synthetic audio then exact Flux event/timing replays. Not original calls or iPhone display.",
    snapshots: "Deep after is the twelve-case correction round before final deterministic dedup/role/usage hardening; Real after is minimal-reasoning round plus targeted retests. No new full paid round after offline hardening.",
    models: { deepHint: "gpt-5.6-terra", realHint: "gpt-realtime-2.1", default: "deepHint" },
    statistics, budget, cases };
  await mkdir("docs", { recursive: true });
  await writeFile("docs/hint-eager-dev.json", JSON.stringify(result, null, 2) + "\n");
  console.log(JSON.stringify({ statistics, budget, cases: cases.map(c => ({ i: c.fixture, deep: c.deepAfter.en, real: c.realAfter.en })) }, null, 2));
}
void main();
