/**
 * Owner-approved Dev bench only. Never imported by server/runtime.
 * $3 envelope: 18 Realtime admissions x $0.14 + Live total $0.25 + TTS $0.10 = $2.87.
 * No model selection, DB, calls, mail, migrations or audio from real users.
 */
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { setTimeout as sleep } from "node:timers/promises";
import WebSocket from "ws";
import { DevLiveClient } from "../server/secretaryLab/devLiveClient";
import { liveConfig } from "../server/chat/hintfox/policy";
import { addCabinNoise, completedAfterInput, firstVoicedSample, realtimeCost, speechEndEstimate, wordErrors } from "./hintfox-compare-metrics";

const dir = "generated-artifacts/hintfox-model-compare";
const oldDir = "generated-artifacts/hintfox-recognition";
const fixtures = [
  ["greeting", "Есть здорово"], ["russian", "Я с тобой по-русски поговорил"],
  ["hearing", "Ты меня слышишь"], ["english", "Можно на английском"],
  ["mixed", "Мой трак Freightliner, документ называется registration"],
  ["pause", "Я хочу уточнить не цену, а время приезда"],
  ["english_price", "What is the total price including tax?"],
  ["english_time", "Can you arrive tomorrow at nine thirty?"],
  ["mixed_address", "Мой адрес twelve Oak Street, квартира seven."],
];
const pauseRecheck = process.argv.includes("--recheck-pause");
const data: any = pauseRecheck ? JSON.parse(readFileSync(`${dir}/results.json`, "utf8")) : { scope: "synthetic_not_iPhone_not_original_owner_audio", capUsd: 3, reservedUsd: 0,
  ttsCharacters: 0, rows: [], variants: ["live", "near_field", "far_field"],
  latencyBoundary: "energy_estimated_speech_end_to_first_nonzero_PCM_received; server clock, not speaker playback",
  sttCaveat: "Live native caption vs Realtime parallel gpt-4o-transcribe; neither proves the voice model's internal hearing",
  tariffs: { livePerMinute: .05, ttsPerMillionCharacters: 30,
    rtTextIn: 4, rtTextCached: .4, rtTextOut: 24, rtAudioIn: 32, rtAudioCached: .4, rtAudioOut: 64,
    transcriptionPerMinuteEstimate: .006 } };
