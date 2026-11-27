/** One owner decision, then one read-only final-result action. No live
 * transport, audio, automatic polling, URL fallback or provider calls. */
export function finalCallWidgetHtml() {
  return `<!doctype html><html lang="ru"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<title>TalkHint — поручение и итог</title><style>
*{box-sizing:border-box}body{margin:0;padding:18px;background:#f5f7f2;color:#203b43;font:15px/1.5 system-ui,sans-serif}
main{max-width:660px;margin:auto;background:white;border:1px solid #dce5dc;border-radius:20px;padding:24px}
h1{font-size:25px;margin:0 0 18px}h2{font-size:18px;margin:22px 0 8px}dt{font-size:12px;color:#657b72;margin-top:12px}
dd{margin:3px 0;white-space:pre-wrap;overflow-wrap:anywhere}button{border:0;border-radius:12px;padding:14px 18px;margin:12px 6px 0 0;font:600 15px system-ui;background:#176858;color:white;cursor:pointer}
button:disabled{opacity:.5;cursor:default}.secondary{background:#e9eee8;color:#37554c}
#status{color:#657b72}pre{white-space:pre-wrap;overflow-wrap:anywhere;font:inherit}
[hidden]{display:none!important}</style></head><body><main>
<h1>Поручение Secretary</h1>
<section id="preview"><dl><dt>Адресат</dt><dd id="recipient"></dd><dt>Номер собеседника</dt><dd id="phoneNumber"></dd>
<dt>Первая фраза после ответа собеседника</dt><dd id="firstPhrase"></dd>
<dt>Задание</dt><dd id="instruction"></dd><dt>Секретарь, голос и исходящая линия</dt><dd id="execution"></dd></dl>
<button id="approve" disabled>Подтвердить и позвонить</button><button id="deny" class="secondary" disabled>Отменить</button></section>
<p id="status" role="status">Ожидаем защищённую карточку TalkHint.</p>
<button id="getResult" hidden>Получить итог звонка</button>
<section id="report" hidden><h2>Краткое резюме</h2><pre id="summary"></pre><p id="outcome"></p>
<h2>Полная транскрипция</h2><pre id="transcript"></pre></section>
</main><script>(() => {
"use strict";
const $ = id => document.getElementById(id);
const record = v => v && typeof v === "object" && !Array.isArray(v) ? v : null;
const text = v => typeof v === "string" || typeof v === "number" ? String(v) : "";
const locator = v => typeof v === "string" && /^[A-Za-z0-9_-]{1,256}$/.test(v) ? v : null;
let card = null, taskId = null, requestId = null, locked = false, busy = false, bridge = false, sequence = 0;
let awaitingStart = false, startReads = 0, startTimer = null, approvedHere = false;
const pending = new Map();
function status(s) { $("status").textContent = s; }
function persist() {
  try {
    if (window.openai && typeof window.openai.setWidgetState === "function")
      window.openai.setWidgetState({taskId, clientRequestId: requestId});
  } catch (_) { /* Optional host persistence must not prevent a server read. */ }
}
function rpcError(error) {
  const code = Number.isFinite(error && error.code) ? " (" + error.code + ")" : "";
  const message = text(error && error.message).replace(/Bearer\\s+\\S+/gi, "[скрыто]")
    .replace(/https?:\\/\\/\\S+/gi, "[адрес скрыт]").slice(0, 300);
  const failure = new Error("Не выполнен запрос карточки" + code + (message ? ": " + message : "."));
  failure.bridgeFailure = true;
  return failure;
}
function showResultAction() {
  $("preview").hidden = true; $("getResult").hidden = !taskId && !requestId;
}
// Bounded, read-only follow-up of this explicit approval, never a dial/retry.
function checkCreatedCall() {
  if (!approvedHere || !awaitingStart || !taskId || startTimer !== null || startReads >= 10) return;
  startTimer = window.setTimeout(async () => {
    startTimer = null;
    if (!awaitingStart) return;
    startReads++;
    if (!busy) await getResult();
    checkCreatedCall();
  }, 1000);
}
function renderReport(result) {
  const id = locator(result.task_id || result.id);
  if (id && taskId && id !== taskId) throw new Error("Получен результат другого поручения");
  if (result.clientRequestId && requestId && result.clientRequestId !== requestId)
    throw new Error("Получен результат другого запроса");
  if (id) taskId = id;
  awaitingStart = ["queued", "starting"].includes(result.status) && result.call_created !== true;
  persist(); showResultAction();
  if (!result.ready) { $("report").hidden = true;
    status(result.call_created === true ? "Поручение принято: звонок создан. После завершения получите итог." :
      result.note || "Создание звонка пока не подтверждено. Проверьте итог позже."); return; }
  $("report").hidden = false;
  $("summary").textContent = result.summary ? (typeof result.summary === "string" ? result.summary : JSON.stringify(result.summary, null, 2))
    : "Сохранённое резюме отсутствует. Данные не придуманы.";
  $("outcome").textContent = (result.phoneNumber ? "Собеседник: " + text(result.phoneNumber) + " · " : "") +
    "Фактический статус: " + text(result.status) + (result.outcome ? " · " + text(result.outcome) : "");
  $("transcript").textContent = text(result.transcript) || "Сохранённая транскрипция отсутствует.";
  status(result.status === "failed" ? (result.call_created === false
    ? "Ошибка запуска: телефонный звонок не создан. Подробности — ниже. Повторный звонок не запускался."
    : "Поручение завершилось ошибкой. Подробности — ниже. Повторный звонок не запускался.")
    : "Сохранённый итог поручения. Повторный звонок не запускался.");
}
function receive(output, meta) {
  const value = record(output); if (!value) return;
  if (Object.prototype.hasOwnProperty.call(value, "ready") && value.task_id) {
    const id = locator(value.task_id);
    if (!id || taskId && id !== taskId) return;
    taskId = id; locked = true; persist(); showResultAction();
    if ($("report").hidden) status("Нажмите «Получить итог звонка»: результат повторно проверяется под текущим подключением.");
    return;
  }
  const task = record(value.task);
  if (value.task_id || task) {
    const incomingId = locator(value.task_id || task && task.id);
    if (!incomingId || taskId && incomingId !== taskId) return;
    if (requestId && task && task.clientRequestId && requestId !== task.clientRequestId) return;
    taskId = incomingId;
    if (task && locator(task.clientRequestId)) requestId = task.clientRequestId;
    if (taskId) {
      locked = true; persist(); showResultAction();
      awaitingStart = !!task && ["queued", "starting"].includes(task.status) && task.callCreated !== true;
      status(task && task.status === "failed" ? "Ошибка запуска поручения. Нажмите «Получить итог звонка» для подробностей." :
        task && task.callCreated === true ? "Поручение принято: звонок создан. После завершения получите итог." :
        "Поручение сохранено. Создание телефонного звонка пока не подтверждено.");
      checkCreatedCall();
    }
    return;
  }
  const wrapped = record(meta && (meta.mcp_tool_result || meta.call_tool_result));
  const metadata = record(wrapped && wrapped._meta) || record(meta && meta._meta) || meta;
  const approval = record(metadata && metadata["talkhint/cardApproval"]);
  if (!approval && record(value.call) && !taskId && !locked) {
    // Historical previews are locators only, never permission to approve a call.
    requestId = locator(value.call.clientRequestId);
    if (requestId) { locked = true; persist(); showResultAction(); status("Восстановлена ссылка на поручение. Проверьте его статус; новый звонок не запускается."); }
    return;
  }
  if (!approval || !record(value.call) || locked) return;
  card = {confirmation: approval.confirmation, approvalToken: approval.approvalToken,
    expiresAt: value.expiresAt, call: value.call};
  requestId = locator(value.call.clientRequestId);
  $("recipient").textContent = text(value.call.recipient) || "Не указан";
  $("phoneNumber").textContent = text(value.call.phoneNumber);
  let firstPhrase = "";
  const instruction = text(value.call.instruction);
  if (instruction.startsWith("Owner-approved call plan.")) {
    try {
      const plan = JSON.parse(instruction.slice(instruction.indexOf("\\n") + 1));
      if (plan.executor === "secretary" && plan.targetPhone === value.call.phoneNumber)
        firstPhrase = text(record(plan.secretaryOpening) && plan.secretaryOpening.firstPhrase);
    } catch (_) { /* Display only; the signed server plan remains authoritative. */ }
  }
  $("firstPhrase").textContent = firstPhrase || "Отдельная первая фраза не задана";
  $("instruction").textContent = text(value.call.instruction);
  const e = record(value.execution) || {};
  const outgoing = record(e.outgoing) || {}, personality = record(outgoing.personality);
  $("execution").textContent = [e.provider, e.model, e.reasoning, e.voice, outgoing.fromNumber,
    personality && text(personality.name) + " v" + text(personality.version)].filter(Boolean).join(" · ");
  const expired = !Number.isFinite(Date.parse(value.expiresAt)) || Date.parse(value.expiresAt) <= Date.now();
  $("approve").disabled = $("deny").disabled = expired || !card.confirmation || !card.approvalToken || !hasBridge();
  status(expired ? "Срок подтверждения истёк. Звонок не начат." : "Проверьте адресата, номер и задание. Звонок ещё не начат.");
}
function hasBridge() { return bridge || !!(window.openai && typeof window.openai.callTool === "function"); }
function toolValue(response) {
  const value = record(response && response.result) || record(response) || {};
  if (value.isError) throw new Error((value.content || []).map(v => text(v.text)).join(" ") || "TalkHint не разрешил запрос. Проверьте подключение и разрешения.");
  if (record(value.structuredContent)) return value.structuredContent;
  // Some host adapters preserve the MCP text content but omit structuredContent.
  for (const item of Array.isArray(value.content) ? value.content : []) {
    try { const parsed = JSON.parse(text(item.text)); if (record(parsed)) return parsed; } catch (_) {}
  }
  return value;
}
async function callTool(name, args) {
  let result;
  if (bridge) result = await new Promise((resolve, reject) => {
    const id = "talkhint-" + (++sequence);
    const timer = window.setTimeout(() => {pending.delete(id); reject(rpcError({message:"Ответ не получен за 20 секунд. Не создавайте повторный звонок."}));}, 20000);
    pending.set(id, {resolve, reject, timer});
    window.parent.postMessage({jsonrpc:"2.0",id,method:"tools/call",params:{name,arguments:args}}, "*");
  });
  else if (window.openai && typeof window.openai.callTool === "function") result = await window.openai.callTool(name, args);
  else throw new Error("Этот клиент не предоставил защищённый интерфейс TalkHint. Звонок не запускался этой кнопкой.");
  return toolValue(result);
}
async function decide(decision) {
  if (locked || busy || !card || !hasBridge()) return;
  if (!Number.isFinite(Date.parse(card.expiresAt)) || Date.parse(card.expiresAt) <= Date.now()) {status("Срок подтверждения истёк. Звонок не начат."); return;}
  locked = true; busy = true; $("approve").disabled = $("deny").disabled = true;
  approvedHere = decision === "approve";
  persist();
  status(decision === "approve" ? "Отправляем одно подтверждение…" : "Отменяем поручение…");
  try {
    const value = await callTool("confirm_call_from_card", {confirmation:card.confirmation,approvalToken:card.approvalToken,decision});
    if (decision === "deny") { $("preview").hidden = true; status("Поручение отменено. Звонок не начат."); return; }
    receive(value);
  } catch (error) {
    if (decision === "approve") {persist(); showResultAction();}
    status(error.message + " Не нажимайте повторный набор; кнопка итога только читает уже созданное поручение.");
  } finally { busy = false; }
}
async function getResult() {
  if (busy || (!taskId && !requestId)) return;
  busy = true; $("getResult").disabled = true;
  status("Проверяем сохранённое поручение. Новый звонок не запускается…");
  try {
    const args = taskId ? {id:taskId} : {clientRequestId:requestId};
    let value;
    try { value = await callTool("get_call_result", args); }
    catch (error) {
      // Only a read may use the alternate host transport. Never repeat approval.
      if (!error.bridgeFailure || !window.openai || typeof window.openai.callTool !== "function") throw error;
      const response = await window.openai.callTool("get_call_result", args);
      value = toolValue(response);
    }
    if (!record(value) || typeof value.ready !== "boolean") throw new Error("TalkHint не вернул статус поручения. Повторите только получение итога.");
    renderReport(value);
  } catch (error) {status(error.message + " Повторите только получение итога; новое подтверждение звонка не отправляется.");}
  finally {busy = false; $("getResult").disabled = false;}
}
window.addEventListener("message", event => {
  if (event.source !== window.parent || !record(event.data) || event.data.jsonrpc !== "2.0") return;
  const m = event.data, entry = pending.get(m.id);
  if (entry) {pending.delete(m.id); window.clearTimeout(entry.timer); m.error ? entry.reject(rpcError(m.error)) : entry.resolve(m.result); return;}
  if (m.id === "talkhint-initialize" && !m.error) {
    bridge = true;
    window.parent.postMessage({jsonrpc:"2.0",method:"ui/notifications/initialized",params:{}}, "*");
    if (card && !locked && Number.isFinite(Date.parse(card.expiresAt)) && Date.parse(card.expiresAt) > Date.now())
      $("approve").disabled = $("deny").disabled = false;
  }
  if (m.method === "ui/notifications/tool-result" && record(m.params)) receive(m.params.structuredContent, m.params._meta);
});
$("approve").addEventListener("click", () => decide("approve"));
$("deny").addEventListener("click", () => decide("deny"));
$("getResult").addEventListener("click", getResult);
const host = window.openai;
if (host) {
  const state = record(host.widgetState);
  if (state) { taskId = locator(state.taskId); requestId = locator(state.clientRequestId); }
  if (taskId || requestId) {locked = true; showResultAction(); status("Откройте сохранённый итог этого поручения. Новый звонок не запускается.");}
  else receive(host.toolOutput && (host.toolOutput.structuredContent || host.toolOutput), host.toolResponseMetadata);
}
window.addEventListener("openai:set_globals", event => {
  const globals = event.detail && event.detail.globals;
  if (globals) receive(globals.toolOutput && (globals.toolOutput.structuredContent || globals.toolOutput), globals.toolResponseMetadata);
});
try {
  if (window.parent !== window) window.parent.postMessage({jsonrpc:"2.0",id:"talkhint-initialize",method:"ui/initialize",
    params:{protocolVersion:"2026-01-26",appInfo:{name:"talkhint-call-result",version:"1.0.0"},appCapabilities:{}}}, "*");
} catch (_) {status("Подключение ChatGPT недоступно. Звонок не начат.");}
})();</script></body></html>`;
}
