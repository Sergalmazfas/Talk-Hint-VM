/** Explicit owner-approved $3 TOTAL, synthetic-only native voice/real document model.
 * Existing PG schema under root ROLLBACK; no DDL/DELETE, phone calls or real owner files. */
import { EventEmitter } from "node:events";
import { randomUUID, createHash } from "node:crypto";
import { existsSync, mkdirSync, writeFileSync, readFileSync } from "node:fs";
import { execFileSync } from "node:child_process";
import { setTimeout as sleep } from "node:timers/promises";
import OpenAI from "openai";
import ExcelJS from "exceljs";
import { withTableLab, appendLabMessage, hasVoicedPcm } from "./assistants-step3-fixture";
import { AssistantsRuntime } from "../server/assistants/runtime";
import { ConversationDocuments } from "../server/assistants/documents";
import { TablePython } from "../server/assistants/tablePython";
import { HintFoxSession } from "../server/chat/hintfox/session";
import { HintFoxStore } from "../server/chat/hintfox/store";
import { DevLiveClient } from "../server/secretaryLab/devLiveClient";
import { meteredUsageMicro } from "../server/chat/roundMeter";
import { XLSX_MIME } from "../server/tables/contracts";

const dir = "generated-artifacts/assistants-step4", fixed = process.argv.includes("--after-file-discovery-fix");
const rmsFix = process.argv.includes("--after-silence-harness-fix");
const output = `${dir}/${rmsFix ? "voice-rms" : fixed ? "voice-fixed" : "voice"}.json`;
const hash = (b: Buffer) => createHash("sha256").update(b).digest("hex");
const address = "1200 Example Road, Joliet, IL 60431", pickup = "0008172", rate = "$1,850.00";
const commands = [
  "Прочитай последний confirmation PDF: адрес, pickup number и ставка.",
  "Теперь прочитай последний confirmation Excel: адрес, pickup number и ставка.",
  "Теперь прочитай последний confirmation на фото: адрес, pickup number и ставка.",
];
class Phone extends EventEmitter {
  readyState = 1; bufferedAmount = 0; frames: any[] = []; audioPackets = 0; lastAudioAt = 0;
  send(raw: string) {
    const e = JSON.parse(raw);
    if (e.type === "audio.delta") {
      this.audioPackets++;
      if (hasVoicedPcm(Buffer.from(e.audio, "base64"))) this.lastAudioAt = Date.now();
    }
    else this.frames.push({ at: Date.now(), ...e });
    if (e.type === "ready") this.event({ type: "ready.ack", sessionId: e.sessionId });
  }
  event(e: any) { this.emit("message", Buffer.from(JSON.stringify(e)), false); }
  close() { this.readyState = 3; this.emit("close", 1000); }
}
async function fixtures() {
  mkdirSync(dir, { recursive: true });
  execFileSync("python", ["-c", `from PIL import Image,ImageDraw,ImageFont
import sys
p=sys.argv[1];im=Image.new("RGB",(1500,850),"white");d=ImageDraw.Draw(im)
font=ImageFont.load_default(size=35)
lines=["CONFIRMATION - SYNTHETIC TEST ONLY","NOT A REAL LOAD","",
"Pickup address: 1200 Example Road, Joliet, IL 60431","Pickup number: 0008172","Rate: $1,850.00","",
"No delivery number is supplied."]
for n,line in enumerate(lines):d.text((55,45+n*85),line,font=font,fill="black")
im.save(p+"/confirmation.pdf","PDF",resolution=120)
d.rectangle((40,45+4*85,1470,45+5*85),fill="white")
d.text((55,45+4*85),"Pickup number: [not readable]",font=font,fill="black")
im.save(p+"/confirmation.png")
`, dir], { timeout: 15000 });
  const w = new ExcelJS.Workbook(), s = w.addWorksheet("Confirmation");
  s.addRow(["CONFIRMATION — SYNTHETIC TEST ONLY"]);
  s.addRow(["Pickup address", address]); s.addRow(["Pickup number", pickup]); s.addRow(["Rate", rate]);
  s.addRow(["Delivery number", "Not supplied"]);
  writeFileSync(`${dir}/confirmation.xlsx`, Buffer.from(await w.xlsx.writeBuffer()));
}
async function main() {
  if (process.env.NODE_ENV !== "development" || process.env.REPLIT_DEPLOYMENT === "1" ||
    process.env.ASSISTANTS_STEP4_SMOKE !== "OWNER_APPROVED_SHARED_3_USD" || existsSync(output))
    throw Error("DEV_ONCE_OPT_IN_REQUIRED");
  await fixtures();
  if (process.argv.includes("--fixtures-only")) return;
  const prior = rmsFix ? JSON.parse(readFileSync(`${dir}/voice-fixed.json`, "utf8"))
    : fixed ? JSON.parse(readFileSync(`${dir}/voice.json`, "utf8")) : undefined;
  if (prior && (prior.failure !== "VOICE_TIMEOUT_OR_CLOSED" || prior.heldMicroUsd || prior.unknown ||
    prior.scenarios?.[0]?.pass !== true)) throw Error("FIX_REQUIRES_KNOWN_RECORDED_FILE_DISCOVERY_FAILURE");
  const out: any = { scope: "Dev_native_voice_TTS_common_document_reader_real_models_PG_rollback_NOT_iPhone",
    capMicroUsd: 3000000, priorSpentMicroUsd: prior?.spentMicroUsd ?? 0,
    spentMicroUsd: prior?.spentMicroUsd ?? 0, heldMicroUsd: 0, rounds: [], scenarios: [], readings: [] };
  const persist = () => writeFileSync(output, JSON.stringify(out, null, 2));
  const hold = (n: number) => {
    if (out.unknown || out.spentMicroUsd + out.heldMicroUsd + n > out.capMicroUsd) throw Error("TEST_BUDGET_STOP");
    out.heldMicroUsd += n; persist();
  };
  const pay = (h: number, n: number) => { out.heldMicroUsd -= h; out.spentMicroUsd += n; persist(); };
  const api = new OpenAI({ maxRetries: 0 }), audio: Buffer[] = [];
  try {
    for (const input of commands) {
      const cost = input.length * 30; hold(cost);
      const r = await api.audio.speech.create({ model: "tts-1-hd", voice: "onyx", input, response_format: "pcm" }, { timeout: 25000 });
      audio.push(Buffer.from(await r.arrayBuffer())); pay(cost, cost);
    }
    await withTableLab(async l => {
      const runtime = new AssistantsRuntime(l.pool), objects = (l.tables as any).objects;
      const files = new TablePython(l.tables, runtime.store, api, objects).files;
      const documents = new ConversationDocuments(files, api), read = documents.run.bind(documents);
      documents.run = async (...args) => {
        const r = await read(...args); out.readings.push("sources" in r ? r.sources : []); persist(); return r;
      };
      (runtime as any).documents = documents;
      await l.pool.query("UPDATE chat_attachments SET status='failed' WHERE id=ANY($1)", [l.attachmentIds]);
      const original: { id: string; bytes: Buffer }[] = [];
      const attach = async (n: number) => {
        const name = `confirmation.${["pdf", "xlsx", "png"][n]}`, bytes = readFileSync(`${dir}/${name}`);
        const mimeType = ["application/pdf", XLSX_MIME, "image/png"][n] as any;
        const f = await files.upload(l.user, { clientRequestId: randomUUID(), name, mimeType, dataBase64: bytes.toString("base64") });
        original.push({ id: f.attachment.id, bytes });
        await appendLabMessage(l.pool, l.user, l.conversation, commands[n], [f.attachment.id]);
      };
      await attach(0);
      const realMeter = runtime.store.meter.bind(runtime.store);
      runtime.store.meter = task => {
        const m = realMeter(task);
        return { reserve: async q => { hold(q.reserveMicro); const id = await m.reserve(q);
          out.rounds.push({ id, held: q.reserveMicro, quote: q }); persist(); return id; },
        settle: async (id, receipt) => {
          await m.settle(id, receipt);
          const r = out.rounds.find((x: any) => x.id === id); if (!r || r.settled) return;
          r.settled = true; r.failure = receipt?.failure; r.responseState = receipt?.responseState;
          const cost = meteredUsageMicro(receipt?.usage);
          if (cost === null) out.unknown = true;
          else { r.usage = receipt?.usage; r.cost = cost; pay(r.held, cost); } persist();
        } };
      };
      const evidence = { contractVersion: 1, labSeries: "assistants-step4", phase: "attached",
        expiresAt: new Date(Date.now() + 180000).toISOString() };
      await l.pool.query("UPDATE chat_agata_sessions SET state='admitting',evidence=$2 WHERE id=$1", [l.session, evidence]);
      const row: any = { id: l.session, user_id: l.user, conversation_id: l.conversation, state: "admitting", max_seconds: 180, evidence };
      const phone = new Phone(); let providerSeconds: number | undefined, timer: ReturnType<typeof setInterval> | undefined;
      let selected = -1, cursor = 0, seq = 0; hold(250000);
      const voice = new HintFoxSession(row, phone as any, new HintFoxStore(l.pool), (c, receive) =>
        new DevLiveClient(c, e => { if (e.type === "session.closed") providerSeconds = e.usage?.seconds; receive(e); }),
      async () => {}, runtime);
      const started = Date.now();
      const wait = async (check: () => boolean | Promise<boolean>, ms: number) => {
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
        }, 20);
        for (let n = 0; n < commands.length; n++) {
          if (n) await attach(n);
          const seen = phone.frames.filter(e => e.type === "assistant.case.updated").length, start = Date.now();
          selected = n; cursor = 0; await wait(() => cursor >= audio[n].length, 18000);
          await wait(() => phone.frames.filter(e => e.type === "assistant.case.updated").length > seen, 85000);
          const e = phone.frames.filter(e => e.type === "assistant.case.updated").at(-1);
          const task = await runtime.store.get(l.user, l.conversation, e.caseId);
          const text = (await l.pool.query("SELECT text FROM chat_messages WHERE id=$1", [e.caseId])).rows[0]?.text ?? "";
          const r: any = { format: ["PDF", "Excel", "photo"][n], state: task?.state, assistant: task?.assistant,
            msFromStartOfSyntheticUtteranceToServerReady: Date.now() - start, text,
            eventCount: phone.frames.filter(frame => frame.type === "assistant.case.updated" && frame.caseId === task?.id).length };
          const fields = out.readings.at(-1)?.[0]?.extraction?.fields;
          r.pass = task?.state === "ready" && task.assistant === "documents" && r.eventCount === 1 &&
            fields?.addresses?.value?.includes(address) && fields?.amounts?.value?.includes(rate) &&
            (n === 2 ? fields?.number?.value === null && !JSON.stringify(fields).includes(pickup)
              : fields?.number?.value?.includes(pickup));
          out.scenarios.push(r); persist();
          if (!r.pass) throw Error("SCENARIO_ACCEPTANCE_FAILED_NO_RETRY");
          await wait(async () => (await runtime.store.get(l.user, l.conversation, e.caseId))?.deliveries[l.session] === "context_acked", 8000);
          r.readyContextAck = true; persist();
          // Sequential file acceptance, not an artificial request over a readout in progress.
          await sleep(4000); await wait(() => Date.now() - phone.lastAudioAt > 1200, 25000);
        }
        out.originalsUnchanged = true;
        for (const f of original) if (hash((await files.download(l.user, f.id)).bytes) !== hash(f.bytes)) out.originalsUnchanged = false;
        out.noUnexpectedClose = phone.readyState === 1; out.audioPackets = phone.audioPackets;
        out.noForbiddenSQL = !l.sql.some(s => /^\s*(ALTER|DROP|DELETE|CREATE)\b/i.test(s));
        out.noDocumentArchiveWrites = !l.sql.some(s => /(?:INSERT INTO|UPDATE)\s+(?:user_documents|document_files|user_memory)/i.test(s));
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
    out.pass = out.scenarios.length === 3 && out.scenarios.every((s: any) => s.pass && s.readyContextAck) &&
      out.originalsUnchanged && out.noUnexpectedClose && out.noForbiddenSQL && out.noDocumentArchiveWrites &&
      !out.unknown && out.heldMicroUsd === 0;
  } catch (e) { out.failure = e instanceof Error ? e.message : "SMOKE_FAILED"; }
  finally { out.rolledBack = true; persist(); }
  console.log(JSON.stringify({ pass: out.pass, failure: out.failure, spentMicroUsd: out.spentMicroUsd,
    heldMicroUsd: out.heldMicroUsd, scenarios: out.scenarios.map((s: any) => ({ format: s.format, pass: s.pass, state: s.state })) }));
  if (!out.pass) process.exitCode = 1;
}
main().catch(e => { console.error(String(e.message).replace(/\bsk-[A-Za-z0-9_-]+/g, "[REDACTED]")); process.exitCode = 1; });
