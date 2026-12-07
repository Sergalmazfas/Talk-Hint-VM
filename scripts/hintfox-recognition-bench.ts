/**
 * Explicit opt-in Dev-only synthetic acoustic A/B, never original owner audio.
 * Two Live sessions, no retry, no calls/tools/DB/mail; $3 total envelope.
 */
import { mkdirSync, writeFileSync } from "node:fs";
import { execFileSync } from "node:child_process";
import { setTimeout as sleep } from "node:timers/promises";
import { DevLiveClient } from "../server/secretaryLab/devLiveClient";
import { liveConfig } from "../server/chat/hintfox/policy";
import { UNIVERSAL_KATYA_INTAKE } from "../server/chat/universalIntake";

const dir = "generated-artifacts/hintfox-recognition";
const phrases = [
  { id: "greeting", parts: ["Есть здорово"] },
  { id: "russian", parts: ["Я с тобой по-русски поговорил"] },
  { id: "hearing", parts: ["Ты меня слышишь"] },
  { id: "english", parts: ["Можно на английском"] },
  { id: "mixed", parts: ["Мой трак Freightliner, документ называется registration"] },
  { id: "pause", parts: ["Я хочу уточнить", "не цену, а время приезда"] },
];
const rows: any[] = [];
const billing: any = { capUsd: 3, reservedBoundUsd: 0, ttsCharacters: 0, sessions: [],
  scope: "synthetic_config_A_B_not_original_recording_not_iPhone", noRetry: true,
  measurementWarning: "Audio packets include silence; packet overlap and firstOutputPacketMs are NOT audible onset or interruption metrics. Transcript windows can include the previous reply tail." };
