/**
 * Owner-approved $1 Dev prompt smoke: one conversation, synthetic audio only.
 * No DB, phone calls, history writes, retries, model/voice changes or recording.
 */
import { existsSync, mkdirSync, writeFileSync } from "node:fs";
import { setTimeout as sleep } from "node:timers/promises";
import { DevLiveClient } from "../server/secretaryLab/devLiveClient";
import { liveConfig, RATE_MICRO_MINUTE, voiced } from "../server/chat/hintfox/policy";

const dir = "generated-artifacts/hintfox-short-prompt";
const turns = [
  { id: "hello", text: "Привет, как тебя зовут?" },
  { id: "conversation", text: "Помоги коротко спросить оператора, почему не работает мобильный интернет, хотя звонки проходят." },
  { id: "phone", text: "Мой номер: два ноль два, пять пять пять, ноль один четыре семь. Повтори номер один раз целиком." },
];
const result: any = {
  scope: "synthetic_native_live_not_iPhone_not_original_recording",
  capMicroUsd: 1_000_000, heldMicroUsd: 0, costMicroUsd: 0, unknown: false,
  rates: { ttsMicroPerCharacter: 30, liveMicroPerMinute: RATE_MICRO_MINUTE },
  warning: "Input PCM end to received voiced output; not device playback latency or an acoustic echo test.",
  turns: [], events: [],
};
const persist = () => writeFileSync(`${dir}/results.json`, JSON.stringify(result, null, 2));
const reserve = (micro: number) => {
  if (result.costMicroUsd + result.heldMicroUsd + micro > result.capMicroUsd) throw Error("BUDGET_EXHAUSTED");
  result.heldMicroUsd += micro; persist();
};
async function main() {
  if (process.env.NODE_ENV !== "development" || process.env.REPLIT_DEPLOYMENT === "1" ||
      process.env.HINTFOX_SHORT_PROMPT_SMOKE !== "OWNER_APPROVED_1_USD") throw Error("DEV_OPT_IN_REQUIRED");
  if (!process.env.OPENAI_API_KEY) throw Error("NOT_CONFIGURED");
  if (existsSync(`${dir}/results.json`)) throw Error("EXISTING_RUN_NO_IMPLICIT_RETRY");
  mkdirSync(dir, { recursive: true }); persist();
  const fixtures: Buffer[] = [];
  for (const turn of turns) {
    const cost = turn.text.length * 30;
    reserve(cost);
    result.unknown = true; persist();
    const response = await fetch("https://api.openai.com/v1/audio/speech", {
      method: "POST", headers: { Authorization: `Bearer ${process.env.OPENAI_API_KEY}`, "Content-Type": "application/json" },
      body: JSON.stringify({ model: "tts-1-hd", voice: "onyx", input: turn.text, response_format: "pcm" }),
      signal: AbortSignal.timeout(20000),
    });
    if (!response.ok) throw Error(`TTS_HTTP_${response.status}_STOP_NO_RETRY`);
    const bytes = Buffer.from(await response.arrayBuffer());
    result.costMicroUsd += cost; result.heldMicroUsd -= cost;
    result.unknown = false; persist();
    if (!bytes.length || bytes.length % 2 || bytes.length > 48000 * 15) throw Error("TTS_PCM_BOUND");
    fixtures.push(bytes); // Memory only: no input or output audio files.
  }
  reserve(900_000); // Conservative session envelope, NOT actual usage/cost.
  result.unknown = true; persist();
  let current: any, failed = false, closing = false, outputBytes = 0;
  const started = performance.now();
  const now = () => Math.round(performance.now() - started);
  const client = new DevLiveClient(liveConfig({}), e => {
    const ms = now();
    result.events.push({ ms, type: e.type,
      ...(e.type.includes("transcript") && typeof e.delta === "string" ? { text: e.delta } : {}) });
    if (e.type === "session.closed") {
      result.receipt = e.usage ?? null;
      const seconds = e.usage?.seconds;
      if (typeof seconds === "number" && Number.isFinite(seconds) && seconds >= 0) {
        result.liveCostMicroUsd = Math.ceil(seconds * RATE_MICRO_MINUTE / 60);
        result.costMicroUsd += result.liveCostMicroUsd; result.heldMicroUsd -= 900_000;
        result.unknown = false;
      }
    }
    if (e.type === "error" || e.type === "transport_error" || (e.type === "transport_closed" && !closing))
      failed = true;
    if (e.type === "session.output_audio.delta") {
      const bytes = Buffer.from(e.delta, "base64"); outputBytes += bytes.length;
      if (outputBytes > 48000 * 240) { failed = true; void client.close(); }
      if (current && voiced(bytes)) {
        current.firstVoiceMs ??= ms; current.lastVoiceMs = ms;
      }
    }
    if (current && e.type === "session.input_transcript.delta") current.heard += e.delta;
    if (current && e.type === "session.output_transcript.delta") {
      current.reply += e.delta; current.lastTextMs = ms;
    }
  });
  const hardStop = setTimeout(() => { failed = true; closing = true; void client.close(); }, 90000);
  const sendFrame = async (frame: Buffer) => {
    if (failed) throw Error("LIVE_FAILED_STOP_NO_RETRY");
    client.send({ type: "session.input_audio.append", audio: frame.toString("base64") });
    await sleep(20);
  };
  try {
    await client.connect(); result.readyMs = now();
    for (let t = 0; t < turns.length; t++) {
      current = { id: turns[t].id, input: turns[t].text, heard: "", reply: "", inputStartMs: now() };
      result.turns.push(current);
      const bytes = fixtures[t];
      for (let at = 0; at < bytes.length; at += 960) {
        const frame = Buffer.alloc(960); bytes.copy(frame, 0, at, Math.min(at + 960, bytes.length));
        const sentAt = now();
        if (voiced(frame)) current.inputSpeechEndMs = sentAt + 20;
        await sendFrame(frame);
      }
      current.inputEndMs = now();
      while (now() - current.inputEndMs < 18000) {
        await sendFrame(Buffer.alloc(960));
        if (current.firstVoiceMs !== undefined && current.reply.trim() &&
            now() - Math.max(current.lastVoiceMs ?? 0, current.lastTextMs ?? 0) > 1800) break;
      }
      current.delayToReceivedVoiceMs = current.firstVoiceMs === undefined ? null :
        current.firstVoiceMs - current.inputSpeechEndMs;
      current.answeredBeforeSpeechEnd = current.delayToReceivedVoiceMs !== null && current.delayToReceivedVoiceMs < 0;
      current.missingReply = !current.reply.trim(); persist();
    }
  } finally {
    closing = true; result.closeConfirmed = await client.close();
    clearTimeout(hardStop); persist();
  }
  if (failed || result.unknown || result.costMicroUsd > result.capMicroUsd)
    throw Error("FAILED_OR_UNKNOWN_STOP_NO_RETRY");
  console.log(JSON.stringify({ costMicroUsd: result.costMicroUsd, unknown: result.unknown, turns: result.turns }, null, 2));
}
void main().catch(e => { console.error(e.message); process.exitCode = 1; });