const save = () => writeFileSync(`${dir}/results.json`, JSON.stringify(data, null, 2));
function reserve(usd: number) {
  if (data.reservedUsd + usd > 3) throw Error("BUDGET_STOP");
  data.reservedUsd = Math.round((data.reservedUsd + usd) * 100) / 100; save();
}
async function run(variant: string, id: string, reference: string, pcm: Buffer) {
  if (variant !== "live") reserve(.14);
  const row: any = { variant, id, reference, inputSeconds: pcm.length / 48000,
    transcript: "", reply: "", firstSoundMs: null, speechEndMs: null, errors: [], receipts: [], events: [] };
  data.rows.push(row); save();
  const begin = performance.now();
  const now = () => performance.now() - begin;
  let closing = false, failed = false, outputLast = 0, responseCount = 0, completed = false;
  let live: DevLiveClient | undefined, ws: WebSocket | undefined, doneAt = 0;
  const transcripts = new Map<string, string>();
  function receive(e: any) {
    const ms = now();
    row.events.push({ ms: Math.round(ms), type: e.type,
      ...(typeof e.delta === "string" && /transcript/.test(e.type) ? { delta: e.delta } : {}),
      ...(typeof e.transcript === "string" ? { transcript: e.transcript, item: e.item_id } : {}),
      ...(e.type === "error" ? { error: e.error } : {}) });
    if (e.type === "session.closed") { row.liveUsage = e.usage; row.liveClosed = true; }
    if (e.type === "session.input_transcript.delta") row.transcript += e.delta;
    if (e.type === "conversation.item.input_audio_transcription.completed") {
      transcripts.set(e.item_id, e.transcript); row.transcript = [...transcripts.values()].join(" ");
      row.transcriptionUsage ??= []; row.transcriptionUsage.push(e.usage ?? null);
    }
    if (e.type === "conversation.item.input_audio_transcription.failed") row.errors.push("TRANSCRIPTION_FAILED");
    if (e.type === "session.output_transcript.delta" || e.type === "response.output_audio_transcript.delta") row.reply += e.delta;
    if (e.type === "session.output_audio.delta" || e.type === "response.output_audio.delta") {
      const sample = firstVoicedSample(Buffer.from(e.delta, "base64"));
      if (sample !== null) {
        row.firstSoundMs ??= ms + sample / 24; outputLast = ms;
        if (row.speechEndMs === null) row.outputBeforeInputFinished = true;
      }
    }
    if (e.type === "response.created") {
      completed = false;
      if (++responseCount > 2) { row.errors.push("RESPONSE_COUNT_BOUND"); failed = true; }
    }
    if (e.type === "response.done") {
      row.receipts.push({ id: e.response?.id, status: e.response?.status, usage: e.response?.usage });
      doneAt = ms; completed = completedAfterInput(e.response?.status, ms, row.inputSentEndMs);
    }
    if (e.type === "error" || e.type === "transport_error") {
      row.errors.push(e.error?.code ?? e.reason ?? "PROVIDER_ERROR"); failed = true;
    }
  }
  const instructions = liveConfig({}).instructions +
    "\nBench interaction: do not greet unprompted. After the caller speaks, answer in one short sentence.";
  const close = async () => {
    if (closing) return; closing = true;
    if (live) await live.close();
    if (ws) {
      const peer = ws;
      await new Promise<void>(resolve => {
        const timer = setTimeout(() => { peer.terminate(); resolve(); }, 1000);
        peer.once("close", () => { clearTimeout(timer); resolve(); }); peer.close();
      });
    }
  };
  const timer = setTimeout(() => { row.errors.push("WALL_TIMEOUT"); failed = true; void close(); }, 28000);
  try {
    if (variant === "live") {
      live = new DevLiveClient({ ...liveConfig({}), instructions }, receive); await live.connect();
    } else {
      ws = new WebSocket("wss://api.openai.com/v1/realtime?model=gpt-realtime-2.1",
        { headers: { Authorization: `Bearer ${process.env.OPENAI_API_KEY}` } });
      await new Promise<void>((resolve, reject) => {
        const startup = setTimeout(() => reject(Error("STARTUP_TIMEOUT")), 12000);
        ws!.on("open", () => ws!.send(JSON.stringify({ type: "session.update", session: {
          type: "realtime", model: "gpt-realtime-2.1", instructions, output_modalities: ["audio"],
          max_output_tokens: 256, tools: [],
          audio: { input: { format: { type: "audio/pcm", rate: 24000 },
            transcription: { model: "gpt-4o-transcribe" }, noise_reduction: { type: variant },
            turn_detection: { type: "semantic_vad", eagerness: "low", create_response: true, interrupt_response: true } },
          output: { format: { type: "audio/pcm", rate: 24000 }, voice: "marin" } },
        } })));
        ws!.on("message", raw => {
          const e = JSON.parse(raw.toString()); receive(e);
          if (e.type === "session.updated") {
            clearTimeout(startup); const a = e.session?.audio?.input;
            row.effectiveConfig = { model: e.session.model, audio: e.session.audio };
            if (e.session.model !== "gpt-realtime-2.1" || a?.noise_reduction?.type !== variant ||
                a?.turn_detection?.type !== "semantic_vad" || a.turn_detection.eagerness !== "low" ||
                a?.transcription?.language || a?.transcription?.prompt)
              reject(Error("CONFIGURATION_MISMATCH"));
            else resolve();
          }
          if (e.type === "error") { clearTimeout(startup); reject(Error("CONFIGURATION_REJECTED")); }
        });
        ws!.on("error", () => { clearTimeout(startup); failed = true; reject(Error("SOCKET_ERROR")); });
        ws!.on("close", () => { clearTimeout(startup); if (!closing) { failed = true; reject(Error("EARLY_CLOSE")); } });
        ws!.on("unexpected-response", (_req, res) => { res.resume(); clearTimeout(startup); reject(Error(`HTTP_${res.statusCode}`)); });
      });
    }
    const send = (b: Buffer) => {
      if (failed) throw Error("PROVIDER_STOP");
      if (live) live.send({ type: "session.input_audio.append", audio: b.toString("base64") });
      else ws!.send(JSON.stringify({ type: "input_audio_buffer.append", audio: b.toString("base64") }));
    };
    const endSample = speechEndEstimate(pcm);
    for (let i = 0; i < pcm.length; i += 960) {
      const b = Buffer.alloc(960); pcm.copy(b, 0, i, Math.min(pcm.length, i + 960));
      const sent = now(); send(b);
      if (endSample > i / 2 && endSample <= i / 2 + 480) row.speechEndMs = sent + (endSample - i / 2) / 24;
      await sleep(20);
    }
    row.inputSentEndMs = now();
    while (now() - row.inputSentEndMs < 11000) {
      send(Buffer.alloc(960)); await sleep(20);
      if (variant === "live" && row.firstSoundMs !== null && now() - outputLast > 900) break;
      if (variant !== "live" && completed && now() - doneAt > 700 && row.transcript) break;
    }
  } catch (e: any) { row.errors.push(e.message); }
  finally {
    await close(); clearTimeout(timer);
    row.elapsedSeconds = now() / 1000;
    row.wordErrors = wordErrors(reference, row.transcript);
    row.delayMs = row.firstSoundMs !== null && row.speechEndMs !== null ? row.firstSoundMs - row.speechEndMs : null;
    row.earlySound = row.delayMs !== null && row.delayMs < 0;
    row.responseCount = responseCount;
    if (variant === "live") {
      row.usageUnknown = !row.liveClosed || typeof row.liveUsage?.seconds !== "number";
      row.costUsd = row.usageUnknown ? null : row.liveUsage.seconds * .05 / 60;
    } else {
      const costs = row.receipts.map((r: any) => realtimeCost(r.usage));
      row.usageUnknown = !costs.length || costs.some((n: number | null) => n === null);
      row.costUsd = row.usageUnknown ? null : costs.reduce((a: number, b: number) => a + b, 0);
      row.transcriptionCostEstimateUsd = row.inputSeconds * .006 / 60;
    }
    save();
  }
  return row;
}
async function main() {
  if (process.env.NODE_ENV !== "development" || process.env.REPLIT_DEPLOYMENT === "1" ||
      process.env.HINTFOX_COMPARE !== "OWNER_APPROVED_3_USD") throw Error("OPT_IN_DEV_REQUIRED");
  if (!process.env.OPENAI_API_KEY) throw Error("NOT_CONFIGURED");
  mkdirSync(dir, { recursive: true });
  if (pauseRecheck) {
    if (data.pauseRecheck) throw Error("RECHECK_ALREADY_USED");
    // Preserve every original attempt and its spend; release only known unused envelopes.
    const occupied = data.rows.reduce((sum: number, r: any) => sum +
      (r.costUsd ?? .14) + (r.transcriptionCostEstimateUsd ?? 0) +
      (r.id === "pause" && r.variant !== "live" ? .14 : 0), 0) + (data.ttsEstimateUsd ?? .1);
    data.pauseRecheck = { originalReservedUsd: data.reservedUsd, occupiedConservativeUsd: occupied,
      reason: "cancelled first-part response prematurely ended initial pause measurements; all attempts retained" };
    data.reservedUsd = Math.ceil(occupied * 100) / 100;
    for (const row of data.rows)
      if (row.id === "pause" && row.variant !== "live")
        row.excludedFromMetricsReason = "harness_closed_on_cancelled_first_part_not_model_result";
    save();
    for (const variant of ["near_field", "far_field"])
      await run(variant, "pause", fixtures[5][1], readFileSync(`${oldDir}/pause.pcm`));
    return;
  }
  reserve(.1); reserve(.25);
  const audio = fixtures.map(([id], i) => i < 6 ? readFileSync(`${oldDir}/${id}.pcm`) : null);
  for (let i = 6; i < fixtures.length; i++) {
    const text = fixtures[i][1]; data.ttsCharacters += text.length;
    if (data.ttsCharacters > 1000) throw Error("TTS_BOUND");
    save();
    const r = await fetch("https://api.openai.com/v1/audio/speech", { method: "POST",
      headers: { Authorization: `Bearer ${process.env.OPENAI_API_KEY}`, "Content-Type": "application/json" },
      body: JSON.stringify({ model: "tts-1-hd", voice: "onyx", input: text, response_format: "pcm" }),
      signal: AbortSignal.timeout(20000) });
    if (!r.ok) throw Error(`TTS_HTTP_${r.status}`);
    audio[i] = addCabinNoise(Buffer.from(await r.arrayBuffer()));
    writeFileSync(`${dir}/${fixtures[i][0]}.pcm`, audio[i]!);
  }
  if (audio.some(b => !b || b.length > 48000 * 10)) throw Error("AUDIO_BOUND");
  await Promise.all(data.variants.map(async (v: string) => {
    for (let i = 0; i < fixtures.length; i++) {
      const r = await run(v, fixtures[i][0], fixtures[i][1], audio[i]!);
      console.log(v, r.id, r.wordErrors, Math.round(r.delayMs), r.costUsd, r.errors);
      // Retain the held envelope and stop this arm on unknown; never blind retry.
      if (r.usageUnknown || r.errors.length) break;
    }
  }));
  data.ttsEstimateUsd = data.ttsCharacters * 30 / 1e6; save();
}
void main().catch(e => { console.error(e.message); process.exitCode = 1; });
