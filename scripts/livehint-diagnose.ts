/**
 * First: reproduce baseline with RAW events, NO parser/prompt/endpoint fixes.
 * Audio stays in memory; raw audio event payloads represented by byte count+SHA256.
 * Process can await an explicit local continuation file after diagnostic inspection.
 */
import { mkdirSync, openSync, closeSync, writeFileSync, existsSync, appendFileSync, readFileSync } from "node:fs";
import { createHash } from "node:crypto";
import { performance } from "node:perf_hooks";
import { LiveTransport } from "../server/voice/liveTransport";
import { LiveHintSession } from "../server/liveHint/session";
import { LiveHintStore } from "../server/liveHint/store";
import { config, liveHintDev } from "../server/liveHint/policy";
import { hintFixtures, toMulaw } from "./livehint-fixtures";
const sleep = (ms: number) => new Promise(r => setTimeout(r, ms));
export const root = "generated-artifacts/livehint/diagnosis";
const store = new LiveHintStore();
export function traceWriter(name: string, started: number) {
  return (direction: string, raw: any, epoch = 1) => {
    const e = { ...raw };
    if (typeof e.delta === "string" && /audio\.delta$/.test(e.type)) {
      const bytes = Buffer.from(e.delta, "base64");
      e.delta = { audioBytes: bytes.length, sha256: createHash("sha256").update(bytes).digest("hex"),
        omitted: "audio_not_persisted" };
    }
    appendFileSync(`${root}/${name}.ndjson`, JSON.stringify({ elapsedMs: Math.round(performance.now() - started),
      at: new Date().toISOString(), direction, epoch, event: e }) + "\n", { mode: 0o600 });
  };
}
async function main() {
  if (!liveHintDev() || !process.argv.includes("--owner-approved-remaining-15.50")) throw Error("DEV_PERMISSION_REQUIRED");
  mkdirSync(root, { recursive: true });
  const lock = openSync(`${root}/run.lock`, "wx", 0o600); closeSync(lock);
  const run = `diagnose-${Date.now()}`;
  await store.hold(`${run}-tts-envelope`);
  const audio: Buffer[] = [];
  let characters = 0;
  for (const f of hintFixtures) {
    const r = await fetch("https://api.openai.com/v1/audio/speech", {
      method: "POST", headers: { Authorization: `Bearer ${process.env.OPENAI_API_KEY}`, "Content-Type": "application/json" },
      body: JSON.stringify({ model: "tts-1-hd", voice: "onyx", input: f.guest, response_format: "pcm" }),
      signal: AbortSignal.timeout(25_000),
    });
    if (!r.ok) throw Error(`TTS_HTTP_${r.status}`);
    audio.push(toMulaw(Buffer.from(await r.arrayBuffer()))); characters += f.guest.length;
  }
  await store.receipt(`${run}-tts-envelope`, { model: "tts-1-hd", characters,
    estimatedUsd: characters * 30 / 1e6 }, "tts_completed");
  const results: any[] = [];
  for (let i = 0; i < 6; i++) {
    const f = hintFixtures[i], started = performance.now(), trace = traceWriter(`baseline-${i + 1}`, started);
    const row: any = { fixture: i + 1, guest: f.guest, cards: [], audit: [] };
    results.push(row);
    const s = new LiveHintSession(`CA${String(i).padStart(32, "0")}`, {
      context: () => JSON.stringify({ goal: f.goal, actualOwnerContext: f.owner, priorHints: [] }),
      hold: id => store.hold(id), receipt: (id, usage, reason) => store.receipt(id, usage, reason),
      emit: e => { trace("ui", e); if (e.type === "suggestion") row.cards.push(e); },
      factory: (c, receive) => {
        // Exact instructions used by the failed PAID run (before its untested prompt edit).
        const original = { ...c, instructions: c.instructions
          .replace("structured-output call prompter", "a SILENT call prompter").replace("a a SILENT", "a SILENT")
          .replace("You MUST produce the JSON reply. The application discards your audio; do not suppress the structured response.\n", "") };
        trace("actual_config", { type: "session.start", session: original });
        return new LiveTransport(original, e => receive(e));
      }, trace,
    });
    try {
      for (let offset = 0; offset < audio[i].length; offset += 160) {
        const b = Buffer.alloc(160, 255); audio[i].copy(b, 0, offset, Math.min(audio[i].length, offset + 160));
        s.append(b); await sleep(20);
      }
      for (let j = 0; j < 450; j++) { s.append(Buffer.alloc(160, 255)); await sleep(20); }
    } finally { s.stop(); await sleep(250); row.audit = s.events; }
    writeFileSync(`${root}/baseline.json`, JSON.stringify(results, null, 2));
    console.log("BASELINE", i + 1, "cards", row.cards.length);
  }
  console.log("BASELINE_CAPTURED; awaiting local inspection/continuation; no additional network until continued");
  // Keep identical TTS buffers IN MEMORY for A/B; no saved or regenerated test audio.
  const deadline = Date.now() + 12 * 60_000;
  while (!existsSync(`${root}/continue.json`)) {
    if (Date.now() > deadline) throw Error("INSPECTION_TIMEOUT_NO_RETRY");
    await sleep(500);
  }
  const { runComparison } = await import("./livehint-compare");
  await runComparison(audio, run, JSON.parse(readFileSync(`${root}/continue.json`, "utf8")));
}
if (process.argv[1]?.endsWith("livehint-diagnose.ts")) void main().catch(e => { console.error(e.message); process.exitCode = 1; });
