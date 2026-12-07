/** Owner-approved $3 TOTAL, real native Live + Python/Responses + PG rollback.
 * Synthetic files/audio; no phone call, original owner data, schema change or production. */
import { EventEmitter } from "node:events";
import { randomUUID, createHash } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { execFileSync } from "node:child_process";
import { setTimeout as sleep } from "node:timers/promises";
import OpenAI from "openai";
import { withTableLab, appendLabMessage } from "./assistants-step3-fixture";
import { AssistantsRuntime } from "../server/assistants/runtime";
import { TablePython } from "../server/assistants/tablePython";
import { HintFoxSession } from "../server/chat/hintfox/session";
import { HintFoxStore } from "../server/chat/hintfox/store";
import { DevLiveClient } from "../server/secretaryLab/devLiveClient";
import { meteredUsageMicro } from "../server/chat/roundMeter";
import { XLSX_MIME } from "../server/tables/contracts";

class Phone extends EventEmitter {
  readyState = 1; bufferedAmount = 0; frames: any[] = []; audioPackets = 0;
  send(raw: string) { const e = JSON.parse(raw);
    if (e.type === "audio.delta") this.audioPackets++; else this.frames.push({ at: Date.now(), ...e });
    if (e.type === "ready") this.event({ type: "ready.ack", sessionId: e.sessionId });
  }
  event(e: any) { this.emit("message", Buffer.from(JSON.stringify(e)), false); }
  close() { this.readyState = 3; this.emit("close", 1000); }
}
const dir = "generated-artifacts/assistants-step3b";
const correction = process.argv.includes("--metadata-size-fix");
const diagnostic = process.argv.includes("--provider-diagnostic");
const shopsOnly = process.argv.includes("--shops-only");
const authorityFix = process.argv.includes("--file-authority-fix");
const path = `${dir}/${authorityFix ? "voice-acceptance" : shopsOnly ? "voice-final" : diagnostic ? "voice-diagnostic" : correction ? "voice-corrected" : "voice-result"}.json`;
const checksum = (b: Buffer) => createHash("sha256").update(b).digest("hex");
const xlsx = (row: unknown[]) => execFileSync("python", ["-c", `import sys,json
from openpyxl import Workbook
w=Workbook();s=w.active;s.title="Trip"
s.append(["Trip","Fuel gallons","Miles","Rate USD/mile"]);s.append(json.loads(sys.argv[1]))
w.save(sys.stdout.buffer)`, JSON.stringify(row)], { timeout: 15000 });
async function main() {
  if (process.env.NODE_ENV !== "development" || process.env.REPLIT_DEPLOYMENT === "1" ||
    process.env.ASSISTANTS_STEP3B_SMOKE !== "OWNER_APPROVED_SHARED_3_USD" || existsSync(path)) throw Error("DEV_ONCE_OPT_IN_REQUIRED");
  const probe = JSON.parse(readFileSync("generated-artifacts/assistants-step3b-probe.json", "utf8"));
  if (!probe.pass || probe.heldMicroUsd) throw Error("CONTRACT_NOT_GREEN");
  const prior = authorityFix ? JSON.parse(readFileSync(`${dir}/voice-final.json`, "utf8"))
    : shopsOnly ? JSON.parse(readFileSync(`${dir}/voice-diagnostic.json`, "utf8"))
    : diagnostic ? JSON.parse(readFileSync(`${dir}/voice-corrected.json`, "utf8"))
    : correction ? JSON.parse(readFileSync(`${dir}/voice-result.json`, "utf8")) : probe;
  if (correction && (prior.heldMicroUsd || prior.unknown || prior.pass || prior.failure !== "SCENARIO_ACCEPTANCE_FAILED_NO_RETRY"))
    throw Error("CORRECTION_REQUIRES_KNOWN_CLOSED_FIRST_ATTEMPT");
  if (diagnostic && (prior.failure !== "SCENARIO_ACCEPTANCE_FAILED_NO_RETRY" ||
    prior.scenarios?.[0]?.text?.includes("ASSISTANT_FAILED") !== true || prior.heldMicroUsd !== 76120))
    throw Error("DIAGNOSTIC_PHASE_REQUIRES_EXACT_RECORDED_FAILURE");
  if (shopsOnly && (prior.failure !== "inconsistent types deduced for parameter $3" ||
    prior.heldMicroUsd || prior.unknown || prior.scenarios?.[0]?.pass !== true))
    throw Error("SHOPS_ONLY_REQUIRES_GREEN_FIRST_SCENARIO_AND_KNOWN_CLOSED_LIVE");
  if (authorityFix && (prior.heldMicroUsd || prior.unknown || prior.scenarios?.[1]?.text?.includes("Подтвердите") !== true))
    throw Error("AUTHORITY_FIX_REQUIRES_RECORDED_FALSE_CONFIRMATION");
  mkdirSync(dir, { recursive: true });
  const out: any = { scope: "Dev_real_native_voice_TTS_Python_Responses_PG_rollback_not_iPhone",
    capMicroUsd: 3000000, spentMicroUsd: prior.spentMicroUsd + (diagnostic ? prior.heldMicroUsd : 0), heldMicroUsd: 0,
    historicalUnknownEstimateMicroUsd: diagnostic ? prior.heldMicroUsd : prior.historicalUnknownEstimateMicroUsd ?? 0,
    priorSpentMicroUsd: prior.spentMicroUsd, rounds: [], containers: [],
    scenarios: shopsOnly ? prior.scenarios.map((s: any) => ({ ...s, carriedFrom: "voice-diagnostic.json" })) : [] };
  const persist = () => writeFileSync(path, JSON.stringify(out, null, 2));
  const hold = (micro: number) => {
    if (out.unknown || out.spentMicroUsd + out.heldMicroUsd + micro > out.capMicroUsd) throw Error("TEST_BUDGET_STOP");
    out.heldMicroUsd += micro; persist();
  };
  const pay = (held: number, cost: number) => { out.heldMicroUsd -= held; out.spentMicroUsd += cost; persist(); };
  const utterances = ["Сравни отчёт фирмы с нашим планом по топливу и милям, что сказать диспетчеру?",
    "Сделай таблицу: магазины массажных столов, цена, отзывы; добавь колонку доставка."];
  const api = new OpenAI({ maxRetries: 0 }), audio: Buffer[] = [];
  try {
    for (const input of utterances) {
      const quote = input.length * 30; hold(quote);
      const r = await api.audio.speech.create({ model: "tts-1-hd", voice: "onyx", input, response_format: "pcm" });
      audio.push(Buffer.from(await r.arrayBuffer())); pay(quote, quote);
    }
    await withTableLab(async l => {
      const objects = (l.tables as any).objects;
      // Existing fixture books have irrelevant schema; do not make the model choose them.
      l.tables.store.list = async () => ({ books: [] }) as any;
      const bytes = [xlsx(["T001", 112, 1100, 2]), xlsx(["T001", 100, 1000, 2.1])];
      for (let i = 0; i < 2; i++) {
        await objects.uploadFromBytes(`synthetic/${i}`, bytes[i]);
        await l.pool.query("UPDATE chat_attachments SET name=$2,size=$3,mime_type=$4 WHERE id=$1",
          [l.attachmentIds[i], i ? "our-plan.xlsx" : "company-report.xlsx", bytes[i].length, XLSX_MIME]);
        writeFileSync(`${dir}/${i ? "plan" : "company"}.xlsx`, bytes[i]);
      }
      await l.pool.query("UPDATE chat_messages SET text=$2 WHERE id=$1", [l.source, utterances[0]]);
      const runtime = new AssistantsRuntime(l.pool);
      (runtime as any).tableService = l.tables;
      const python = new TablePython(l.tables, runtime.store, api, objects);
      (runtime as any).python = python;
      const realCharge = runtime.store.containerCharge.bind(runtime.store);
      const realFailure = runtime.store.pythonFailure.bind(runtime.store);
      runtime.store.pythonFailure = async (task, details) => {
        await realFailure(task, details); out.providerFailure = details; persist();
      };
      runtime.store.containerCharge = async (task, state, containerId) => {
        if (state === "attempt") hold(30000);
        await realCharge(task, state, containerId);
        if (state === "created") pay(30000, 30000);
        if (state === "rejected") pay(30000, 0);
        if (state === "unknown") out.unknown = true;
        out.containers.push({ case: task.id, state, containerId }); persist();
      };
      const realMeter = runtime.store.meter.bind(runtime.store);
      runtime.store.meter = task => {
        const real = realMeter(task);
        return { reserve: async quote => { hold(quote.reserveMicro); const id = await real.reserve(quote);
          out.rounds.push({ id, held: quote.reserveMicro }); persist(); return id; },
        settle: async (id, receipt) => { await real.settle(id, receipt);
          const r = out.rounds.find((x: any) => x.id === id); if (!r || r.settled) return;
          const cost = meteredUsageMicro(receipt?.usage); r.settled = true;
          if (cost === null) out.unknown = true;
          else { r.usage = receipt?.usage; r.cost = cost; pay(r.held, cost); } persist(); } };
      };
      const evidence = { contractVersion: 1, labSeries: "assistants-step3b", phase: "attached",
        expiresAt: new Date(Date.now() + 180000).toISOString() };
      await l.pool.query("UPDATE chat_agata_sessions SET state='admitting',evidence=$2 WHERE id=$1", [l.session, evidence]);
      const row: any = { id: l.session, user_id: l.user, conversation_id: l.conversation, state: "admitting", max_seconds: 180, evidence };
      const phone = new Phone(); let providerSeconds: number | undefined, timer: ReturnType<typeof setInterval> | undefined;
      let selected = -1, cursor = 0, seq = 0;
      hold(250000);
      const voice = new HintFoxSession(row, phone as any, new HintFoxStore(l.pool), (c, receive) =>
        new DevLiveClient(c, e => { if (e.type === "session.closed") providerSeconds = e.usage?.seconds; receive(e); }),
        async () => {}, runtime);
      const begun = Date.now();
      const wait = async (f: () => boolean | Promise<boolean>, ms: number) => {
        const end = Date.now() + ms;
        while (!await f()) { if (Date.now() > end || Date.now() - begun > 165000 || phone.readyState !== 1)
          throw Error("VOICE_TIMEOUT_OR_CLOSED"); await sleep(100); }
      };
      try {
        voice.attach(); phone.event({ type: "start", contractVersion: 1, sessionId: l.session });
        await wait(() => phone.frames.some(e => e.type === "ready"), 15000);
        timer = setInterval(() => {
          const b = Buffer.alloc(960);
          if (selected >= 0 && cursor < audio[selected].length) { audio[selected].copy(b, 0, cursor, cursor + 960); cursor += 960; }
          phone.event({ type: "audio.append", seq: seq++, audio: b.toString("base64") });
        }, 20);
        const originals = l.attachmentIds.map((id, i) => ({ id, bytes: bytes[i] }));
        for (let n = shopsOnly ? 1 : 0; n < 2; n++) {
          if (n === 1) {
            const csv = Buffer.from("Магазин,Цена USD,Отзывы,Источник\nSynthetic A,129.99,4.2/5,Синтетика не реальные магазины\nSynthetic B,249.50,4.5/5,Синтетика не реальные магазины\n");
            const a = await python.files.upload(l.user, { clientRequestId: randomUUID(), name: "synthetic-shops.csv",
              mimeType: "text/csv", dataBase64: csv.toString("base64") });
            originals.push({ id: a.attachment.id, bytes: csv });
            await appendLabMessage(l.pool, l.user, l.conversation, utterances[n], [a.attachment.id]);
          }
          const seen = phone.frames.filter(e => e.type === "assistant.case.updated").length, start = Date.now();
          selected = n; cursor = 0; await wait(() => cursor >= audio[n].length, 18000);
          await wait(() => phone.frames.filter(e => e.type === "assistant.case.updated").length > seen, 85000);
          const event = phone.frames.filter(e => e.type === "assistant.case.updated").at(-1);
          const task = await runtime.store.get(l.user, l.conversation, event.caseId);
          const message = (await l.pool.query("SELECT text,attachment_ids FROM chat_messages WHERE id=$1", [event.caseId])).rows[0];
          const result: any = { index: n, state: task?.state, ms: Date.now() - start, text: message?.text,
            eventCount: phone.frames.filter(e => e.type === "assistant.case.updated" && e.caseId === event.caseId).length, files: [] };
          for (const id of message?.attachment_ids ?? []) {
            const f = await python.files.download(l.user, id);
            const filename = `${dir}/result-${n}-${f.attachment.name}`; writeFileSync(filename, f.bytes);
            const cells = JSON.parse(execFileSync("python", ["-c", `import sys,json,csv
from openpyxl import load_workbook
p=sys.argv[1]
if p.endswith(".xlsx"):
 w=load_workbook(p,data_only=True);rows=[list(r) for s in w for r in s.values]
else:
 with open(p,encoding="utf-8-sig") as f: rows=list(csv.reader(f))
print(json.dumps(rows,ensure_ascii=False,default=str))`, filename], { encoding: "utf8", timeout: 15000 }));
            result.files.push({ id, name: f.attachment.name, cells });
          }
          const flat = result.files.flatMap((f: any) => f.cells.flat()), nums = flat.map(Number);
          result.pass = task?.state === "ready" && result.eventCount === 1 && result.files.length > 0 &&
            (n === 0 ? nums.includes(12) && nums.includes(100) && nums.includes(1100)
              : flat.some((c: any) => /доставк|delivery/i.test(String(c))) && nums.includes(129.99) && nums.includes(249.5));
          out.scenarios.push(result); persist();
          if (!result.pass) throw Error("SCENARIO_ACCEPTANCE_FAILED_NO_RETRY");
          await sleep(1200);
        }
        out.originalsUnchanged = true;
        for (const original of originals) {
          const a = await python.files.download(l.user, original.id);
          if (checksum(a.bytes) !== checksum(original.bytes)) out.originalsUnchanged = false;
        }
        out.noUnexpectedClose = phone.readyState === 1; out.audioPackets = phone.audioPackets;
        out.noForbiddenSQL = !l.sql.some(s => /^\s*(ALTER|DROP|DELETE|CREATE)\b/i.test(s));
        out.containerLedger = (await l.pool.query("SELECT evidence->'tableContainers' AS costs FROM chat_agata_sessions WHERE id=$1", [l.session])).rows[0]?.costs;
      } finally {
        if (timer) clearInterval(timer); await voice.stop("user");
        for (const c of Array.from((runtime as any).running.values()) as AbortController[]) c.abort();
        while ((runtime as any).running.size) await sleep(50);
        if (Number.isFinite(providerSeconds) && providerSeconds! <= 240) {
          out.providerSeconds = providerSeconds; pay(250000, Math.ceil(providerSeconds! * 50000 / 60));
        } else out.unknown = true;
        out.events = phone.frames; persist();
      }
    });
    out.pass = out.scenarios.length === 2 && out.scenarios.every((s: any) => s.pass) &&
      out.originalsUnchanged && out.noUnexpectedClose && out.noForbiddenSQL && !out.unknown && out.heldMicroUsd === 0;
  } catch (e) { out.failure = e instanceof Error ? e.message : "SMOKE_FAILED"; }
  finally { out.rolledBack = true; persist(); }
  console.log(JSON.stringify({ pass: out.pass, failure: out.failure, spentMicroUsd: out.spentMicroUsd,
    heldMicroUsd: out.heldMicroUsd, scenarios: out.scenarios.map((s: any) => ({ index: s.index, pass: s.pass, state: s.state })) }));
  if (!out.pass) process.exitCode = 1;
}
main().catch(e => { console.error(String(e.message).replace(/\bsk-[A-Za-z0-9_-]+/g, "[REDACTED]")); process.exitCode = 1; });
