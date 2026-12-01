/**
 * Owner-authorized ONE Dev smoke after Mac008. Not an HTTP endpoint.
 * Run explicitly: NODE_ENV=development npx tsx script/hintfox-smoke.ts --execute-once
 * Public release stays OFF until known terminal usage + actual voice/history pass.
 * No API TTS, recordings, Retell, Meeting, tools, retry or automatic reconnect.
 */
import { createServer } from "node:http";
import { readFile, writeFile, mkdir, open } from "node:fs/promises";
import { randomUUID, randomBytes } from "node:crypto";
import { spawnSync } from "node:child_process";
import { setTimeout as sleep } from "node:timers/promises";
import WebSocket from "ws";
import { Pool } from "pg";
import { HintFoxRuntime } from "../server/chat/hintfox/runtime";
import { configureHintFox, upgradeHintFox } from "../server/chat/hintfox/upgrade";
import { LiveTransport } from "../server/voice/liveTransport";
import { MODEL, VOICE, requireDev, heldCost, MAX_SECONDS, voiced } from "../server/chat/hintfox/policy";
import { digest } from "../server/chat/agata/policy";
import { isChatVoiceOwner } from "../server/chat/voiceAccess";
import { ChatRepository } from "../server/chat/repository";

const root = "generated-artifacts/hintfox";
const tariffVerifiedAt = "2026-12-01T12:00:00.000Z";
const tariffUrl = "https://developers.openai.com/api/docs/models/gpt-live-1.1";
const requestId = "31986f17-8bb9-41f3-919d-dc3d85bb1901";
const report: Record<string, any> = {
  model: MODEL, voice: VOICE, paidAttempts: 0, passed: false, unknownSpend: false,
  maximumAuthorizedMicroUsd: 3_000_000, totalBoundMicroUsd: heldCost(MAX_SECONDS),
  tariff: { activeUsdPerMinute: 0.05, source: tariffUrl, verifiedAt: tariffVerifiedAt },
  input: { kind: "offline_espeak_synthetic", apiTtsCalls: 0 },
  audibleDeviceLatencyMs: null, deviceAudioVerified: false,
  limitations: ["No physical iPhone, acoustic echo, speaker/Bluetooth or render hook measurement."],
};

