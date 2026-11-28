// Offline design-only Chromium checks. No auth bypass, microphone or product API.
// Start an isolated headless Chromium on CDP 9229, then run with PREVIEW_ORIGIN.
import WebSocket from "ws";
import fs from "node:fs/promises";
import assert from "node:assert/strict";

const origin = process.env.PREVIEW_ORIGIN;
if (!origin?.startsWith("https://")) throw new Error("Set PREVIEW_ORIGIN to the development HTTPS origin");
const out = new URL("../../../generated-artifacts/agata-compact-design/", import.meta.url);
await fs.mkdir(out, { recursive: true });
const tab = await (await fetch("http://127.0.0.1:9229/json/new?about:blank", { method: "PUT" })).json();
const socket = new WebSocket(tab.webSocketDebuggerUrl);
await new Promise(resolve => socket.once("open", resolve));
let sequence = 0;
const pending = new Map();
const failures = [], results = [], exceptions = [], unsafeRequests = [];
let shellFontRequests = 0;
if (process.env.INTERACTIONS_ONLY === "1") {
  const previous = JSON.parse(await fs.readFile(new URL("browser-checks.json", out), "utf8"));
  results.push(...previous.results.filter(name => name.includes(": render, bounds")));
}
socket.on("message", bytes => {
  const event = JSON.parse(bytes);
  if (event.id) {
    const p = pending.get(event.id);
    if (!p) return;
    pending.delete(event.id);
    clearTimeout(p.timer);
    event.error ? p.reject(new Error(JSON.stringify(event.error))) : p.resolve(event.result);
  }
  if (event.method === "Runtime.exceptionThrown") exceptions.push(event.params.exceptionDetails.text);
  if (event.method === "Network.requestWillBeSent") {
    const r = event.params.request;
    if (new URL(r.url).hostname === "fonts.googleapis.com") { shellFontRequests++; return; }
    if (/\/api\/|retell|openai|googleapis|gmail/i.test(r.url) || !["GET", "OPTIONS"].includes(r.method))
      unsafeRequests.push({ url: r.url.split("?")[0], method: r.method });
  }
});
function command(method, params = {}) {
  return new Promise((resolve, reject) => {
    const id = ++sequence;
    const timer = setTimeout(() => { pending.delete(id); reject(new Error(`CDP timeout ${method}`)); }, 20000);
    pending.set(id, { resolve, reject, timer });
    socket.send(JSON.stringify({ id, method, params }));
  });
}
async function evaluate(expression) {
  const response = await command("Runtime.evaluate", { expression, returnByValue: true, awaitPromise: true });
  if (response.exceptionDetails) throw new Error(JSON.stringify(response.exceptionDetails));
  return response.result.value;
}
const pause = ms => new Promise(resolve => setTimeout(resolve, ms));
async function load(group, state, query = "", width = 390) {
  await command("Emulation.setDeviceMetricsOverride", { width, height: 844, deviceScaleFactor: 1, mobile: false });
  await command("Page.navigate", { url: `${origin}/__mockup/preview/${group}/${state}${query}` });
  for (let i = 0; i < 100; i++) {
    if (await evaluate(`!!document.querySelector("main.agata,main.agata-demo")`)) {
      await pause(100);
      return;
    }
    await pause(100);
  }
  throw new Error(`Preview did not render: ${group}/${state}`);
}
async function clickLabel(fragment) {
  const done = await evaluate(`(() => {
    const b = [...document.querySelectorAll('button')].find(b => (b.getAttribute('aria-label') || b.textContent).includes(${JSON.stringify(fragment)}));
    if (!b || b.disabled) return false; b.click(); return true;
  })()`);
  assert.ok(done, `Missing enabled control ${fragment}`);
  await pause(40);
}
async function key(key, modifiers = 0) {
  await command("Input.dispatchKeyEvent", { type: "keyDown", key, code: key, modifiers });
  await command("Input.dispatchKeyEvent", { type: "keyUp", key, code: key, modifiers });
  await pause(40);
}
async function check(name, run) {
  try { await run(); results.push(name); }
  catch (error) { failures.push({ name, error: error.message }); }
}
try {
  await command("Page.enable");
  await command("Runtime.enable");
  await command("Network.enable");
  await command("Emulation.setEmulatedMedia", { features: [{ name: "prefers-reduced-motion", value: "reduce" }] });
  const states = process.env.INTERACTIONS_ONLY === "1" ? [] : ["Idle", "Conversation", "Thinking", "Speaking", "Approval", "Working", "Error", "Ended", "Dark", "Large"];
  for (const group of ["agata-inline", "agata-controls"]) {
    for (const state of states) {
      for (const [display, query, width] of [["light", "", 390], ["dark", "?theme=dark", 390], ["large-narrow", "?theme=dark&large=1", 320]]) {
        await check(`${group}/${state}/${display}: render, bounds, named controls`, async () => {
          await load(group, state, query, width);
          const layout = await evaluate(`(() => {
            const main = document.querySelector('main');
            const transcript = document.querySelector('.ag-messages,.a-transcript');
            const input = document.querySelector('textarea');
            return { overflow: document.documentElement.scrollWidth > innerWidth + 1,
              transcriptHeight: transcript?.getBoundingClientRect().height,
              transcriptWidth: transcript?.scrollWidth,
              viewportWidth: innerWidth,
              unnamed: [...main.querySelectorAll('button')].filter(b => !b.textContent.trim() && !b.getAttribute('aria-label')).length,
              inputHeight: input?.clientHeight,
              inputFont: input && parseFloat(getComputedStyle(input).fontSize),
              demo: main.textContent.includes('Макет') };
          })()`);
          assert.equal(layout.overflow, false, JSON.stringify(layout));
          assert.ok(layout.transcriptHeight >= 150, JSON.stringify(layout));
          assert.ok(layout.transcriptWidth <= width + 1, JSON.stringify(layout));
          assert.equal(layout.unnamed, 0);
          assert.equal(layout.demo, true);
          assert.ok(layout.inputHeight >= layout.inputFont * 1.35, JSON.stringify(layout));
          if (["Conversation", "Dark", "Large"].includes(state) && display === "light") {
            const shot = await command("Page.captureScreenshot", { format: "jpeg", quality: 85 });
            await fs.writeFile(new URL(`${group}-${state}.jpg`, out), Buffer.from(shot.data, "base64"));
          }
          if (state === "Large" && display === "large-narrow") {
            const shot = await command("Page.captureScreenshot", { format: "jpeg", quality: 85 });
            await fs.writeFile(new URL(`${group}-Large-narrow.jpg`, out), Buffer.from(shot.data, "base64"));
          }
        });
      }
    }
    await check(`${group}: avatar dialog focus, Escape, same voice, mute and hangup`, async () => {
      await load(group, "Conversation");
      await clickLabel(group === "agata-inline" ? "Статус поручений" : "Открыть статусы назначений");
      assert.ok(await evaluate(`!!document.querySelector('[role="dialog"]')`));
      for (let i = 0; i < 8; i++) await key("Tab");
      assert.ok(await evaluate(`document.querySelector('[role="dialog"]').contains(document.activeElement)`), "Dialog must trap focus");
      await key("Escape");
      assert.ok(await evaluate(`!document.querySelector('[role="dialog"]')`));
      assert.ok(await evaluate(`document.activeElement.className.includes('avatar')`), "Avatar focus return");
      await clickLabel("Выключить микрофон");
      assert.ok(await evaluate(`document.body.textContent.includes("Микрофон выключен")`));
      await clickLabel("Завершить голосовой режим");
      assert.ok(await evaluate(`document.body.textContent.includes("Микрофон выключен") || document.body.textContent.includes("Микрофон сейчас выключен")`));
      assert.ok(await evaluate(`!!document.querySelector('textarea')`));
      assert.ok(await evaluate(`!document.querySelector('.ag-hangup,.a-hangup')`));
    });
    await check(`${group}: confirmation receipt is demo only; decline and edit invalidate`, async () => {
      await load(group, "Approval");
      await clickLabel("Да,");
      assert.ok(await evaluate(`document.body.textContent.includes('Демо-квитанция')`));
      assert.ok(await evaluate(`!document.querySelector('.ag-yes:not([disabled])') && ![...document.querySelectorAll('button')].some(b=>b.textContent.includes('Да,')&&!b.disabled)`));
      await load(group, "Approval");
      await clickLabel("Изменить");
      assert.ok(await evaluate(`![...document.querySelectorAll('button')].some(b=>b.textContent.includes('Да,')&&!b.disabled)`));
      await load(group, "Approval");
      await clickLabel("Нет");
      assert.ok(await evaluate(`![...document.querySelectorAll('button')].some(b=>b.textContent.includes('Да,')&&!b.disabled)`));
    });
    await check(`${group}: error is microphone off and never automatic retry`, async () => {
      await load(group, "Error");
      assert.ok(await evaluate(`!document.querySelector('.ag-hangup,.a-hangup')`));
      await clickLabel("Явно восстановить голос");
      assert.ok(await evaluate(`!!document.querySelector('.ag-hangup,.a-hangup')`));
    });
    await check(`${group}: long assignment is separate, can jump from sheet`, async () => {
      await load(group, "Working");
      await clickLabel(group === "agata-inline" ? "Статус поручений" : "Открыть статусы назначений");
      await clickLabel(group === "agata-inline" ? "К поручению" : "Показать назначение в чате");
      assert.ok(await evaluate(`!document.querySelector('[role="dialog"]')`));
      assert.ok(await evaluate(`!!document.querySelector('.ag-hangup,.a-hangup')`), "Jump must not stop/start a voice session");
    });
  }
  assert.equal(exceptions.length, 0, JSON.stringify(exceptions));
  assert.equal(unsafeRequests.length, 0, JSON.stringify(unsafeRequests));
} catch (error) {
  failures.push({ name: "harness", error: error.message });
} finally {
  const result = { scope: "Offline web mockups only; not native iOS/VoiceOver/real audio. Sandbox shell preloads fonts; mockups add no external assets.", shellFontRequests, passed: results.length, failed: failures.length, results, failures, exceptions, unsafeRequests };
  await fs.writeFile(new URL("browser-checks.json", out), JSON.stringify(result, null, 2));
  console.log(JSON.stringify({ passed: results.length, failed: failures.length, failures, exceptions, unsafeRequests }, null, 2));
  socket.close();
  await fetch(`http://127.0.0.1:9229/json/close/${tab.id}`).catch(() => {});
  if (failures.length) process.exitCode = 1;
}
