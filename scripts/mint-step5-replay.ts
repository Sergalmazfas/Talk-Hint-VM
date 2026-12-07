/** Offline synthetic EVENT replay of the 44 captured Mint streams. NO model,
 * DB, email or network calls. Full private capture stays out of Git/ZIP.
 * Reconstructs the NEW audit events from the captured outbound full snapshots,
 * not invented historical persisted RU. Does not rerun hint generation. */
import { readFileSync, writeFileSync, mkdirSync } from "node:fs";
import { hintUsageSnapshots } from "../server/hintEager/usage";
import { hintRevisionEvidence, recordTurnAck } from "../server/hintEager/evidence";
import { authorizedHintSource } from "../server/callLab/source";

const arg = process.argv.find(a => a.startsWith("--from="))?.slice(7);
if (!arg) throw Error("PRIVATE_CAPTURE_REQUIRED");
const run = JSON.parse(readFileSync(arg, "utf8"));
const out = "generated-artifacts/mint-step5";
mkdirSync(out, { recursive: true });
const histories = new Map<number, any[]>();
const rows = run.rows.map((row: any) => {
  const events = histories.get(row.call) ?? [];
  histories.set(row.call, events);
  const prior = row.events.filter((e: any) => ["card_sent", "card_restored"].includes(e.stage));
  const frames = row.frames.filter((f: any) => f.type === "suggestion");
  let newRU = 0, bindings = 0, restores = 0, historicalMissing = 0;
  for (const f of frames) {
    const e = prior.find((e: any) => e.attemptId === f.hintId && e.hintRevision === f.hintRevision);
    if (!e) throw Error("FRAME_WITHOUT_CAPTURED_EVENT");
    if (!Object.hasOwn(e, "translation")) historicalMissing++;
    const captured = { ...e, hintId: f.hintId, utteranceId: f.utteranceId, epoch: f.epoch,
      sourceTurnIndex: f.sourceTurnIndex, text: f.en, translation: f.translation,
      options: f.options ?? null, englishComplete: f.englishComplete };
    events.push(captured);
    if (e.stage === "card_restored") restores++;
    if (f.translation) newRU++;
    if (f.hintId && f.hintRevision && Number.isInteger(f.sourceTurnIndex)) bindings++;
  }
  // Synthetic old-phone ACK, NOT an actual historical receipt or screen mark.
  // One per utterance even across revisions/replacements.
  const turns = [...new Set<number>(frames.map((f: any) => f.utteranceId))];
  for (const turn of turns) recordTurnAck(events, turn, 99_000 + row.g);
  const hints = hintUsageSnapshots(events);
  const control = { enabled: true, owner_id: "fixture", environment: "development",
    activated_at: "2026-12-07T00:00:00Z" };
  const source = authorizedHintSource({ user_id: "fixture", lab_mode: "hint", call_sid: "fixture",
    started_at: "2026-12-07T01:00:00Z", ended_at: "2026-12-07T02:00:00Z", transcript: "Fixture",
    metadata: { hintPipeline: "flux-eager-shared", liveHint: { hintSnapshots: hints, events } } },
  control, "development");
  if (!source || bindings !== frames.length || source.hints.some(h => h.hint_revision == null))
    throw Error("SOURCE_BINDING_LOST");
  const evidence = hintRevisionEvidence(events);
  if (Buffer.byteLength(JSON.stringify(evidence)) > 12000) throw Error("EVIDENCE_TOO_LARGE");
  return { call: row.call, guestTurn: row.g, frames: frames.length, persistedBeforeRuMissing: historicalMissing,
    afterReplayRUFields: frames.length, nonemptyRU: newRU, boundRevisions: bindings, restores,
    syntheticTurnAck: turns.length, ackScope: "utterance_only_NOT_historical_or_screen",
    sourceCardsSoFar: source.hints.length, evidenceTruncated: source.hint_revision_evidence_truncated };
});
if (rows.length !== 44 || rows.reduce((n: number, r: any) => n + r.frames, 0) !== 149)
  throw Error("CAPTURE_COVERAGE_MISMATCH");
const summary = { rows, speechOrScreenMeasured: false, providerCalls: 0, costUsd: 0,
  basis: "Captured full outbound snapshots projected through new private audit schema; synthetic ACKs only; not historical repair" };
writeFileSync(out + "/replay-44.json", JSON.stringify(summary, null, 2));
let md = "Прочитал перед работой: паспорт v33, последние записи журнала решений 07.12.2026, hint-experiments.\n\n";
md += "# Mint5 — синтетический replay событий, не новая генерация/экран\n\n";
md += summary.basis + "\n\n|Mint/G|Кадры|До: нет RU в audit|После: RU-поля|Непустой RU|Привязки|Restore|Синтетич. ACK реплики|Source ограничен|\n|---|---:|---:|---:|---:|---:|---:|---:|---|\n";
for (const r of rows) md += `|${r.call}/G${r.guestTurn}|${r.frames}|${r.persistedBeforeRuMissing}|${r.afterReplayRUFields}|${r.nonemptyRU}|${r.boundRevisions}|${r.restores}|${r.syntheticTurnAck}|${r.evidenceTruncated}|\n`;
writeFileSync(out + "/replay-44.md", md);
console.log(JSON.stringify({ rows: rows.length, frames: 149,
  ruFields: rows.reduce((n: number, r: any) => n + r.afterReplayRUFields, 0),
  bound: rows.reduce((n: number, r: any) => n + r.boundRevisions, 0),
  syntheticAcks: rows.reduce((n: number, r: any) => n + r.syntheticTurnAck, 0),
  providerCalls: 0, costUsd: 0 }));