async function main() {
  requireDev();
  if (process.argv[2] !== "--execute-once") throw Error("EXPLICIT_EXECUTION_REQUIRED");
  if (!process.env.OPENAI_API_KEY) throw Error("NOT_CONFIGURED");
  if (heldCost(MAX_SECONDS) > 3_000_000) throw Error("SMOKE_BOUND_EXCEEDS_AUTHORIZATION");
  const native = await readFile("tasks/ios/008.result.md", "utf8");
  if (!/^HINTFOX_008_VALIDATION=PASS\r?$/m.test(native) ||
      !/^validate-native\.sh: PASS\r?$/m.test(native)) throw Error("MAC008_NOT_GREEN");
  const nativeHash = digest(native);
  report.iosResultSha256 = nativeHash;

  // Synthetic non-personal phrase, generated offline; audio is RAM-only.
  const synth = spawnSync("espeak", ["--stdout", "-v", "en-us", "-s", "145",
    "Hello HintFox. Please say ready for a short voice test."], { maxBuffer: 2_000_000 });
  if (synth.status !== 0) throw Error("OFFLINE_FIXTURE_UNAVAILABLE");
  const convert = spawnSync("ffmpeg", ["-v", "error", "-i", "pipe:0",
    "-f", "s16le", "-ar", "24000", "-ac", "1", "pipe:1"], { input: synth.stdout, maxBuffer: 2_000_000 });
  if (convert.status !== 0 || !convert.stdout.length) throw Error("OFFLINE_FIXTURE_INVALID");
  const audio = convert.stdout;
  report.input.durationMs = audio.length / 48;

  const pool = new Pool({ connectionString: process.env.DATABASE_URL, connectionTimeoutMillis: 5000, max: 4 });
  let runtime: HintFoxRuntime | undefined, userId: string | undefined, sessionId: string | undefined;
  let client: WebSocket | undefined;
  const server = createServer((_req, res) => { res.writeHead(404); res.end(); });
  let attemptedFile = false;
  try {
    const emails = (process.env.BENCHMARK_ADMIN_EMAILS ?? "").split(",").map(s => s.trim().toLowerCase()).filter(Boolean);
    if (emails.length !== 1) throw Error("SOLE_OWNER_NOT_CONFIGURED");
    const rows = (await pool.query("SELECT id,email FROM users WHERE lower(email)=$1", [emails[0]])).rows;
    if (rows.length !== 1 || !isChatVoiceOwner(rows[0].email)) throw Error("SOLE_OWNER_NOT_FOUND");
    userId = rows[0].id;
    // Trusted internal smoke override in this isolated, loopback-only process.
    // Never changes the application runtime's release policy.
    runtime = new HintFoxRuntime(pool, async () => true, (config, receive) => {
      if (++report.paidAttempts !== 1) throw Error("SECOND_PAID_ATTEMPT_FORBIDDEN");
      return new LiveTransport(config, receive);
    });
    const budget = await runtime.store.refreshBudget(userId!);
    if (budget.blockedByUnknown || budget.activeSession || budget.remainingMicroUsd < heldCost(MAX_SECONDS))
      throw Error("SHARED_BUDGET_BLOCKED");
    report.budgetBeforeMicroUsd = budget.occupiedMicroUsd;
    await mkdir(root, { recursive: true });
    // Durable one-shot marker BEFORE any paid provider construction. Never auto-remove.
    const once = await open(`${root}/smoke-attempt.json`, "wx", 0o600);
    await once.writeFile(JSON.stringify({ startedAt: new Date().toISOString(), iosResultSha256: nativeHash, requestId }));
    await once.close(); attemptedFile = true;
    const conversation = await new ChatRepository(pool).create(userId!, randomUUID(), "HintFox smoke · Dev");
    const prepared = await runtime.create(userId!, conversation.id, {
      clientRequestId: requestId, contractVersion: 1, language: "en",
      consent: { accepted: true, budgetScope: "chat-voice-shared", budgetRevision: budget.revision },
    });
    sessionId = prepared.sessionId;
    report.sessionId = sessionId; report.conversationId = conversation.id;
    const bearer = randomBytes(32).toString("base64url");
    configureHintFox(async () => runtime!, async token =>
      token === bearer ? { id: userId!, owner: true } : undefined);
    server.on("upgrade", (req, socket, head) => { void upgradeHintFox(req, socket, head); });
    await new Promise<void>(resolve => server.listen(0, "127.0.0.1", resolve));
    const address = server.address();
    if (!address || typeof address === "string") throw Error("LOOPBACK_UNAVAILABLE");
    const began = performance.now();
    let ready = false, ended: any, outputBytes = 0, lastOutputAt = 0, firstOutputAt: number | null = null;
    let lastInputVoiceAt: number | null = null, reset = false, savedUser = 0, savedAssistant = 0, seq = 0;
    const errors: string[] = [];
    report.errors = errors;
    client = new WebSocket(`ws://127.0.0.1:${address.port}/chat-hintfox-stream`, {
      headers: { Authorization: `Bearer ${bearer}`, "X-TalkHint-Voice-Token": prepared.connectToken },
      maxPayload: 65536,
    });
    client.on("error", () => errors.push("LOCAL_SOCKET_ERROR"));
    client.on("open", () => client!.send(JSON.stringify({ type: "start", contractVersion: 1, sessionId })));
    client.on("message", raw => {
      const e = JSON.parse(raw.toString());
      if (e.type === "ready") {
        ready = e.model === MODEL && e.voice === VOICE && e.inputSampleRateHz === 24000 && e.outputSampleRateHz === 24000;
        report.readyMs = Math.round(performance.now() - began);
        if (!ready) errors.push("WRONG_READY_CONTRACT");
      } else if (e.type === "error") errors.push(e.code);
      else if (e.type === "audio.delta") {
        const data = Buffer.from(e.audio, "base64");
        outputBytes += data.length;
        if (voiced(data)) { firstOutputAt ??= performance.now(); lastOutputAt = performance.now(); }
      } else if (e.type === "message.saved") {
        if (e.role === "user") savedUser++; else if (e.role === "assistant") savedAssistant++;
      } else if (e.type === "playback.reset") reset = true;
      else if (e.type === "ended") { ended = e; report.stages = e.stages; }
    });
    // Whole smoke deadline: 40s, then graceful close (<=5s); never a second connection.
    const waitUntil = async (predicate: () => boolean, timeoutMs: number) => {
      const end = Math.min(began + 40_000, performance.now() + timeoutMs);
      while (!predicate() && !errors.length && !ended && performance.now() < end) await sleep(20);
      return predicate();
    };
    if (!await waitUntil(() => ready, 18_000)) throw Error("SMOKE_NOT_READY");
    let nextFrame = performance.now();
    for (let offset = 0; offset < audio.length + 48000 * 9; offset += 960) {
      if (errors.length || ended || performance.now() - began >= 38_000) break;
      const chunk = Buffer.alloc(960); audio.copy(chunk, 0, Math.min(offset, audio.length), Math.min(offset + 960, audio.length));
      if (voiced(chunk)) lastInputVoiceAt = performance.now();
      client.send(JSON.stringify({ type: "audio.append", seq: seq++, audio: chunk.toString("base64") }));
      nextFrame += 20; await sleep(Math.max(0, nextFrame - performance.now()));
    }
    await waitUntil(() => savedAssistant > 0 && lastOutputAt > 0 && performance.now() - lastOutputAt > 700, 5000);
    if (!errors.length && !ended && lastOutputAt > 0 && performance.now() - lastOutputAt > 300) {
      client.send(JSON.stringify({ type: "interrupt" }));
      await waitUntil(() => reset, 1500);
    }
    const stopAt = performance.now();
    if (client.readyState === WebSocket.OPEN)
      client.send(JSON.stringify({ type: "stop", reason: "user" }));
    await waitUntil(() => !!ended, 6500);
    // Always await the same in-flight close; no recovery provider session.
    await runtime.stop(userId!, sessionId);
    const status = await runtime.status(userId!, sessionId);
    const history = (await pool.query(`SELECT role,usage FROM chat_messages WHERE user_id=$1 AND conversation_id=$2
      ORDER BY sequence`, [userId, conversation.id])).rows;
    report.outputBytes = outputBytes; report.savedUserSegments = savedUser; report.savedAssistantSegments = savedAssistant;
    report.savedHistoryCount = history.length;
    report.historyVoiceSource = history.every(r => r.usage?.source === "hintfox_voice");
    report.idleInterruptPreservedConnection = reset && !errors.length;
    report.stopToTerminalMs = ended ? Math.round(performance.now() - stopAt) : null;
    report.inputEndToFirstReceivedVoiceMs = firstOutputAt !== null && lastInputVoiceAt !== null &&
      firstOutputAt >= lastInputVoiceAt ? Math.round(firstOutputAt - lastInputVoiceAt) : null;
    report.errors = errors; report.state = status.state; report.providerSeconds = status.usage.providerSeconds;
    report.estimatedCostMicroUsd = status.usage.costMicroUsd;
    report.unknownSpend = status.state === "unknown";
    report.stages = ended?.stages ?? null;
    report.passed = ready && report.paidAttempts === 1 && outputBytes > 0 && savedUser > 0 &&
      savedAssistant > 0 && report.historyVoiceSource && report.idleInterruptPreservedConnection &&
      status.state === "ended" && typeof report.providerSeconds === "number" &&
      !report.unknownSpend && !errors.length;
    report.budgetAfterMicroUsd = (await runtime.store.budget(userId!)).occupiedMicroUsd;
    report.completedAt = new Date().toISOString();
    await writeFile(`${root}/smoke-result.json`, JSON.stringify(report, null, 2), { mode: 0o600 });
    if (!report.passed) throw Error("SMOKE_FAILED_NO_RETRY");
    await writeFile(`${root}/release.json`, JSON.stringify({
      enabled: true, iosResultSha256: nativeHash,
      smoke: { passed: true, model: MODEL, voice: VOICE, iosResultSha256: nativeHash,
        totalBoundMicroUsd: report.totalBoundMicroUsd, providerSeconds: report.providerSeconds,
        unknownSpend: false, completedAt: report.completedAt, tariffVerifiedAt },
    }, null, 2), { mode: 0o600 });
    const released = new HintFoxRuntime(pool);
    report.ownerCapability = await released.capability(true, userId!);
    report.nonOwnerCapability = await released.capability(false, userId!);
    if (!report.ownerCapability.available || report.nonOwnerCapability.available) throw Error("RELEASE_GATE_FAILED");
    await writeFile(`${root}/smoke-result.json`, JSON.stringify(report, null, 2), { mode: 0o600 });
    console.log(JSON.stringify(report, null, 2));
  } catch (e) {
    report.failure = e instanceof Error && /^[A-Z0-9_]+$/.test(e.message) ? e.message : "SMOKE_STOPPED";
    if (runtime && userId && sessionId) {
      await runtime.stop(userId, sessionId).catch(() => {});
      const status = await runtime.status(userId, sessionId).catch(() => null);
      report.state = status?.state ?? "unavailable"; report.unknownSpend = report.paidAttempts > 0 && status?.state !== "ended";
    }
    if (attemptedFile) {
      await writeFile(`${root}/smoke-result.json`, JSON.stringify(report, null, 2), { mode: 0o600 });
      await writeFile(`${root}/release.json`, JSON.stringify({ enabled: false, reason: report.failure }), { mode: 0o600 });
    }
    console.log(JSON.stringify(report, null, 2)); process.exitCode = 1;
  } finally {
    client?.terminate();
    if (server.listening) await new Promise<void>(resolve => server.close(() => resolve()));
    await pool.end();
  }
}

void main().catch(() => { console.error("PREFLIGHT_FAILED_NO_PROVIDER_RETRY"); process.exitCode = 1; });
