/**
 * Owner-approved $2 Dev series: ten real Live sessions through HintFoxSession,
 * synthetic TTS in RAM, in-memory store/socket (NOT iPhone or production).
 * No retries, calls, DB, audio files, mail, model or transport changes.
 */
import { EventEmitter } from "node:events";
import { randomUUID } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { setTimeout as sleep } from "node:timers/promises";
import { HintFoxSession } from "../server/chat/hintfox/session";
import { DevLiveClient } from "../server/secretaryLab/devLiveClient";
import { RATE_MICRO_MINUTE, voiced } from "../server/chat/hintfox/policy";

const dir = "generated-artifacts/hintfox-ready-smoke";
const result: any = { scope: "Dev_real_native_Live_in_memory_phone_and_store_not_iPhone",
  capMicroUsd: 2_000_000, costMicroUsd: 0, heldMicroUsd: 0, sessions: [],
  rates: { ttsMicroPerCharacter: 30, liveMicroPerMinute: RATE_MICRO_MINUTE } };
const persist = () => writeFileSync(`${dir}/results.json`, JSON.stringify(result, null, 2));
const hold = (n: number) => {
  if (result.costMicroUsd + result.heldMicroUsd + n > result.capMicroUsd) throw Error("TEST_BUDGET_STOP");
  result.heldMicroUsd += n; persist();
};
class Phone extends EventEmitter {
  readyState = 1; bufferedAmount = 0;
  onFrame?: (e: any) => void;
  send(raw: string) { this.onFrame?.(JSON.parse(raw)); }
  event(e: object) { this.emit("message", Buffer.from(JSON.stringify(e)), false); }
  close() { if (this.readyState !== 1) return; this.readyState = 3; this.emit("close", 1000); }
}
async function main() {
  if (process.env.NODE_ENV !== "development" || process.env.REPLIT_DEPLOYMENT === "1" ||
    process.env.HINTFOX_READY_SMOKE !== "OWNER_APPROVED_2_USD") throw Error("DEV_OPT_IN_REQUIRED");
  if (!process.env.OPENAI_API_KEY) throw Error("NOT_CONFIGURED");
  const phase = process.env.HINTFOX_READY_SMOKE_PHASE ?? "initial";
  if (existsSync(`${dir}/results.json`)) {
    // One explicitly selected corrective series, same cumulative $2 ledger.
    // Preserve every failed attempt and its spend; never restart implicitly.
    if (phase !== "voiced_gap_fix") throw Error("EXISTING_SERIES_NO_RETRY");
    const prior = JSON.parse(readFileSync(`${dir}/results.json`, "utf8"));
    if (prior.sessions.length !== 10 || prior.sessions.some((s: any) => s.wallMs === undefined) ||
      prior.runs?.some((r: any) => r.phase === phase)) throw Error("CORRECTIVE_SERIES_NOT_ADMITTED");
    Object.assign(result, prior);
  }
  result.runs ??= [];
  result.runs.push({ phase, firstSession: result.sessions.length + 1, planned: 10 });
  const firstSession = result.sessions.length;
  mkdirSync(dir, { recursive: true }); persist();
  const fixtures: Buffer[] = [];
  for (const input of ["Привет. Как тебя зовут?", "Подожди. Скажи коротко: ты меня слышишь?"]) {
    const cost = input.length * 30; hold(cost);
    const r = await fetch("https://api.openai.com/v1/audio/speech", {
      method: "POST", headers: { Authorization: `Bearer ${process.env.OPENAI_API_KEY}`, "Content-Type": "application/json" },
      body: JSON.stringify({ model: "tts-1-hd", voice: "onyx", input, response_format: "pcm" }),
      signal: AbortSignal.timeout(20000),
    });
    if (!r.ok) throw Error(`TTS_HTTP_${r.status}_NO_RETRY`);
    const bytes = Buffer.from(await r.arrayBuffer());
    if (!bytes.length || bytes.length % 2 || bytes.length > 48000 * 8) throw Error("TTS_PCM_BOUND");
    fixtures.push(bytes);
    result.heldMicroUsd -= cost; result.costMicroUsd += cost; persist();
  }
  for (let n = 0; n < 10; n++) {
    const envelope = 190_000; hold(envelope);
    const started = performance.now(), ms = () => Math.round(performance.now() - started);
    const s: any = { number: firstSession + n + 1, phase, ackMode: n % 2 ? "first_input" : "explicit", events: [],
      errors: [], saved: [], firstVoiceMs: null, postInterruptVoiceMs: null, outputBytes: 0, unexpectedClose: false };
    result.sessions.push(s); persist();
    const row: any = { id: randomUUID(), user_id: "synthetic_owner", conversation_id: randomUUID(),
      evidence: { contractVersion: 1 }, state: "admitting" };
    let session!: HintFoxSession, stopping = false, interrupted = false, secondEnd = Infinity;
    let ready = false, epoch = 0, lastSeq = -1, appendSeq = 0;
    const phone = new Phone();
    const store: any = {
      context: async () => ({}), markAttempt: async () => {}, active: async () => { row.state = "active"; },
      recordProviderError: async (_u: any, _s: any, code: any) => { s.errors.push(String(code)); },
      own: async () => row,
      saveMessage: async (_r: any, line: any) => {
        s.saved.push({ role: line.role, text: line.text, interrupted: !!line.interrupted });
        return { id: randomUUID(), sequence: s.saved.length };
      },
      finish: async (_u: any, _i: any, reason: any, seconds: any, stages: any) => {
        row.state = seconds === null ? "unknown" : "ended";
        row.evidence.providerSeconds = seconds; s.providerSeconds = seconds; s.endReason = reason; s.stages = stages;
      },
    };
    phone.onFrame = e => {
      if (e.type !== "audio.delta" || s.events.filter((x: any) => x.type === "audio.delta").length < 3)
        s.events.push({ ms: ms(), type: e.type, seq: e.seq, epoch: e.epoch, code: e.code });
      if (e.type === "ready") {
        ready = true; s.readyMs = ms();
        if (s.ackMode === "explicit") phone.event({ type: "ready.ack", sessionId: row.id });
      }
      if (e.type === "playback.reset") epoch = e.epoch;
      if (e.type === "audio.delta") {
        if (!ready || e.seq <= lastSeq || e.epoch > epoch) s.errors.push("PHONE_PROTOCOL_ORDER");
        lastSeq = e.seq;
        const bytes = Buffer.from(e.audio, "base64"); s.outputBytes += bytes.length;
        if (s.outputBytes > 48000 * 120) { s.errors.push("TEST_OUTPUT_BOUND"); void session.stop("user"); }
        if (voiced(bytes) && e.epoch === epoch) {
          s.firstVoiceMs ??= ms();
          if (interrupted && ms() > secondEnd) s.postInterruptVoiceMs ??= ms();
        }
      }
      if (e.type === "transcript.partial") {
        s.partials = (s.partials ?? 0) + 1;
        if (e.role === "assistant") s.lastAssistantTextMs = ms();
      }
      if (e.type === "error") s.errors.push(e.code);
    };
    phone.on("close", () => { if (!stopping) s.unexpectedClose = true; });
    session = new HintFoxSession(row, phone as any, store, (c, receive) => new DevLiveClient(c, e => {
      if (e.type !== "session.output_audio.delta") s.providerEvents ??= {};
      s.providerEvents ??= {}; s.providerEvents[e.type] = (s.providerEvents[e.type] ?? 0) + 1;
      receive(e);
    }));
    session.attach();
    const watchdog = setTimeout(() => {
      s.errors.push("TEST_WALL_TIMEOUT"); stopping = true; void session.stop("user");
    }, 30000);
    const frame = async (b: Buffer) => {
      if (phone.readyState !== 1 || s.errors.length) throw Error("SESSION_FAILED");
      phone.event({ type: "audio.append", seq: appendSeq++, audio: b.toString("base64") });
      await sleep(20);
    };
    const audio = async (b: Buffer) => {
      for (let at = 0; at < b.length; at += 960) {
        const f = Buffer.alloc(960); b.copy(f, 0, at, Math.min(at + 960, b.length)); await frame(f);
      }
    };
    try {
      phone.event({ type: "start", contractVersion: 1, sessionId: row.id });
      while (!ready && !s.errors.length && ms() < 10000) await sleep(20);
      if (!ready) throw Error("NO_READY");
      await audio(fixtures[0]);
      while (s.firstVoiceMs === null && ms() < 16000) await frame(Buffer.alloc(960));
      if (s.firstVoiceMs === null) throw Error("NO_FIRST_REPLY");
      interrupted = true; s.interruptMs = ms(); phone.event({ type: "interrupt" });
      await audio(fixtures[1]); secondEnd = ms(); s.secondInputEndMs = secondEnd;
      while (ms() - secondEnd < 9000) {
        await frame(Buffer.alloc(960));
        if (s.postInterruptVoiceMs !== null && ms() - (s.lastAssistantTextMs ?? 0) > 1000) break;
      }
      if (s.postInterruptVoiceMs === null) s.errors.push("NO_POST_INTERRUPT_REPLY");
    } catch (e: any) { s.errors.push(e.message); }
    finally {
      stopping = true; await session.stop("user"); clearTimeout(watchdog);
      // Let any late receipt/accounting continuation settle without another call.
      await sleep(30);
      s.wallMs = ms(); s.passed = !s.errors.length && !s.unexpectedClose &&
        s.saved.some((x: any) => x.role === "user") && s.saved.some((x: any) => x.role === "assistant");
      if (typeof s.providerSeconds === "number" && s.providerSeconds >= 0) {
        s.tariffCostMicroUsd = Math.ceil(s.providerSeconds * RATE_MICRO_MINUTE / 60);
        result.costMicroUsd += s.tariffCostMicroUsd; result.heldMicroUsd -= envelope;
      } else s.unknownHeldMicroUsd = envelope;
      persist();
    }
  }
  result.passed = result.sessions.filter((s: any) => s.passed).length;
  result.unknown = result.sessions.filter((s: any) => s.providerSeconds === null).length;
  persist();
  console.log(JSON.stringify({ passed: result.passed, costMicroUsd: result.costMicroUsd,
    heldMicroUsd: result.heldMicroUsd, unknown: result.unknown }));
}
void main().catch(e => { console.error(e.message); process.exitCode = 1; });
