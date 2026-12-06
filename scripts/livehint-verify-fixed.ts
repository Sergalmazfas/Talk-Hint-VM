/** Final paid verification of the selected implementation, not the old parser.
 * Fresh synthetic TTS; same nine texts and voice, NOT bit-identical to the A/B run.
 */
import { mkdirSync, openSync, closeSync, writeFileSync } from "node:fs";
import { performance } from "node:perf_hooks";
import { hintFixtures, toMulaw } from "./livehint-fixtures";
import { LiveHintSession } from "../server/liveHint/session";
import { LiveHintStore } from "../server/liveHint/store";
import { RealtimeHintTransport } from "../server/liveHint/realtimeTransport";
import { liveHintDev, config, BOUNDED_TEXT_TEST_HOLD } from "../server/liveHint/policy";
import { traceWriter } from "./livehint-diagnose";
const sleep = (ms: number) => new Promise(r => setTimeout(r, ms));
async function main() {
  if (!liveHintDev() || !process.argv.includes("--owner-approved-remaining-15.50")) throw Error("DEV_PERMISSION_REQUIRED");
  const dir = "generated-artifacts/livehint/diagnosis"; mkdirSync(dir, { recursive: true });
  const control = process.argv.includes("--control-fixture-5");
  const finalNine = process.argv.includes("--final-nine-bounded-text");
  // Documented input audio 10 tokens/sec, use a TENFOLD (100/sec) bound.
  // <=6000 UTF8 instruction bytes (therefore <=6000 text tokens) + 30s audio
  // +350 max output tokens +$0.02 overhead:
  // 6000*$4/M +3000*$32/M +350*$24/M +.02 = $0.1484 < $0.15.
  // No STT/tools/second response; ordinary call holds remain $0.50.
  const bound = 6000 * 4 / 1e6 + 3000 * 32 / 1e6 + 350 * 24 / 1e6 + .02;
  if (finalNine && bound * 1e6 > BOUNDED_TEXT_TEST_HOLD) throw Error("PRICE_BOUND_INVALID");
  const phase = finalNine ? "final-nine" : control ? "final-control" : "fixed-run";
  const lock = openSync(`${dir}/${phase}.lock`, "wx", 0o600); closeSync(lock);
  const store = new LiveHintStore(), run = `${phase}-${Date.now()}`, results: any[] = [];
  await store.hold(`${run}-tts-envelope`);
  let characters = 0;
  try {
    for (let i = 0; i < hintFixtures.length; i++) {
      if (control && i !== 4) continue;
      const f = hintFixtures[i];
      const context = () => JSON.stringify({ goal: f.goal, actualOwnerContext: f.owner, priorHints: [] });
      if (finalNine && Buffer.byteLength(config(context()).instructions, "utf8") > 6000)
        throw Error("TEXT_TEST_CONTEXT_BOUND_EXCEEDED");
      const speech = await fetch("https://api.openai.com/v1/audio/speech", {
        method: "POST", headers: { Authorization: `Bearer ${process.env.OPENAI_API_KEY}`, "Content-Type": "application/json" },
        body: JSON.stringify({ model: "tts-1-hd", voice: "onyx", input: f.guest, response_format: "pcm" }),
        signal: AbortSignal.timeout(25_000),
      });
      if (!speech.ok) throw Error(`TTS_HTTP_${speech.status}`);
      const audio = toMulaw(Buffer.from(await speech.arrayBuffer())); characters += f.guest.length;
      const prefix = finalNine ? "final" : control ? "control" : "fixed";
      const start = performance.now(), trace = traceWriter(`${prefix}-${i + 1}`, start);
      const row: any = { fixture: i + 1, guest: f.guest, cards: [], errors: [], phoneLatencyMs: null };
      results.push(row);
      let speechEnd = 0;
      const session = new LiveHintSession(`CA${String(i).padStart(32, "0")}`, {
        context, hold: id => store.hold(id, finalNine ? BOUNDED_TEXT_TEST_HOLD : undefined),
        receipt: (id, usage, reason) => store.receipt(id, usage, reason),
        factory: (c, receive) => new RealtimeHintTransport(c.instructions, receive,
          (direction, e) => trace(`wire_${direction}`, e)),
        trace: (direction, e, epoch) => trace(`logical_${direction}`, e, epoch),
        emit: e => {
          trace("ui", e);
          if (e.type === "suggestion") row.cards.push({ ...e,
            speechEndToReadyMs: Math.round(performance.now() - speechEnd) });
          if (e.type === "hint_provider_error") row.errors.push(e.code);
        },
      });
      try {
        for (let offset = 0; offset < audio.length; offset += 160) {
          const b = Buffer.alloc(160, 255); audio.copy(b, 0, offset, Math.min(audio.length, offset + 160));
          let energy = 0;
          for (const v of b) { const u = ~v & 255; energy += (((((u & 15) << 3) + 132) << ((u >> 4) & 7)) - 132) ** 2; }
          if (Math.sqrt(energy / 160) > 700) speechEnd = performance.now();
          session.append(b); await sleep(20);
          if (row.errors.length) break;
        }
        for (let j = 0; j < 500 && !row.cards.length && !row.errors.length; j++) {
          session.append(Buffer.alloc(160, 255)); await sleep(20);
        }
      } finally { session.stop(); await sleep(300); row.audit = session.events; }
      writeFileSync(`${dir}/${finalNine ? "final-nine-results" : control ? "final-control" : "fixed-results"}.json`, JSON.stringify({ model: "gpt-realtime-2.1",
        scope: "synthetic_server_pipeline_not_iPhone", results }, null, 2));
      console.log("FIXED", i + 1, row.cards.map((c: any) => [c.en, c.translation, c.speechEndToReadyMs]), row.errors);
      if (row.errors.length) throw Error("FIXED_PROVIDER_ERROR_STOP_NO_RETRY");
    }
  } finally {
    await store.receipt(`${run}-tts-envelope`, { model: "tts-1-hd", characters,
      estimatedUsd: characters * 30 / 1e6 }, "tts_completed");
  }
}
void main().catch(e => { console.error(e.message); process.exitCode = 1; });
