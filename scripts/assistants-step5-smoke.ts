/** $3 TOTAL for this step, real native Live + TTS + Google, synthetic public points. */
import { EventEmitter } from "node:events";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { setTimeout as sleep } from "node:timers/promises";
import OpenAI from "openai";
import { withTableLab, appendLabMessage } from "./assistants-step3-fixture";
import { AssistantsRuntime } from "../server/assistants/runtime";
import { MapsAssistant } from "../server/assistants/maps";
import { voicePhoneContexts } from "../server/assistants/phoneContext";
import { GooglePlacesSearch } from "../server/chat/places";
import { HintFoxSession } from "../server/chat/hintfox/session";
import { HintFoxStore } from "../server/chat/hintfox/store";
import { DevLiveClient } from "../server/secretaryLab/devLiveClient";
import { meteredUsageMicro } from "../server/chat/roundMeter";

const dir = "generated-artifacts/assistants-step5", fixed = process.argv.includes("--after-handshake-harness-fix");
const output = `${dir}/${fixed ? "voice-fixed" : "voice"}.json`;
const command = "Отсюда посчитай порожняк до pickup и доллар за милю с ним и без. Адреса и ставка уже в этом чате.";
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
    process.env.ASSISTANTS_STEP5_SMOKE !== "OWNER_APPROVED_SHARED_3_USD" || existsSync(output))
    throw Error("DEV_ONCE_OPT_IN_REQUIRED");
  const probe = JSON.parse(readFileSync(`${dir}/maps-probe.json`, "utf8"));
  if (!probe.pass || probe.heldMicroUsd || probe.unknown) throw Error("KNOWN_MAPS_PREFLIGHT_REQUIRED");
  const prior = fixed ? JSON.parse(readFileSync(`${dir}/voice.json`, "utf8")) : undefined;
  if (prior && (prior.failure !== "voice.connect is not a function" || prior.heldMicroUsd !== 250000 ||
    prior.rounds.length || prior.fees.length || prior.providerSeconds ||
    prior.events?.some((e: any) => e.type !== "ended"))) throw Error("UNPROVEN_PRIOR_PROVIDER_STATE_NO_RETRY");
  const out: any = { scope: "Dev native/TTS + real Google, synthetic GPS/points, NOT iPhone",
    spentMicroUsd: prior?.spentMicroUsd ?? probe.estimatedMicroUsd, heldMicroUsd: 0, rounds: [], fees: [],
    priorLocalEnvelopeReleasedMicroUsd: prior ? 250000 : 0,
    priorProviderNotCreatedProof: prior ? "Constructor inert; nonexistent connect threw before attach/start/factory. No ready/rounds/fees/provider frames; original artifact retained." : undefined };
  const save = () => writeFileSync(output, JSON.stringify(out, null, 2) + "\n");
  const hold = (cost: number) => {
    if (out.unknown || out.spentMicroUsd + out.heldMicroUsd + cost > 3000000) throw Error("STEP5_BUDGET_BLOCKED");
    out.heldMicroUsd += cost; save();
  };
  const pay = (held: number, cost: number) => { out.heldMicroUsd -= held; out.spentMicroUsd += cost; save(); };
  save(); const api = new OpenAI({ maxRetries: 0 });
  try {
    // Check actual Places access before incurring a voice run; no fixture stands in for Google.
    const placesNet: typeof fetch = async (url, options) => {
      hold(35000);
      try { const r = await fetch(url, options); pay(35000, 35000); return r; }
      catch (e) { out.unknown = true; save(); throw e; }
    };
    out.places = prior?.places ?? await new GooglePlacesSearch(placesNet).search(
      { query: "museum", city: "Chicago", highwayOnly: false }, undefined, AbortSignal.timeout(20000));
    if (!out.places.places?.length) throw Error("REAL_PLACES_EMPTY");
    const ttsCost = command.length * 30; hold(ttsCost);
    const speech = await api.audio.speech.create({ model: "tts-1-hd", voice: "onyx", input: command, response_format: "pcm" }, { timeout: 25000 });
    const audio = Buffer.from(await speech.arrayBuffer()); pay(ttsCost, ttsCost);
    await withTableLab(async l => {
      const runtime = new AssistantsRuntime(l.pool);
      await appendLabMessage(l.pool, l.user, l.conversation,
        "Synthetic test only. Pickup: Willis Tower, 233 S Wacker Dr, Chicago, IL. Delivery: Milwaukee Art Museum, 700 N Art Museum Dr, Milwaukee, WI. Rate: 2000 USD.", []);
      const maps = new MapsAssistant(api), run = maps.run.bind(maps);
      maps.run = async (...args) => { const r = await run(...args); out.result = r; save(); return r; };
      (runtime as any).maps = maps;
      const realMeter = runtime.store.meter.bind(runtime.store);
      runtime.store.meter = task => {
        const m = realMeter(task);
        return { reserve: async q => { hold(q.reserveMicro); const id = await m.reserve(q);
          out.rounds.push({ id, held: q.reserveMicro }); save(); return id; },
        settle: async (id, receipt) => {
          await m.settle(id, receipt); const r = out.rounds.find((x: any) => x.id === id);
          if (!r || r.settled) return; r.settled = true; r.usage = receipt?.usage; r.failure = receipt?.failure;
          const cost = meteredUsageMicro(receipt?.usage);
          if (cost === null) out.unknown = true; else { r.cost = cost; pay(r.held, cost); } save();
        } };
      };
      const realCharge = runtime.store.mapsCharge.bind(runtime.store);
      runtime.store.mapsCharge = async (task, key, cost, state) => {
        if (state === "attempt") hold(cost);
        await realCharge(task, key, cost, state);
        if (state === "reported") pay(cost, cost);
        if (state === "unknown") out.unknown = true;
        out.fees.push({ key, cost, state }); save();
      };
      const evidence = { contractVersion: 1, labSeries: "assistants-step5", phase: "attached",
        expiresAt: new Date(Date.now() + 180000).toISOString() };
      await l.pool.query("UPDATE chat_agata_sessions SET state='admitting',evidence=$2 WHERE id=$1", [l.session, evidence]);
      const row: any = { id: l.session, user_id: l.user, conversation_id: l.conversation, state: "admitting", max_seconds: 180, evidence };
      // Synthetic permission-bearing foreground GPS at O'Hare, not owner's actual location.
      voicePhoneContexts.put(l.user, l.conversation, l.session, { localTime: new Date().toISOString(), timeZone: "America/Chicago",
        location: { latitude: 41.9786, longitude: -87.9048, accuracyMeters: 20, capturedAt: new Date().toISOString(), label: "Synthetic public O'Hare test point" } });
      const phone = new Phone(); let seconds: number | undefined, timer: ReturnType<typeof setInterval> | undefined;
      hold(250000);
      const voice = new HintFoxSession(row, phone as any, new HintFoxStore(l.pool),
        (c, receive) => new DevLiveClient(c, e => { if (e.type === "session.closed") seconds = e.usage?.seconds; receive(e); }), async () => {}, runtime);
      const start = Date.now(), wait = async (check: () => boolean | Promise<boolean>, limit = 85000) => {
        const until = Date.now() + limit;
        while (!await check()) {
          if (Date.now() > until || phone.readyState !== 1 || Date.now() - start > 150000) throw Error("VOICE_TIMEOUT_OR_CLOSED");
          await sleep(100);
        }
      };
      try {
        voice.attach(); phone.event({ type: "start", contractVersion: 1, sessionId: l.session });
        await wait(() => phone.frames.some(e => e.type === "ready"), 15000);
        let cursor = 0, seq = 0;
        const began = Date.now();
        timer = setInterval(() => {
          const b = Buffer.alloc(960);
          if (cursor < audio.length) { audio.copy(b, 0, cursor, cursor + 960); cursor += 960; }
          phone.event({ type: "audio.append", seq: seq++, audio: b.toString("base64") });
        }, 20);
        await wait(() => phone.frames.some(e => e.type === "assistant.case.updated"));
        const event = phone.frames.find(e => e.type === "assistant.case.updated");
        const task = await runtime.store.get(l.user, l.conversation, event.caseId);
        out.msFromStartOfSyntheticUtteranceToReady = Date.now() - began;
        out.state = task?.state; out.assistant = task?.assistant;
        await wait(async () => (await runtime.store.get(l.user, l.conversation, event.caseId))?.deliveries[l.session] === "context_acked", 8000);
        out.contextAck = true; await sleep(5000);
        out.noUnexpectedClose = phone.readyState === 1;
        out.noForbiddenSQL = !l.sql.some(s => /^\s*(ALTER|DROP|DELETE|CREATE)\b/i.test(s));
        const ledger = (await l.pool.query("SELECT evidence FROM chat_agata_sessions WHERE id=$1", [l.session])).rows[0].evidence;
        out.mapLedger = ledger.mapRequests;
      } finally {
        if (timer) clearInterval(timer); await voice.stop("user");
        for (const c of Array.from((runtime as any).running.values()) as AbortController[]) c.abort();
        while ((runtime as any).running.size) await sleep(50);
        if (Number.isFinite(seconds) && seconds! <= 200) { out.providerSeconds = seconds; pay(250000, Math.ceil(seconds! * 50000 / 60)); }
        else out.unknown = true;
        out.events = phone.frames; save();
      }
    });
    out.pass = out.state === "ready" && out.assistant === "maps" && out.contextAck && out.noUnexpectedClose &&
      out.noForbiddenSQL && out.result?.calculated?.deadheadMiles > 0 && out.result?.calculated?.loadedMiles > 0 &&
      out.result.calculated.loadedRate > out.result.calculated.allRate &&
      Object.keys(out.mapLedger ?? {}).length === 2 && !out.unknown && !out.heldMicroUsd;
  } catch (e: any) { out.failure = e.code ?? e.message ?? "STEP5_FAILED"; }
  finally { out.rolledBack = true; save(); }
  console.log(JSON.stringify({ pass: out.pass, failure: out.failure, spentMicroUsd: out.spentMicroUsd, heldMicroUsd: out.heldMicroUsd }));
  if (!out.pass) process.exitCode = 1;
}
void main().catch(e => { console.error(e.message); process.exitCode = 1; });
