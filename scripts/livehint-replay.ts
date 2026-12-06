/**
 * ONE explicitly owner-approved Dev run. Original call recordings DO NOT EXIST
 * (read-only Twilio inventory returned 0/0). This is SYNTHETIC AUDIO reconstructed
 * from selected saved Guest text, NOT a replay, STT accuracy test or iPhone latency.
 * No audio written to disk. Shared durable $20 ceiling includes TTS holds.
 */
import { mkdirSync, openSync, writeFileSync, closeSync, readFileSync, copyFileSync } from "node:fs";
import { performance } from "node:perf_hooks";
import { LiveHintStore } from "../server/liveHint/store";
import { LiveHintSession } from "../server/liveHint/session";
import { liveHintDev, TURN_HOLD } from "../server/liveHint/policy";

const root = "generated-artifacts/livehint";
const fixtures = [
  { call: "373bd01f", guest: "You're in Chicago? Okay. If you want, what's the address then I could give you an idea on how much it would be?",
    owner: "The owner is correcting the place name; do not confirm the guest's guessed road name.",
    goal: "Urgent damage-free truck unlocking. Learn the total price and arrival time. No booking." },
  { call: "373bd01f", guest: "Is it m a... how you spell it? M a n n h e i m",
    owner: "Owner disputes Mannheim. Exact current road spelling is not verified.",
    goal: "Learn total price and arrival time; clarify the disputed address without inventing it." },
  { call: "373bd01f", guest: "You'd be looking at probably about three fifty.",
    owner: "Owner has not accepted any price or booked service.",
    goal: "Learn total price and arrival time before deciding." },
  { call: "751a3bfc", guest: "What kind of truck you have?",
    owner: "Owner said semi truck, Freightliner, probably 2026. Year is uncertain.",
    goal: "Truck door locked; keys inside. Learn price and arrival time." },
  { call: "751a3bfc", guest: "Okay. I'm sending my technician right now. He can be there in about twenty five, thirty minutes.",
    owner: "Owner has not agreed to an unknown price.",
    goal: "Learn the complete price before making a commitment." },
  { call: "751a3bfc", guest: "The price is one eighty five.",
    owner: "Owner has heard arrival estimate twenty five to thirty minutes. Currency was not stated.",
    goal: "Confirm total including all fees; no unsupported currency or booking." },
];
const sleep = (ms: number) => new Promise(resolve => setTimeout(resolve, ms));
function ulaw(sample: number) {
  const sign = sample < 0 ? 128 : 0;
  let n = Math.min(32635, Math.abs(sample)) + 132, exponent = 7;
  for (let mask = 0x4000; exponent > 0 && !(n & mask); mask >>= 1) exponent--;
  return (~(sign | (exponent << 4) | ((n >> (exponent + 3)) & 15))) & 255;
}
function toMulaw(pcm: Buffer) {
  const result = Buffer.alloc(Math.floor(pcm.length / 6));
  for (let i = 0; i < result.length; i++)
    result[i] = ulaw(Math.round((pcm.readInt16LE(i * 6) + pcm.readInt16LE(i * 6 + 2) + pcm.readInt16LE(i * 6 + 4)) / 3));
  return result;
}
async function main() {
  if (!liveHintDev() || !process.argv.includes("--owner-approved-20")) throw Error("EXPLICIT_DEV_PERMISSION_REQUIRED");
  mkdirSync(root, { recursive: true });
  let lockPath = `${root}/paid-run.lock`;
  if (process.argv.includes("--resume-before-network-only")) {
    const old = JSON.parse(readFileSync(`${root}/synthetic-results.json`, "utf8"));
    if (old.ceilingChargedMicroUsd !== 0 || old.results.length !== 1 ||
      !old.results[0].reason.includes("ai_crew_runtime_state_environment_check")) throw Error("PAID_RETRY_FORBIDDEN");
    copyFileSync(`${root}/synthetic-results.json`, `${root}/pre-network-storage-failure.json`);
    lockPath = `${root}/paid-run-after-storage-fix.lock`;
  }
  const lock = openSync(lockPath, "wx", 0o600);
  writeFileSync(lock, "ONE RUN; do not remove/reset to retry"); closeSync(lock);
  const store = new LiveHintStore();
  const results: any[] = [];
  let holdCount = 0;
  const runId = `livehint-synthetic-${Date.now()}`;
  const persist = () => writeFileSync(`${root}/synthetic-results.json`, JSON.stringify({
    scope: "synthetic_voice_from_saved_guest_text_NOT_original_recordings_NOT_iPhone",
    model: "gpt-live-1.1", originalsAvailable: false, providerChanged: false,
    ceilingChargedMicroUsd: holdCount * TURN_HOLD, seriesLimitUsd: 20, results,
  }, null, 2));
  try {
    await store.hold(`${runId}-tts-envelope`); holdCount++; persist();
    let ttsCharacters = 0;
    for (let i = 0; i < fixtures.length; i++) {
      const f = fixtures[i];
      const tts = await fetch("https://api.openai.com/v1/audio/speech", {
        method: "POST", headers: { Authorization: `Bearer ${process.env.OPENAI_API_KEY}`, "Content-Type": "application/json" },
        body: JSON.stringify({ model: "tts-1-hd", voice: "onyx", input: f.guest, response_format: "pcm" }),
        signal: AbortSignal.timeout(25_000),
      });
      if (!tts.ok) throw Error(`TTS_HTTP_${tts.status}`);
      ttsCharacters += f.guest.length;
      const audio = toMulaw(Buffer.from(await tts.arrayBuffer()));
      if (audio.length > 15 * 8000) throw Error("FIXTURE_TOO_LONG");
      const row: any = { sourceCall: f.call, guest: f.guest, contextBasis: "reconstructed_not_original_request",
        suggestions: [], errors: [], actualPhoneLatencyMs: null, audioSeconds: audio.length / 8000 };
      results.push(row); persist();
      let inputEnd: number | null = null;
      const session = new LiveHintSession(`CA${String(i).padStart(32, "0")}`, {
        hold: async id => { await store.hold(id); holdCount++; persist(); },
        receipt: (id, usage, reason) => store.receipt(id, usage, reason),
        context: () => JSON.stringify({ goal: f.goal, actualOwnerContext: f.owner, priorHints: [] }),
        emit: frame => {
          if (frame.type === "suggestion") row.suggestions.push({ ...frame,
            pacedInputBufferEndToCardMs: inputEnd === null ? null : Math.round(performance.now() - inputEnd) });
          if (frame.type === "hint_provider_error") row.errors.push(frame.code);
        },
      });
      try {
        for (let offset = 0; offset < audio.length; offset += 160) {
          const frame = Buffer.alloc(160, 255); audio.copy(frame, 0, offset, Math.min(audio.length, offset + 160));
          session.append(frame); await sleep(20);
          if (row.errors.length) break;
        }
        inputEnd = performance.now();
        // Continuous digital silence drives the same energy gate while waiting for full validated JSON.
        for (let j = 0; j < 450 && !row.suggestions.length && !row.errors.length; j++) {
          session.append(Buffer.alloc(160, 255)); await sleep(20);
        }
      } finally {
        session.stop(); await sleep(200);
        row.events = session.events; persist();
      }
      if (row.errors.length) break; // never silently rerun a failing paid protocol attempt
    }
    await store.receipt(`${runId}-tts-envelope`, { model: "tts-1-hd", characters: ttsCharacters,
      tariffUsdPerMillionCharacters: 30, estimatedUsd: ttsCharacters * 30 / 1_000_000 }, "synthetic_tts_completed");
  } catch (e) {
    results.push({ stopped: true, reason: e instanceof Error ? e.message : "UNKNOWN" }); persist();
  } finally { /* No audio persisted; durable holds and receipts remain on the Dev server. */ }
  console.log(JSON.stringify({ file: `${root}/synthetic-results.json`, fixtures: results.length,
    cards: results.reduce((n, r) => n + (r.suggestions?.length ?? 0), 0),
    ceilingChargedUsd: holdCount * TURN_HOLD / 1_000_000, originalReplayPerformed: false, iPhoneVerified: false }));
}
void main();