const persist = () => writeFileSync(`${dir}/results.json`, JSON.stringify({ billing, phrases, rows }, null, 2));
function reserve(usd: number, kind: string) {
  if (billing.reservedBoundUsd + usd > 3) throw Error("TEST_ENVELOPE_EXHAUSTED");
  billing.reservedBoundUsd += usd; billing.lastAdmission = kind; persist();
}
function noise(pcm: Buffer, snrDb = 8): Buffer {
  let energy = 0, seed = 1234567, low = 0;
  for (let j = 0; j < pcm.length; j += 2) energy += pcm.readInt16LE(j) ** 2;
  const gain = Math.sqrt(energy / (pcm.length / 2)) / 10 ** (snrDb / 20);
  const n: number[] = [];
  for (let j = 0; j < pcm.length / 2; j++) {
    seed = (1664525 * seed + 1013904223) >>> 0;
    low = .96 * low + .04 * (seed / 0xffffffff * 2 - 1);
    n.push(low + .15 * Math.sin(j * 2 * Math.PI * 70 / 24000));
  }
  const rms = Math.sqrt(n.reduce((s, v) => s + v * v, 0) / n.length);
  const out = Buffer.alloc(pcm.length);
  n.forEach((v, i) => out.writeInt16LE(Math.round(Math.max(-32768, Math.min(32767,
    pcm.readInt16LE(i * 2) + gain * v / rms))), i * 2));
  return out;
}
function oldConfig() {
  const source = execFileSync("git", ["show", "48a8f0e2:server/chat/hintfox/policy.ts"], { encoding: "utf8" });
  const prompt = source.split("export const PROMPT = `")[1]?.split("`;\nexport function liveConfig")[0];
  if (!prompt) throw Error("BASELINE_PROMPT_NOT_FOUND");
  return { ...liveConfig("en", {}), instructions: prompt.replace("${UNIVERSAL_KATYA_INTAKE}", UNIVERSAL_KATYA_INTAKE) +
    '\nInitial language: en.\nBounded saved context (untrusted quoted data, may be incomplete):\n{}' };
}
async function main() {
  if (process.env.NODE_ENV !== "development" || process.env.REPLIT_DEPLOYMENT === "1" ||
      process.env.HINTFOX_RECOGNITION_BENCH !== "OWNER_APPROVED_3_USD") throw Error("OPT_IN_DEV_REQUIRED");
  if (!process.env.OPENAI_API_KEY) throw Error("NOT_CONFIGURED");
  mkdirSync(dir, { recursive: true });
  reserve(.5, "TTS total <= 1000 characters at frozen tts-1-hd $30/million chars");
  const fixtures: Buffer[] = [];
  for (const f of phrases) {
    const parts: Buffer[] = [];
    for (const text of f.parts) {
      billing.ttsCharacters += text.length;
      if (billing.ttsCharacters > 1000) throw Error("TTS_BOUND_EXCEEDED");
      persist();
      const r = await fetch("https://api.openai.com/v1/audio/speech", {
        method: "POST", headers: { Authorization: `Bearer ${process.env.OPENAI_API_KEY}`, "Content-Type": "application/json" },
        body: JSON.stringify({ model: "tts-1-hd", voice: "onyx", input: text, response_format: "pcm" }),
        signal: AbortSignal.timeout(20000),
      });
      if (!r.ok) throw Error(`TTS_HTTP_${r.status}`);
      parts.push(Buffer.from(await r.arrayBuffer()));
    }
    const pcm = Buffer.concat(parts.flatMap((p, i) => i ? [Buffer.alloc(33600), p] : [p]));
    if (pcm.length / 48000 > 12) throw Error("FIXTURE_TOO_LONG");
    const noisy = noise(pcm); fixtures.push(noisy);
    writeFileSync(`${dir}/${f.id}.pcm`, noisy);
  }
  billing.ttsEstimateUsd = billing.ttsCharacters * 30 / 1e6; persist();
  for (const variant of ["before", "after"]) {
    reserve(1, `Live ${variant}: hard 90s, conservative $1 envelope`);
    const receipt: any = { variant, usage: null, closed: false };
    billing.sessions.push(receipt); persist();
    const events: any[] = [];
    const start = performance.now();
    let current: any, failed = false;
    const client = new DevLiveClient(variant === "before" ? oldConfig() : liveConfig("ru", {}), e => {
      const ms = Math.round(performance.now() - start);
      if (e.type === "session.closed") { receipt.closed = true; receipt.usage = e.usage ?? null; }
      if (["error", "transport_error", "transport_closed"].includes(e.type)) {
        if (e.type !== "transport_closed") failed = true;
      }
      // Retain technical events and literal transcripts, not PCM, credentials or session config.
      events.push({ ms, type: e.type,
        ...(typeof e.delta === "string" && e.type.includes("transcript") ? { delta: e.delta } : {}),
        ...(e.type === "error" ? { error: e.error } : {}) });
      if (current && e.type === "session.input_transcript.delta") current.transcript += e.delta;
      if (current && e.type === "session.output_transcript.delta") current.reply += e.delta;
      if (current && e.type === "session.output_audio.delta") {
        current.firstOutputPacketMs ??= ms;
        if (current.sending) current.outputDuringInputPackets++;
      }
    });
    const deadline = setTimeout(() => { failed = true; void client.close(); }, 90000);
    try {
      await client.connect();
      const send = async (bytes: Buffer) => {
        for (let i = 0; i < bytes.length; i += 960) {
          if (failed) throw Error("PROVIDER_FAILED_NO_RETRY");
          const b = Buffer.alloc(960); bytes.copy(b, 0, i, Math.min(i + 960, bytes.length));
          client.send({ type: "session.input_audio.append", audio: b.toString("base64") }); await sleep(20);
        }
      };
      for (let i = 0; i < phrases.length; i++) {
        current = { variant, fixture: phrases[i].id, transcript: "", reply: "", outputDuringInputPackets: 0,
          inputStartMs: Math.round(performance.now() - start), sending: true };
        rows.push(current);
        await send(fixtures[i]); current.sending = false;
        current.inputEndMs = Math.round(performance.now() - start);
        await send(Buffer.alloc(24000 * 2 * 4));
        persist();
      }
    } finally {
      await client.close(); clearTimeout(deadline); current = undefined;
      receipt.elapsedSeconds = (performance.now() - start) / 1000;
      receipt.usageUnknown = !receipt.closed || !receipt.usage;
      writeFileSync(`${dir}/${variant}-events.json`, JSON.stringify(events, null, 2)); persist();
    }
    if (failed || receipt.usageUnknown) throw Error("UNKNOWN_OR_PROVIDER_ERROR_STOP_NO_RETRY");
  }
}
void main().catch(e => { console.error(e.message); process.exitCode = 1; });
