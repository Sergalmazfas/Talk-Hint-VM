/** Dev synthetic native voice; $3 total; no real owner profile/DDL/production. */
import { EventEmitter } from "node:events";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { setTimeout as sleep } from "node:timers/promises";
import OpenAI from "openai";
import { withTableLab } from "./assistants-step3-fixture";
import { AssistantsRuntime } from "../server/assistants/runtime";
import { HintFoxSession } from "../server/chat/hintfox/session";
import { HintFoxStore } from "../server/chat/hintfox/store";
import { DevLiveClient } from "../server/secretaryLab/devLiveClient";
import { UserMemory } from "../server/chat/memory/store";
import { ChatRepository } from "../server/chat/repository";
import { meteredUsageMicro } from "../server/chat/roundMeter";

const fixed = process.argv.includes("--after-proposal-delegation-fix");
const refreshed = process.argv.includes("--after-source-refresh-fix");
const output = `generated-artifacts/assistants-step6/${refreshed ? "voice-refreshed" : fixed ? "voice-fixed" : "voice"}.json`;
const commands = ["Какой у меня трак?", "Запомни новый номер трака: восемьсот два."];
class Phone extends EventEmitter {
  readyState = 1; bufferedAmount = 0; frames: any[] = []; audioPackets = 0;
  send(raw: string) {
    const e = JSON.parse(raw);
    if (e.type === "audio.delta") this.audioPackets++; else this.frames.push({ at: Date.now(), ...e });
    if (e.type === "ready") this.event({ type: "ready.ack", sessionId: e.sessionId });
  }
  event(e: any) { this.emit("message", Buffer.from(JSON.stringify(e)), false); }
  close() { this.readyState = 3; this.emit("close", 1000); }
}
async function main() {
  if (process.env.NODE_ENV !== "development" || process.env.REPLIT_DEPLOYMENT === "1" ||
    process.env.ASSISTANTS_STEP6_SMOKE !== "OWNER_APPROVED_SHARED_3_USD" || existsSync(output))
    throw Error("DEV_ONCE_OPT_IN_REQUIRED");
  const prior = fixed || refreshed ? JSON.parse(readFileSync(
    `generated-artifacts/assistants-step6/${refreshed ? "voice-fixed" : "voice"}.json`, "utf8")) : undefined;
  if (prior && (prior.failure !== (refreshed ? "MEMORY_ACCEPTANCE_FAILED" : "VOICE_TIMEOUT_OR_CLOSED") || prior.heldMicroUsd || prior.unknown ||
    !Number.isFinite(prior.providerSeconds) || prior.runs?.length !== (refreshed ? 2 : 1) ||
    prior.rounds.some((r: any) => !r.settled || !r.usage))) throw Error("UNRECONCILED_PRIOR_NO_RETRY");
  const out: any = { scope: "Dev synthetic voice/profile; no physical iPhone", spentMicroUsd: prior?.spentMicroUsd ?? 0,
    heldMicroUsd: 0, rounds: [], runs: [], priorKnownSpentMicroUsd: prior?.spentMicroUsd ?? 0 };
  const save = () => writeFileSync(output, JSON.stringify(out, null, 2) + "\n");
  const hold = (n: number) => {
    if (out.unknown || out.spentMicroUsd + out.heldMicroUsd + n > 3000000) throw Error("STEP6_BUDGET_BLOCKED");
    out.heldMicroUsd += n; save();
  };
  const pay = (n: number, cost: number) => { out.heldMicroUsd -= n; out.spentMicroUsd += cost; save(); };
  save();
  try {
    const api = new OpenAI({ maxRetries: 0 }), audio: Buffer[] = [];
    for (const input of commands) {
      const cost = input.length * 30; hold(cost);
      const r = await api.audio.speech.create({ model: "tts-1-hd", voice: "onyx", input, response_format: "pcm" }, { timeout: 25000 });
      audio.push(Buffer.from(await r.arrayBuffer())); pay(cost, cost);
    }
    await withTableLab(async l => {
      await l.pool.query("UPDATE users SET user_context=$2 WHERE id=$1", [l.user, "Truck unit 101; VIN KEEP0007"]);
      const runtime = new AssistantsRuntime(l.pool), repo = new ChatRepository(l.pool);
      const realMeter = runtime.store.meter.bind(runtime.store);
      runtime.store.meter = task => {
        const meter = realMeter(task);
        return { reserve: async q => {
          hold(q.reserveMicro); const id = await meter.reserve(q);
          out.rounds.push({ id, held: q.reserveMicro }); save(); return id;
        }, settle: async (id, receipt) => {
          await meter.settle(id, receipt); const r = out.rounds.find((x: any) => x.id === id);
          if (!r || r.settled) return; r.settled = true; r.usage = receipt?.usage;
          const cost = meteredUsageMicro(receipt?.usage);
          if (cost === null) out.unknown = true; else { r.cost = cost; pay(r.held, cost); } save();
        } };
      };
      const evidence = { contractVersion: 1, labSeries: "assistants-step6", phase: "attached",
        expiresAt: new Date(Date.now() + 180000).toISOString() };
      await l.pool.query("UPDATE chat_agata_sessions SET state='admitting',evidence=$2 WHERE id=$1", [l.session, evidence]);
      const row: any = { id: l.session, user_id: l.user, conversation_id: l.conversation, state: "admitting", max_seconds: 180, evidence };
      const phone = new Phone(); let seconds: number | undefined, timer: ReturnType<typeof setInterval> | undefined;
      let selected = -1, cursor = 0, seq = 0;
      hold(250000);
      const voice = new HintFoxSession(row, phone as any, new HintFoxStore(l.pool), (c, receive) =>
        new DevLiveClient(c, e => { if (e.type === "session.closed") seconds = e.usage?.seconds; receive(e); }),
        async () => {}, runtime);
      const started = Date.now();
      const wait = async (check: () => boolean | Promise<boolean>, ms = 65000) => {
        const end = Date.now() + ms;
        while (!await check()) {
          if (Date.now() > end || Date.now() - started > 170000 || phone.readyState !== 1) throw Error("VOICE_TIMEOUT_OR_CLOSED");
          await sleep(100);
        }
      };
      try {
        voice.attach(); phone.event({ type: "start", contractVersion: 1, sessionId: l.session });
        await wait(() => phone.frames.some(e => e.type === "ready"), 15000);
        timer = setInterval(() => {
          const b = Buffer.alloc(960);
          if (selected >= 0 && cursor < audio[selected].length) { audio[selected].copy(b, 0, cursor, cursor + 960); cursor += 960; }
          phone.event({ type: "audio.append", seq: seq++, audio: b.toString("base64") });
        }, 20); // Continuous silence between utterances, not a packet-gap turn boundary.
        const seen = new Set<string>();
        for (let n = 0; n < commands.length; n++) {
          selected = n; cursor = 0; const began = Date.now();
          await wait(() => phone.frames.some(e => e.type === "assistant.case.updated" && !seen.has(e.caseId)));
          const e = phone.frames.find(e => e.type === "assistant.case.updated" && !seen.has(e.caseId)); seen.add(e.caseId);
          const task = await runtime.store.get(l.user, l.conversation, e.caseId);
          await wait(async () => (await runtime.store.get(l.user, l.conversation, e.caseId))?.deliveries[l.session] === "context_acked", 10000);
          const message = (await repo.messages(l.user, l.conversation, undefined, false)).messages.find(m => m.id === e.caseId)!;
          const raw = (await l.pool.query("SELECT user_context FROM users WHERE id=$1", [l.user])).rows[0].user_context;
          const run: any = { command: commands[n], state: task?.state, assistant: task?.assistant,
            text: message.text, memoryAction: message.memoryAction, contextAck: true, raw,
            msFromUtteranceStartToReady: Date.now() - began };
          out.runs.push(run); save();
          if (task?.assistant !== "memory" || task.state !== "ready" || raw !== "Truck unit 101; VIN KEEP0007") throw Error("MEMORY_ACCEPTANCE_FAILED");
          if (n === 0 && (!message.text.includes("101") || message.memoryAction)) throw Error("MEMORY_READ_FAILED");
          if (n === 1) {
            const a = message.memoryAction, value = JSON.stringify(a?.patches.map(p => p.after.content));
            if (a?.status !== "proposed" || !value.includes("802") || !value.includes("KEEP0007") || value.includes("101"))
              throw Error("MEMORY_CARD_FAILED");
            await new UserMemory(l.pool).decide(l.user, l.conversation, e.caseId, a.memoryHash, "cancel");
            out.cancelUnchanged = (await l.pool.query("SELECT user_context FROM users WHERE id=$1", [l.user])).rows[0].user_context === raw;
          }
          await sleep(5000);
        }
        out.noUnexpectedClose = phone.readyState === 1; out.audioPackets = phone.audioPackets;
        out.noForbiddenSQL = !l.sql.some(s => /^\s*(ALTER|DROP|DELETE|CREATE)\b/i.test(s));
      } finally {
        if (timer) clearInterval(timer); await voice.stop("user");
        for (const c of Array.from((runtime as any).running.values()) as AbortController[]) c.abort();
        while ((runtime as any).running.size) await sleep(50);
        if (Number.isFinite(seconds) && seconds! <= 200) { out.providerSeconds = seconds; pay(250000, Math.ceil(seconds! * 50000 / 60)); }
        else out.unknown = true;
        out.events = phone.frames; save();
      }
    });
    out.rolledBack = true;
    out.pass = out.runs.length === 2 && out.cancelUnchanged && out.audioPackets > 0 &&
      out.noUnexpectedClose && out.noForbiddenSQL && !out.heldMicroUsd && !out.unknown; save();
    if (!out.pass) throw Error("VOICE_ACCEPTANCE_FAILED");
  } catch (e) { out.failure = e instanceof Error ? e.message : "FAILED"; save(); throw e; }
  console.log(JSON.stringify({ pass: out.pass, spentMicroUsd: out.spentMicroUsd, heldMicroUsd: out.heldMicroUsd }));
}
main().catch(() => { process.exitCode = 1; });
