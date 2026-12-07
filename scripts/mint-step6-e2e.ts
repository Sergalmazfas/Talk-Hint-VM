/** Owner-approved existing-schema Dev lab. Real fronts, dispatcher, helpers,
 * code/files/Google/web; synthetic Retell ASR/response frames, NOT acoustic TTS.
 * All application DB rows under the existing lab's root ROLLBACK. No DDL. */
import { randomUUID } from "node:crypto";
import { EventEmitter } from "node:events";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { setTimeout as sleep } from "node:timers/promises";
import ExcelJS from "exceljs";
import { withTableLab, appendLabMessage } from "./assistants-step3-fixture";
import { Step6Budget } from "./mint-step6-budget";
import { AssistantsRuntime } from "../server/assistants/runtime";
import { ResponsesChatProvider } from "../server/chat/provider";
import { ChatService } from "../server/chat/service";
import { ChatRepository } from "../server/chat/repository";
import { AgataBridge } from "../server/chat/agata/bridge";
import { AgataStore } from "../server/chat/agata/store";
import { TablePython } from "../server/assistants/tablePython";
import { ConversationDocuments } from "../server/assistants/documents";
import { importFile } from "../server/tables/files";
import { XLSX_MIME } from "../server/tables/contracts";
import { CallPlanStore } from "../server/callPlans/store";
import { caseVoiceNotice } from "../server/assistants/notice";
import type { ChatRoundMeter } from "../server/chat/roundMeter";

const output = process.argv.find(x => x.startsWith("--output="))?.slice(9) ??
  "generated-artifacts/mint-step6/e2e.json";
if (process.env.NODE_ENV !== "development" || process.env.REPLIT_DEPLOYMENT === "1" ||
    process.env.MINT_STEP6_E2E !== "OWNER_APPROVED_REMAINING_2_987583_USD" || existsSync(output))
  throw Error("DEV_ONCE_APPROVAL_REQUIRED");
const old = JSON.parse(readFileSync("generated-artifacts/mint-step6/probe.json", "utf8"));
if (old.usedMicro !== 12417 || old.unknown || old.heldMicro) throw Error("UNRECONCILED_PRIOR");
const priorPath = process.argv.find(x => x.startsWith("--prior="))?.slice(8);
const priorHoldConservative = Number(process.argv.find(x => x.startsWith("--prior-hold-conservative-micro="))?.slice(32) ?? 0);
const skip = new Set((process.argv.find(x => x.startsWith("--skip="))?.slice(7) ?? "").split(",").filter(Boolean));
const state: any = { scope: "Dev real PG/front/dispatcher/helpers, synthetic Retell protocol, NOT device audio",
  rows: [], receipts: {}, rolledBack: false };
mkdirSync("generated-artifacts/mint-step6", { recursive: true });
const save = () => writeFileSync(output, JSON.stringify(state, null, 2));
const budget = new Step6Budget(save); state.receipts = budget.state;
if (priorPath) {
  const prior = JSON.parse(readFileSync(priorPath, "utf8"));
  const holdOk = !prior.receipts?.heldMicro || (priorHoldConservative >= prior.receipts.heldMicro);
  if (prior.receipts?.unknown || !holdOk ||
    !prior.receipts?.rounds.every((r: any) => r.settled)) throw Error("UNKNOWN_PRIOR_NO_RETRY");
  const carried = prior.receipts.spentMicro + (prior.receipts.heldMicro ? priorHoldConservative : 0);
  budget.state.spentMicro = carried;
  budget.state.priorMicro = carried;
  state.priorRun = priorPath;
  if (prior.receipts.heldMicro) {
    state.priorHeldMicro = prior.receipts.heldMicro;
    state.priorHeldConservativeMicro = priorHoldConservative;
  }
}
save();
const scenarios = ["grace", "cab", "hint", "massage", "confirmation"] as const;
type Scenario = typeof scenarios[number];
let label = "";
const baseProvider = new ResponsesChatProvider();
// Only test budget instrumentation; requests, tools, streaming and persistence unchanged.
const provider = { available: () => baseProvider.available(),
  generate: (...args: Parameters<ResponsesChatProvider["generate"]>) => {
    if (!args[7]) args[7] = budget.meter(`${label}:text-front`);
    return baseProvider.generate(...args);
  } };
