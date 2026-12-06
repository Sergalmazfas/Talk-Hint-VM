import { readFileSync, writeFileSync } from "node:fs";
import { createHash } from "node:crypto";
import { parseHintCard } from "../server/liveHint/policy";
import { hintFixtures } from "./livehint-fixtures";
const dir = "generated-artifacts/livehint/diagnosis";
const load = (p: string) => JSON.parse(readFileSync(p, "utf8"));
const events = (name: string) => readFileSync(`${dir}/${name}.ndjson`, "utf8").trim().split("\n").map(JSON.parse);
const hash = (s: string) => createHash("sha256").update(s).digest("hex");
const fullRaw: any = { baseline: [], comparison: [], intermediate: [], final: [] };
const baseline = hintFixtures.slice(0, 6).map((f, i) => {
  const rows = events(`baseline-${i + 1}`), incoming = rows.filter(x => x.direction === "in");
  fullRaw.baseline.push({ fixture: i + 1, events: incoming });
  const t = incoming.filter(x => x.event.type === "session.output_transcript.delta");
  const audio = incoming.filter(x => x.event.type === "session.output_audio.delta");
  const text = t.map(x => x.event.delta).join("").trim();
  return { fixture: i + 1, guest: f.guest, rawText: text, words: text.split(/\s+/).length,
    rawOldPaidResponseAvailable: false, source: "instrumented_reproduction_not_original_0_of_6",
    firstAudioMs: audio[0]?.elapsedMs, firstTextMs: t[0]?.elapsedMs, lastTextMs: t.at(-1)?.elapsedMs,
    audioChunks: audio.length, rawTextEvents: t,
    primaryRejection: "JSON.parse: ordinary speech, not a JSON object",
    secondary: ["missing_RU", ...(text.split(/\s+/).length > 6 ? ["EN_over_six_words"] : [])] };
});
const compare = load(`${dir}/comparison.json`).results.map((r: any) => {
  const rows = events(`${r.variant}-${r.fixture}`);
  const direction = r.variant === "realtime-text" ? "wire_in" : "logical_in";
  const incoming = rows.filter(x => x.direction === direction);
  fullRaw.comparison.push({ variant: r.variant, fixture: r.fixture, events: incoming });
  const done = incoming.filter(x => x.event.type === "response.output_text.done").at(-1);
  const transcript = incoming.filter(x => x.event.type === "session.output_transcript.delta").map(x => x.event.delta).join("");
  const rawText = done?.event.text ?? transcript;
  let card: unknown = null; try { card = parseHintCard(rawText); } catch {}
  // Original paid parser produced 0. Replay the observed wrapper fix, do not
  // pretend these were actual UI cards. Clock comes from the SAME captured trace.
  const terminal = rows.filter(x => x.direction === "logical_in" && x.event.type === "response.done" &&
    x.event.response?.status === "completed").at(-1);
  let replayPacketEndToReadyMs: number | null = null;
  if (terminal && card) {
    const commitIndex = rows.findLastIndex(x => x.direction === "wire_out" &&
      x.event.type === "input_audio_buffer.commit" && x.elapsedMs <= terminal.elapsedMs);
    // Commit happens BEFORE sending silence-frame #50. Before commit there are
    // 49 silent frames after the last voiced packet, all from the same epoch.
    const packet = rows.slice(0, commitIndex).filter(x => x.direction === "logical_out" &&
      x.epoch === terminal.epoch && x.event.type === "session.input_audio.append").at(-50);
    if (packet) replayPacketEndToReadyMs = terminal.elapsedMs - packet.elapsedMs;
  }
  const start = rows.find(x => x.direction === "wire_out" && x.event.type === "session.update") ??
    rows.find(x => x.direction === "logical_out" && x.event.type === "session.start");
  return { variant: r.variant, fixture: r.fixture, rawText, cardAfterFinalNormalizer: card,
    actualCardsInOriginalComparison: r.cards.length, replayPacketEndToReadyMs,
    promptHash: hash(start?.event.session.instructions ?? ""), rawTextDoneEvent: done ?? null,
    qualityAtComparison: r.variant !== "realtime-text" ? "no_card" :
      [1, 8].includes(r.fixture) ? "wrong_owner_guest_role" : "leads_to_goal_engineering_review" };
});
const finalRun = load(`${dir}/final-nine-results.json`);
if (finalRun.results.length !== 9 || finalRun.results.some((r: any) => r.cards.length !== 1 || r.errors.length))
  throw Error("FINAL_NINE_NOT_GREEN");
