/** Paid Dev integration, actual Live + dispatcher + common preparer + PG rollback.
 * Synthetic conversation, no calls/memory writes/schema changes. Shared $3 cap.
 */
import { EventEmitter } from "node:events";
import { randomUUID } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { setTimeout as sleep } from "node:timers/promises";
import { Pool } from "pg";
import { HintFoxSession } from "../server/chat/hintfox/session";
import { HintFoxStore } from "../server/chat/hintfox/store";
import { DevLiveClient } from "../server/secretaryLab/devLiveClient";
import { AssistantsRuntime } from "../server/assistants/runtime";
import { voiceDay } from "../server/chat/voiceMonthly";
import { RATE_MICRO_MINUTE } from "../server/chat/hintfox/policy";

class Phone extends EventEmitter {
  readyState = 1; bufferedAmount = 0; frames: any[] = [];
  send(raw: string) {
    const e = JSON.parse(raw); if (e.type !== "audio.delta") this.frames.push(e);
    if (e.type === "ready") this.event({ type: "ready.ack", sessionId: e.sessionId });
  }
  event(e: any) { this.emit("message", Buffer.from(JSON.stringify(e)), false); }
  close() { this.readyState = 3; this.emit("close", 1000); }
}
async function main() {
  if (process.env.NODE_ENV !== "development" || process.env.REPLIT_DEPLOYMENT === "1" ||
      process.env.ASSISTANT_CARD_SMOKE !== "OWNER_APPROVED_SHARED_3_USD") throw Error("DEV_OPT_IN_REQUIRED");
  const dir = "generated-artifacts/hintfox-background-contract";
  const corrective = process.env.ASSISTANT_CARD_SMOKE_PHASE === "attached_fixture";
  const path = `${dir}/${corrective ? "card-result-corrected" : "card-result"}.json`;
  if (existsSync(path)) throw Error("NO_IMPLICIT_RETRY");
  const gate = JSON.parse(readFileSync(`${dir}/result.json`, "utf8"));
  if (gate.assertions.nativeBackgroundGate !== true || gate.usageUnknown || gate.heldMicroUsd) throw Error("NATIVE_GATE_NOT_CLEAR");
  mkdirSync(dir, { recursive: true });
  const prior = corrective ? JSON.parse(readFileSync(`${dir}/card-result.json`, "utf8")) : undefined;
  const out: any = { scope: "Dev_synthetic_real_Live_dispatcher_preparer_PG_rollback_not_iPhone",
    priorMicroUsd: gate.spentMicroUsd + (prior?.currentMicroUsd ?? 0),
    // Preserve the first failed attempt/envelope; no hidden reset or free retry.
    previousHeldMicroUsd: prior?.heldMicroUsd ?? 0, currentMicroUsd: 0, heldMicroUsd: 250000 + (prior?.heldMicroUsd ?? 0),
    capMicroUsd: 3000000, modelRounds: [], assertions: {} };
  const persist = () => writeFileSync(path, JSON.stringify(out, null, 2));
  const fixtures: Buffer[] = [];
  for (const input of ["Подготовь Кате карточку по задаче из чата. Пока помощник работает, давай поговорим.",
    "А пока скажи: сколько дней в неделе?"]) {
    const cost = input.length * 30;
    const r = await fetch("https://api.openai.com/v1/audio/speech", { method: "POST",
      headers: { Authorization: `Bearer ${process.env.OPENAI_API_KEY}`, "Content-Type": "application/json" },
      body: JSON.stringify({ model: "tts-1-hd", voice: "onyx", input, response_format: "pcm" }), signal: AbortSignal.timeout(20000) });
    if (!r.ok) throw Error(`TTS_HTTP_${r.status}_NO_RETRY`);
    const bytes = Buffer.from(await r.arrayBuffer());
    if (!bytes.length || bytes.length % 2 || bytes.length > 48000 * 12) throw Error("TTS_BOUND");
    fixtures.push(bytes); out.currentMicroUsd += cost; persist();
  }
  const pool = new Pool({ connectionString: process.env.DATABASE_URL, max: 1 }), db = await pool.connect();
  await db.query("BEGIN");
  let depth = 0, timer: ReturnType<typeof setInterval> | undefined;
  const query = (sql: string, p?: any[]) => sql === "BEGIN" ? db.query(`SAVEPOINT smoke_${++depth}`)
    : sql === "COMMIT" ? db.query(`RELEASE SAVEPOINT smoke_${depth--}`)
    : sql === "ROLLBACK" ? db.query(`ROLLBACK TO SAVEPOINT smoke_${depth--}`) : db.query(sql, p);
  const facade = { query, connect: async () => ({ query, release() {} }) } as unknown as Pool;
  const user = "assistant_smoke_" + randomUUID(), conversation = randomUUID(), sessionId = randomUUID();
  const phone = new Phone(), runtime = new AssistantsRuntime(facade);
  const realMeter = runtime.store.meter.bind(runtime.store);
  runtime.store.meter = task => {
    const meter = realMeter(task);
    return {
      reserve: async quote => {
        if (out.priorMicroUsd + out.currentMicroUsd + out.heldMicroUsd + quote.reserveMicro > out.capMicroUsd)
          throw Error("TEST_BUDGET_STOP");
        out.heldMicroUsd += quote.reserveMicro; persist();
        const id = await meter.reserve(quote);
        out.modelRounds.push({ id, held: quote.reserveMicro }); persist(); return id;
      },
      settle: async (id, receipt) => {
        await meter.settle(id, receipt);
        const row = out.modelRounds.find((x: any) => x.id === id);
        if (!row || row.settled) return;
        const usage: any = receipt?.usage;
        if (Number.isSafeInteger(usage?.input_tokens) && Number.isSafeInteger(usage?.output_tokens)) {
          row.cost = Math.ceil(usage.input_tokens * 2.5 + usage.output_tokens * 10);
          out.currentMicroUsd += row.cost; out.heldMicroUsd -= row.held;
        } else row.unknown = true;
        row.settled = true; persist();
      },
    };
  };
  let liveSeconds: number | undefined, segment = -1, cursor = 0;
  let session: HintFoxSession | undefined;
  try {
    await db.query(`INSERT INTO chat_conversations(id,user_id,client_request_id,input_hash,title,next_sequence)
      VALUES($1,$2,$3,'synthetic','Synthetic assistant rollback',2)`, [conversation, user, randomUUID()]);
    await db.query(`INSERT INTO chat_messages(id,user_id,conversation_id,sequence,client_request_id,input_hash,role,text,status,attachment_ids)
      VALUES($1,$2,$3,1,$4,'synthetic','user',$5,'complete','[]')`,
    [randomUUID(), user, conversation, randomUUID(),
      "Задача Кате: позвонить в Synthetic Repair по +12025550147. Узнать, делают ли диагностику генераторов. " +
      "Ничего не покупать и не назначать, только узнать и доложить. Первая фраза подтверждена владельцем: Do you diagnose generators? " +
      "Характеристики генератора для вопроса о виде услуги не нужны. Звони так с известным, неизвестное покажи в карточке."]);
    const row: any = { id: sessionId, user_id: user, conversation_id: conversation,
      state: "admitting", evidence: { contractVersion: 1, labSeries: "assistants-step1",
        phase: "attached", expiresAt: new Date(Date.now() + 120000).toISOString() } };
    await db.query(`INSERT INTO chat_agata_sessions
      (id,user_id,conversation_id,request_id,ticket_hash,day,state,agent_id,max_seconds,reserve_micro_usd,evidence)
      VALUES($1,$2,$3,$4,$5,$6,'admitting','hintfox-live-v1',180,0,$7)`,
    [sessionId, user, conversation, randomUUID(), randomUUID(), voiceDay(), JSON.stringify(row.evidence)]);
    session = new HintFoxSession(row, phone as any, new HintFoxStore(facade), (c, receive) =>
      new DevLiveClient(c, e => { if (e.type === "session.closed") liveSeconds = e.usage?.seconds; receive(e); }),
    async () => {}, runtime);
    session.attach(); phone.event({ type: "start", contractVersion: 1, sessionId });
    const begun = Date.now();
    const wait = async (test: () => boolean, timeout: number) => {
      const until = Date.now() + timeout;
      while (!test()) {
        if (Date.now() > until || Date.now() - begun > 100000 || phone.readyState !== 1) throw Error("SMOKE_TIMEOUT_OR_CLOSED");
        await sleep(100);
      }
    };
    await wait(() => phone.frames.some(e => e.type === "ready"), 12000);
    let seq = 0;
    timer = setInterval(() => {
      const bytes = Buffer.alloc(960);
      if (segment >= 0 && cursor < fixtures[segment].length) {
        fixtures[segment].copy(bytes, 0, cursor, cursor + 960); cursor += 960;
      }
      phone.event({ type: "audio.append", seq: seq++, audio: bytes.toString("base64") });
    }, 20);
    segment = 0; cursor = 0; await wait(() => cursor >= fixtures[0].length, 15000);
    await sleep(1600);
    segment = 1; cursor = 0; await wait(() => cursor >= fixtures[1].length, 12000);
    await wait(() => phone.frames.some(e => e.type === "assistant.case.updated"), 45000);
    const task = await runtime.store.get(user, conversation);
    const rows = (await db.query(`SELECT text,action,usage FROM chat_messages WHERE user_id=$1 AND usage ? 'assistantCase' ORDER BY sequence`, [user])).rows;
    out.cases = rows; out.assertions.caseReturned = !!task;
    out.assertions.cardReady = rows.some(x => x.action?.plan?.executor === "secretary");
    out.assertions.noUnexpectedClose = phone.readyState === 1;
    out.events = phone.frames;
    await sleep(1200);
  } catch (e) { out.failure = e instanceof Error ? e.message : "SMOKE_FAILED"; }
  finally {
    if (timer) clearInterval(timer);
    await session?.stop("user");
    // Drain model settlements before rolling back the ephemeral test data.
    for (let n = 0; n < 30 && out.modelRounds.some((x: any) => !x.settled); n++) await sleep(100);
    if (Number.isFinite(liveSeconds) && liveSeconds! >= 0 && liveSeconds! <= 180) {
      out.providerSeconds = liveSeconds; out.currentMicroUsd += Math.ceil(liveSeconds! / 60 * RATE_MICRO_MINUTE);
      out.heldMicroUsd -= 250000;
    } else out.liveUnknown = true;
    out.totalMicroUsd = out.priorMicroUsd + out.currentMicroUsd;
    out.events = phone.frames;
    persist(); await db.query("ROLLBACK"); db.release(); await pool.end();
    console.log(JSON.stringify(out, null, 2));
  }
  if (out.failure || !out.assertions.cardReady) process.exitCode = 1;
}
main().catch(e => { console.error(e instanceof Error ? e.message : "SMOKE_FAILED"); process.exitCode = 1; });