const xlsx = async (rows: any[][]) => {
  const book = new ExcelJS.Workbook(), sheet = book.addWorksheet("Data");
  rows.forEach(row => sheet.addRow(row));
  return Buffer.from(await book.xlsx.writeBuffer());
};
const check = (condition: unknown, code: string): asserts condition => { if (!condition) throw Error(code); };
const selected = process.argv.find(x => x.startsWith("--only="))?.slice(7);
async function run(persona: "text" | "agata", name: Scenario) {
  await withTableLab(async lab => {
    const row: any = { persona, name, phases: [], pass: false }; state.rows.push(row); save();
    const repo = new ChatRepository(lab.pool);
    const objects = (lab.tables as any).objects;
    const files = new ChatService(repo, provider, objects);
    const runtime = new AssistantsRuntime(lab.pool, repo, baseProvider, lab.tables);
    const python = new TablePython(lab.tables, runtime.store, undefined, objects);
    (runtime as any).python = python;
    (runtime as any).documents = new ConversationDocuments(files);
    const service = new ChatService(repo, provider, objects); service.assistants = runtime;
    const meter = runtime.store.meter.bind(runtime.store);
    runtime.store.meter = task => budget.meter(`${label}:${task.assistant ?? "dispatcher"}`, meter(task));
    const container = runtime.store.containerCharge.bind(runtime.store);
    runtime.store.containerCharge = async (task, status, id) => {
      const key = `container:${task.id}:${task.generation}`;
      if (status === "attempt") budget.fee(key, 30000, "attempt");
      await container(task, status, id);
      if (status !== "attempt") budget.fee(key, 30000,
        status === "created" ? "reported" : status);
    };
    const maps = runtime.store.mapsCharge.bind(runtime.store);
    runtime.store.mapsCharge = async (task, key, cost, status) => {
      if (status === "attempt") budget.fee(key, cost, status);
      await maps(task, key, cost, status);
      if (status !== "attempt") budget.fee(key, cost, status);
    };
    const web = runtime.store.webCharge.bind(runtime.store);
    runtime.store.webCharge = async (task, status, calls) => {
      const key = `web:${task.id}:${task.generation}`;
      if (status === "attempt") budget.fee(key, 40000, status);
      await web(task, status, calls);
      if (status !== "attempt") budget.fee(key, status === "reported" ? calls! * 10000 : 40000, status);
    };
    const upload = async (filename: string, bytes: Buffer) => (await files.upload(lab.user, {
      clientRequestId: randomUUID(), name: filename, mimeType: XLSX_MIME,
      dataBase64: bytes.toString("base64"),
    } as any)).attachment.id;
    await lab.pool.query("UPDATE users SET user_context=$2 WHERE id=$1", [lab.user, JSON.stringify({
      about: "Synthetic owner: Freightliner Cascadia 2021, truck TR-204. Номер владельца +12025550100.",
    })]);
    const evidence = { joined: true, language: "ru", retellReserveMicroUsd: 0 };
    await lab.pool.query(`UPDATE chat_agata_sessions SET agent_id='agata-synthetic',state='active',
      max_seconds=900,evidence=$2,ended_at=NULL WHERE id=$1`, [lab.session, evidence]);
    const session = (await lab.pool.query("SELECT * FROM chat_agata_sessions WHERE id=$1", [lab.session])).rows[0];
    const agataStore = new AgataStore(lab.pool), agataMeter = agataStore.modelMeter.bind(agataStore);
    agataStore.modelMeter = (...args) => budget.meter(`${label}:agata-front`, agataMeter(...args));
    const socket = Object.assign(new EventEmitter(), { readyState: 1, frames: [] as any[],
      send(raw: string) { this.frames.push(JSON.parse(raw)); },
      close() { this.readyState = 3; } });
    const bridge = persona === "agata" ? new AgataBridge(socket as any, session, service, agataStore,
      { stop: async () => {}, get: async () => { throw Error("NO_REAL_RETELL_IN_SYNTHETIC_LAB"); } } as any) : undefined;
    let responseId = 0, transcript: Array<{ role: "user" | "agent"; content: string }> = [];
    const pauseIdle = () => { if (bridge) { clearTimeout((bridge as any).idle); clearTimeout((bridge as any).deadline); } };
    const voiceTurn = async (text: string) => {
      check(bridge, "VOICE_FRONT_NOT_CREATED");
      transcript.push({ role: "user", content: text }); const id = ++responseId, start = socket.frames.length;
      await bridge.event({ interaction_type: "response_required", response_id: id, transcript });
      const end = Date.now() + 85000;
      while (!socket.frames.slice(start).some(f => f.response_type === "response" && f.response_id === id && f.content_complete)) {
        if (Date.now() > end || socket.readyState !== 1 || budget.state.unknown) throw Error("AGATA_FRONT_NOT_COMPLETED");
        await sleep(80);
      }
      const words = socket.frames.slice(start).filter(f => f.response_type === "response" && f.response_id === id)
        .map(f => f.content).join("");
      if (words) transcript.push({ role: "agent", content: words });
      await bridge.event({ interaction_type: "update_only", transcript, turntaking: "agent_turn" });
      return words;
    };
    const phase = async (title: string, text: string, expected: string, attachmentIds: string[] = []) => {
      label = `${persona}:${name}:${title}`;
      const before = await lab.pool.query(`SELECT id,usage->'assistantCase'->>'generation' AS generation
        FROM chat_messages WHERE conversation_id=$1 AND usage ? 'assistantCase'`, [lab.conversation]);
      const seen = new Map(before.rows.map((r: any) => [r.id, Number(r.generation)]));
      if (attachmentIds.length) await appendLabMessage(lab.pool, lab.user, lab.conversation,
        "Синтетические файлы, отправлены владельцем для текущей проверки.", attachmentIds);
      const began = Date.now();
      if (bridge) await voiceTurn(text);
      else {
        const pair = await service.send(lab.user, lab.conversation, { clientRequestId: randomUUID(),
          text, language: "ru", attachmentIds }, true, true);
        while (["queued", "generating"].includes((await repo.one(lab.user, lab.conversation, pair.reply.id)).status)) {
          if (Date.now() - began > 85000 || budget.state.unknown) throw Error("TEXT_FRONT_NOT_COMPLETED");
          await sleep(80);
        }
      }
      let task: any, lastTalk = Date.now();
      while (Date.now() - began < 210000) {
        if (budget.state.unknown) throw Error("UNKNOWN_USAGE_STOP");
        const rows = await lab.pool.query(`SELECT id FROM chat_messages WHERE conversation_id=$1
          AND usage ? 'assistantCase' ORDER BY sequence DESC`, [lab.conversation]);
        for (const candidate of rows.rows) {
          const current = await runtime.store.get(lab.user, lab.conversation, candidate.id);
          if (current && (!seen.has(current.id) || current.generation > seen.get(current.id)!)) { task = current; break; }
        }
        if (task && ["ready", "needs_input", "failed", "cancelled"].includes(task.state)) break;
        if (bridge && Date.now() - lastTalk > 14000) {
          await voiceTurn("Пока помощник работает, скажи одним словом: ты на связи?"); lastTalk = Date.now();
        }
        await runtime.poll(); await sleep(120);
      }
      check(task, "CASE_NOT_ADMITTED");
      const result = await repo.one(lab.user, lab.conversation, task.id);
      const p: any = { title, expected, selected: task.assistant, state: task.state,
        msToResult: Date.now() - began, casePersisted: true, generatedFiles: 0, notice: false };
      row.phases.push(p); save();
      check(task.assistant === expected && task.state === "ready", `PHASE_${title.toUpperCase()}_${task.state}`);
      if (bridge) {
        const start = socket.frames.length;
        await bridge.event({ interaction_type: "reminder_required", response_id: ++responseId, transcript });
        const notice = socket.frames.slice(start).find(f => f.response_type === "response" && f.content_complete && f.content);
        const current = await runtime.store.get(lab.user, lab.conversation, task.id);
        p.notice = !!notice && current?.deliveries[lab.session] === "sent_unverified";
        p.noticeFrame = notice?.response_type; p.noAgentInterrupt = !socket.frames.some(f => f.response_type === "agent_interrupt");
        p.physicalPlayback = "not_measured_synthetic_Retell_frames";
      } else p.notice = !!caseVoiceNotice({ task, text: result.text, action: result.action ?? undefined }) && result.status === "complete";
      for (const id of result.attachmentIds) {
        const file = await files.download(lab.user, id);
        check(file.bytes.length > 0, "EMPTY_GENERATED_FILE");
        p.generatedFiles++;
      }
      check(p.notice, "READY_NOTICE_MISSING");
      save(); return { task, result, p };
    };
    try {
      if (name === "grace") {
        const sheets = [
          { name: "Grace report.xlsx", book: "Grace факт", rows: [["Показатель", "Значение"],
            ["Топливо USD", 112.25], ["Мили", 1030]] },
          { name: "Grace plan.xlsx", book: "Grace план", rows: [["Показатель", "Значение"],
            ["Топливо USD", 100], ["Мили", 1000]] },
        ];
        const ids = [];
        for (const s of sheets) {
          const bytes = await xlsx(s.rows); ids.push(await upload(s.name, bytes));
          const book = await importFile(bytes, XLSX_MIME, s.book, { Data: 1 },
            { Data: { A: { type: "text" }, B: { type: "number", numberFormat: "decimal_dot" } } });
          await lab.tables.store.create(lab.user, randomUUID(), book,
            { conversationId: lab.conversation, messageId: lab.source, mode: "chat" });
        }
        const r = await phase("reconcile", "Сверь Grace факт с Grace план: топливо и мили. Посчитай отклонения кодом; " +
          "подготовь новый XLSX с результатом и коротко что передать диспетчеру. Причины без источника не выдумывай.", "tables", ids);
        check(r.p.generatedFiles > 0, "RECONCILIATION_NO_FILE");
        const outputs = await Promise.all(r.result.attachmentIds.map(id => files.download(lab.user, id)));
        let values = "";
        for (const f of outputs) if (f.attachment.mimeType === XLSX_MIME) {
          const book = new ExcelJS.Workbook(); await book.xlsx.load(f.bytes as any);
          for (const s of book.worksheets) s.eachRow(row => { values += JSON.stringify(row.values); });
        }
        check(values.includes("12.25") && values.includes("30"), "RECONCILIATION_WRONG_NUMBERS");
        row.codeDeltaFuel = 12.25; row.codeDeltaMiles = 30;
      } else if (name === "cab") {
        const r = await phase("locksmith", "Ключ в кабине трака. Я у Las Vegas Motor Speedway в Лас-Вегасе, " +
          "найди рядом мобильное вскрытие траков через карты. Доступность/цену не обещай.", "maps");
        check(/Google Maps/.test(r.result.text) && /https:/.test(r.result.text), "NO_REAL_MAPS_SOURCE");
        const p = await phase("save-proposal", "Предложи запомнить: запасной ключ трака лежит в красной коробке. " +
          "Не сохраняй без моей кнопки Save.", "memory");
        check(p.result.memoryAction?.status === "proposed", "NO_SAVE_PROPOSAL");
        row.saveNotApplied = true;
      } else if (name === "hint") {
        await lab.pool.query(`INSERT INTO secretary_tasks(id,user_id,phone_number,instruction,status,mode,notification_status,summary,outcome)
          VALUES($1,$2,'+12025550147','Synthetic BayFox generator diagnosis','completed','live','sent',$3,'needs_follow_up')`,
        [randomUUID(), lab.user, "BayFox: Катя договорилась о диагностике генератора, мастер хочет говорить с владельцем. " +
          "Цена $75, пятница 10:30, наличными. Адрес 1818 Park. Телефон BayFox +12025550147."]);
        const r = await phase("prepare", "Катя договорилась с BayFox: мастер хочет говорить со мной. " +
          "Подготовь Hint по её отчёту, сохрани номер, адрес, цену, время, оплату и мой трак.", "hint_prep");
        check(r.result.action?.plan.executor === "hint" && r.result.action.plan.targetPhone === "+12025550147" &&
          r.result.action.result?.id, "HINT_PLAN_NOT_PERSISTED");
        const all = JSON.stringify(r.result.action.plan);
        check(["1818", "75", "10:30", "TR-204"].every(x => all.includes(x)), "HINT_FACTS_LOST");
        const sid = `CA_synthetic_${randomUUID()}`;
        await lab.pool.query(`INSERT INTO calls(id,user_id,call_sid,from_number,to_number,status,direction,started_at)
          VALUES($1,$2,$3,'+12025550100','+12025550147','in-progress','outgoing',now()+interval '1 second')`,
        [randomUUID(), lab.user, sid]);
        const saved = await new CallPlanStore(lab.pool).bind(lab.user, sid, {
          planId: r.result.action.result.id, planHash: r.result.action.planHash,
          goal: r.result.action.plan.goal, preferredProvider: "deepHint",
        });
        check(saved?.plan.targetPhone === "+12025550147", "HINT_PLAN_ROW_OR_BIND_MISSING");
        row.hintPlanPersisted = true; row.factsPreserved = true; row.bound = true;
      } else if (name === "massage") {
        const w = await phase("web", "Найди лёгкий профессиональный массажный стол до $1000: " +
          "названия моделей, вес, цены и отзывы. Только интернет-источники с датой и ссылками; наличие не обещай.", "web");
        check(/https:/.test(w.result.text) && /источник|Источник|http/i.test(w.result.text), "WEB_CITATIONS_MISSING");
        const t = await phase("table", "Сделай НОВЫЙ XLSX: модели массажных столов, цена, отзывы, колонка доставка. " +
          "Данные только из проверенного ниже ответа; отсутствующее — неизвестно, не сохраняй в библиотеку. Источник:\n" +
          w.result.text.slice(0, 6000), "tables");
        check(t.p.generatedFiles > 0, "MASSAGE_NO_FILE"); row.webAndFile = true;
      } else {
        const bytes = await xlsx([["Confirmation — synthetic", ""],
          ["Pickup address", "233 S Wacker Dr, Chicago, IL"],
          ["Delivery address", "700 N Art Museum Dr, Milwaukee, WI"],
          ["Pickup number", "0008172"], ["Rate USD", 1850]]);
        const id = await upload("dispatcher confirmation.xlsx", bytes);
        const d = await phase("read", "Прочитай dispatcher confirmation.xlsx: pickup адрес, delivery адрес, " +
          "pickup number, ставка. Коды дословно, без расчётов.", "documents", [id]);
        check(["233 S Wacker", "700 N Art Museum", "0008172", "1850"].every(x =>
          d.result.text.replaceAll(",", "").replaceAll(" ", "").includes(x.replaceAll(" ", ""))), "DOCUMENT_FACTS_LOST");
        const m = await phase("route", "Теперь посчитай порожняк и $/майл с ним и без. " +
          "Исходная точка: O'Hare International Airport, Chicago, IL. " +
          "Pickup: 233 S Wacker Dr, Chicago, IL. Delivery: 700 N Art Museum Dr, Milwaukee, WI. Ставка USD 1850.", "maps");
        check(/Google Routes/.test(m.result.text) && /mi/.test(m.result.text), "NO_ACTUAL_ROUTE_MATH");
        row.confirmationAndRoute = true;
      }
      check(row.phases.every((p: any) => p.state === "ready" && p.notice), "INCOMPLETE_SCENARIO");
      check(!lab.sql.some(s => /^\s*(ALTER|DROP|DELETE|CREATE|TRUNCATE)\b/i.test(s)), "FORBIDDEN_SQL");
      row.pass = true; row.noDDL = true;
    } finally {
      pauseIdle();
      for (const abort of (runtime as any).running.values()) abort.abort();
      while ((runtime as any).running.size) await sleep(50);
      if (bridge) (bridge as any).stopped = true;
      row.rolledBackByFixture = true; save();
    }
  });
}
try {
  for (const persona of ["text", "agata"] as const) for (const scenario of scenarios)
    if (!skip.has(`${persona}:${scenario}`) && (!selected || selected === `${persona}:${scenario}`))
      await run(persona, scenario);
  state.pass = state.rows.length > 0 && state.rows.every((r: any) => r.pass);
} catch (e) { state.failure = e instanceof Error ? e.message : "E2E_FAILED"; process.exitCode = 1; }
finally {
  state.rolledBack = true; save();
  console.log(JSON.stringify({ pass: state.pass, failure: state.failure, rows: state.rows.map((r: any) =>
    ({ persona: r.persona, name: r.name, pass: r.pass, phases: r.phases })), spentMicro: budget.state.spentMicro,
    heldMicro: budget.state.heldMicro, unknown: budget.state.unknown }));
}