if (!process.argv.includes("--quality-reviewed")) throw Error("ENGINEERING_QUALITY_REVIEW_REQUIRED");
const quality = [
  "Проверить свой адрес, не требовать его от гостя",
  "Уточнить спорное написание, не подтвердить догадку",
  "Узнать время приезда после цены",
  "Назвать подтверждённые тип/марку, не утверждать вероятный год",
  "Узнать цену до согласия на отправку",
  "Уточнить включение всех сборов",
  "Уточнить полную цену",
  "Проверить свой неизвестный адрес",
  "Узнать цену после времени приезда",
];
const final = finalRun.results.map((r: any) => {
  const rows = events(`final-${r.fixture}`), incoming = rows.filter(x => x.direction === "wire_in");
  fullRaw.final.push({ fixture: r.fixture, events: incoming });
  const done = incoming.filter(x => x.event.type === "response.output_text.done").at(-1);
  const start = incoming.find(x => x.event.type === "session.updated");
  const card = r.cards[0];
  if (r.fixture === 4 && /2026/.test(card.en)) throw Error("UNVERIFIED_YEAR_ASSERTED");
  return { fixture: r.fixture, source: hintFixtures[r.fixture - 1].call, guest: r.guest,
    rawText: done?.event.text, en: card.en, translation: card.translation,
    words: card.en.trim().split(/\s+/).length, readyMs: card.speechEndToReadyMs, model: card.model,
    phoneLatencyMs: null, promptHash: hash(start?.event.session.instructions ?? ""),
    quality: quality[r.fixture - 1], qualityAuthority: "engineering_review_not_owner_acceptance",
    rawTextDoneEvent: done, actualUiFrame: card };
});
for (let i = 1; i <= 9; i++) fullRaw.intermediate.push({ fixture: i, events: events(`fixed-${i}`)
  .filter(x => x.direction === "wire_in") });
const state = load("generated-artifacts/livehint/server-state.json");
const percentile = (a: number[], p: number) => [...a].sort((x, y) => x - y)[Math.ceil(a.length * p) - 1];
const delays = final.map((r: any) => r.readyMs);
const data = { scope: "synthetic_voice_not_original_calls_not_iPhone",
  historicalRawAvailability: "original uninstrumented 0/6 raw was not retained; baseline is an explicit reproduction",
  audioStorage: "No input/output audio stored; raw output-audio chunks represented by size/SHA256",
  clockBasis: "same harness monotonic clock; last voiced 20ms input packet to validated completed card",
  baseline, comparison: compare, final,
  stats: { validFinal: final.length, p50Ms: percentile(delays, .5), p95Ms: percentile(delays, .95),
    minMs: Math.min(...delays), maxMs: Math.max(...delays) },
  budget: { totalCeilingMicroUsd: 20e6, priorProtectedCarryMicroUsd: 4.5e6,
    upperChargedMicroUsd: state.chargedMicroUsd, thisRequestUpperMicroUsd: state.chargedMicroUsd - 4.5e6,
    remainingMicroUsd: 20e6 - state.chargedMicroUsd,
    unknownHeldMicroUsd: state.attempts.filter((a: any) => state.receipts[a.id]?.usage == null)
      .reduce((s: number, a: any) => s + a.heldMicroUsd, 0),
    nativeReconciliation: load(`${dir}/reconciliation.json`) } };
writeFileSync("docs/livehint-diagnosis-data.json", JSON.stringify(data, null, 2));
const esc = (s: string) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
const html = `<!doctype html><html lang="ru"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>LiveHint — сырые ответы и сравнение</title><style>body{font:17px/1.55 system-ui;max-width:1100px;margin:30px auto;padding:0 18px;color:#17212b}
table{border-collapse:collapse;width:100%}td,th{border:1px solid #ccd4dd;padding:9px;text-align:left}pre{white-space:pre-wrap;overflow-wrap:anywhere;font:13px/1.5 monospace;background:#f1f4f7;padding:12px}
summary{cursor:pointer;font-weight:650;padding:12px;background:#e8eef6;margin-top:12px}h2{margin-top:35px}</style>
<h1>LiveHint: результат диагностики</h1><p>Синтетический голос, реальные платные API. Не исходные записи звонков и не замер экрана iPhone.</p>
<p>Победитель: <strong>gpt-realtime-2.1, text-only</strong>. Финальный прогон ${final.length}/9; p50 ${data.stats.p50Ms}мс, p95 ${data.stats.p95Ms}мс.</p>
<table><tr><th>№</th><th>EN / RU</th><th>Готовность</th></tr>${final.map((r: any) =>
  `<tr><td>${r.fixture}</td><td>${esc(r.en)}<br>${esc(r.translation)}</td><td>${r.readyMs}мс</td></tr>`).join("")}</table>
<h2>Шесть исходных ошибок — воспроизведение</h2>${baseline.map((r: any) =>
  `<details><summary>№${r.fixture}: ${esc(r.rawText)}</summary><pre>${esc(JSON.stringify(r, null, 2))}</pre></details>`).join("")}
<h2>Полные входящие события API</h2><p>Текст сохранён без исправлений; аудиобайты не хранятся — только размер и hash каждого чанка.
Синтетические локальные close-события не выдаются за квитанции провайдера.</p>
${Object.entries(fullRaw).map(([name, rows]) => `<details><summary>${name}</summary><pre>${esc(JSON.stringify(rows, null, 2))}</pre></details>`).join("")}
<h2>Метрики и бюджет</h2><pre>${esc(JSON.stringify({ ...data, baseline: undefined, comparison: undefined, final: undefined }, null, 2))}</pre></html>`;
writeFileSync("generated-artifacts/livehint/diagnosis/livehint-report.html", html);
console.log(JSON.stringify({ stats: data.stats, budget: data.budget, htmlBytes: Buffer.byteLength(html) }));
