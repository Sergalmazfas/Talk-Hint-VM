import { ROLES, PREFS_KEY, validateDevices, evaluateLoop, readPreferences, isBlackHoleChannels } from "./policy.mjs";

const $ = id => document.getElementById(id);
const selection = () => Object.fromEntries(ROLES.map(k => [k, $(k).value]));
let devices = [], active = null, pending = null, epoch = 0, starting = false, paused = false;
let testRunning = false, testCancel = null;
let deviceCheckEpoch = 0;
const roleNames = {ownerMic:"Микрофон",headphones:"Наушники",zoomIn:"Вход 16ch",zoomOut:"Выход 2ch"};
const status = text => { $("status").textContent = text; };
const error = text => { $("error").textContent = text; $("error").hidden = !text; };

function diagnostic(code, text, stopped = false) {
  const line = document.createElement("li");
  line.textContent = `${new Date().toLocaleTimeString()} · ${code} · ${text} · окно: ${document.visibilityState}, фокус: ${document.hasFocus() ? "да" : "нет"}`;
  $("audioEvents").prepend(line);
  while ($("audioEvents").children.length > 30) $("audioEvents").lastElementChild.remove();
  if (stopped) $("audioReason").textContent = `Причина остановки: ${code} — ${text}`;
}
function failAudio(code, text, r = active || pending) {
  if (!r || (r !== active && r !== pending)) return;
  diagnostic(code, text, true);
  stop("Аудиопроверка остановлена");
  error(text + " Автоматической подмены нет. После проверки устройств включите звук вручную.");
}
function storage() {
  try { return window.localStorage; } catch { return null; }
}
function updateButtons() {
  $("start").disabled = starting || !!active;
  $("stop").disabled = !starting && !active;
  $("pause").disabled = !active;
  $("monitor").disabled = !active;
  $("loop").disabled = !active || active.checkingDevices || paused || testRunning || !$("testConsent").checked;
  $("discover").disabled = starting || !!active;
}
function resources() {
  return { streams: [], contexts: [], nodes: [], frame: 0 };
}
function release(r) {
  cancelAnimationFrame(r.frame);
  for (const stream of r.streams) for (const track of stream.getTracks()) track.stop();
  for (const node of r.nodes) { try { node.disconnect(); } catch { /* Already disconnected. */ } }
  for (const ctx of r.contexts) void ctx.close().catch(() => {});
}
function stop(text = "Звук выключен") {
  const previousActive = active, previousPending = pending;
  active = null;
  pending = null;
  document.dispatchEvent(new CustomEvent("meeting-audio-off"));
  ++epoch;
  ++deviceCheckEpoch;
  testCancel?.();
  if (previousActive) release(previousActive);
  if (previousPending) release(previousPending);
  starting = false;
  paused = false;
  $("ownerLevel").value = $("guestLevel").value = 0;
  $("monitor").checked = false;
  $("paused").hidden = true;
  $("pause").textContent = "Пауза (я молчу для звонка)";
  $("ownerGate").textContent = "Выход в видеозвонок закрыт";
  status(text);
  updateButtons();
}
function ensureCurrent(token) {
  if (epoch !== token) throw new Error("Подключение отменено. Устройства не включены.");
}
function ensureSupport() {
  if (!window.isSecureContext || !navigator.mediaDevices?.getUserMedia) {
    throw new Error("Нужен Chrome на Mac и защищённый HTTPS-адрес страницы.");
  }
  if (!window.AudioContext || !("setSinkId" in AudioContext.prototype)) {
    throw new Error("Этот браузер не умеет выбирать отдельные аудиовыходы. Откройте свежий Chrome на Mac.");
  }
}
function fillSelects(prefs) {
  for (const role of ROLES) {
    const select = $(role);
    const kind = ["ownerMic", "zoomIn"].includes(role) ? "audioinput" : "audiooutput";
    select.replaceChildren(new Option("Выберите устройство", ""));
    for (const d of devices.filter(d => d.kind === kind && d.label && !["default", "communications", ""].includes(d.deviceId))) {
      select.add(new Option(d.label, d.deviceId));
    }
    if ([...select.options].some(o => o.value === prefs[role])) select.value = prefs[role];
  }
}
async function discover() {
  error("");
  let permission;
  const token = ++epoch;
  $("discover").disabled = true;
  try {
    ensureSupport();
    permission = await navigator.mediaDevices.getUserMedia({ audio: true });
    ensureCurrent(token);
    devices = await navigator.mediaDevices.enumerateDevices();
    ensureCurrent(token);
    fillSelects(readPreferences(storage()));
    $("deviceInfo").textContent = `Найдено входов: ${devices.filter(d => d.kind === "audioinput").length}, выходов: ${devices.filter(d => d.kind === "audiooutput").length}. Выберите все четыре устройства.`;
  } catch (e) { if (epoch === token) error(e.message || "Доступ к устройствам не получен."); }
  finally {
    permission?.getTracks().forEach(t => t.stop());
    updateButtons();
  }
}
async function capture(r, id, token, physical = false) {
  const stream = await navigator.mediaDevices.getUserMedia({
    audio: { deviceId: { exact: id }, channelCount: { ideal: 2 }, echoCancellation: physical, noiseSuppression: physical, autoGainControl: false },
  });
  r.streams.push(stream);
  ensureCurrent(token);
  const track = stream.getAudioTracks()[0];
  if (!track || track.getSettings().deviceId !== id) {
    throw new Error("Браузер подменил вход. Проверка остановлена, выберите устройство заново.");
  }
  track.addEventListener("ended", () => {
    const role = ROLES.find(k => r.config?.[k] === id) || "вход";
    failAudio("track.ended", `${roleNames[role] || role}: Chrome отключил выбранный вход.`, r);
  });
  for (const event of ["mute","unmute"]) track.addEventListener(event, () => {
    if (active === r || pending === r) diagnostic(`track.${event}`, `Выбранный вход: ${event === "mute" ? "временно не даёт сигнал" : "сигнал снова доступен"}.`);
  });
  return stream;
}
async function output(r, id, token) {
  const ctx = new AudioContext();
  r.contexts.push(ctx);
  await ctx.setSinkId(id);
  ensureCurrent(token);
  if (ctx.sinkId !== id) throw new Error("Не удалось подтвердить выбранный аудиовыход.");
  await ctx.resume();
  ensureCurrent(token);
  if (ctx.state !== "running") throw new Error("Chrome не включил аудио. Нажмите «Включить проверку» ещё раз.");
  return ctx;
}
function node(r, n) { r.nodes.push(n); return n; }
function meter(analyser) {
  const data = new Float32Array(analyser.fftSize);
  analyser.getFloatTimeDomainData(data);
  return Math.sqrt(data.reduce((sum, v) => sum + v * v, 0) / data.length);
}
function animate(r) {
  if (active !== r) return;
  $("ownerLevel").value = Math.min(1, meter(r.ownerMeter) * 5);
  $("guestLevel").value = Math.min(1, meter(r.guestMeter) * 5);
  r.frame = requestAnimationFrame(() => animate(r));
}
async function start() {
  if (starting || active) return;
  const token = ++epoch;
  const config = Object.freeze(selection()); // Before any await.
  const r = resources();
  r.config = config;
  pending = r;
  starting = true;
  error("");
  updateButtons();
  status("Подключаю устройства…");
  try {
    ensureSupport();
    devices = await navigator.mediaDevices.enumerateDevices();
    ensureCurrent(token);
    validateDevices(config, devices);
    // Create/resume both output contexts within the explicit Start gesture.
    const outputs = [output(r, config.headphones, token), output(r, config.zoomOut, token)];
    const outputResults = await Promise.allSettled(outputs);
    for (const result of outputResults) if (result.status === "rejected") throw result.reason;
    const [headphones, zoom] = outputResults.map(result => result.value);
    r.headphones = headphones;
    r.zoom = zoom;
    r.config = config;
    const owner = await capture(r, config.ownerMic, token, true);
    const guest = await capture(r, config.zoomIn, token);
    const ownerSource = node(r, zoom.createMediaStreamSource(owner));
    r.ownerSource = ownerSource;
    r.ownerMeter = node(r, zoom.createAnalyser());
    r.ownerMeter.fftSize = 2048;
    const closed = node(r, zoom.createGain());
    closed.gain.value = 0;
    // No edge from ownerSource to an audible output — even when unpaused.
    ownerSource.connect(r.ownerMeter).connect(closed).connect(zoom.destination);
    const guestSource = node(r, headphones.createMediaStreamSource(guest));
    const splitter = node(r, headphones.createChannelSplitter(16));
    const stereo = node(r, headphones.createChannelMerger(2));
    r.guestStereo = stereo;
    guestSource.connect(splitter);
    splitter.connect(stereo, 0, 0);
    splitter.connect(stereo, 1, 1);
    r.guestMeter = node(r, headphones.createAnalyser());
    r.guestMeter.fftSize = 2048;
    r.monitorGain = node(r, headphones.createGain());
    r.monitorGain.gain.value = 0;
    stereo.connect(r.guestMeter).connect(r.monitorGain).connect(headphones.destination);
    ensureCurrent(token);
    // Ended tracks during setup must not produce an apparently healthy session.
    if (r.streams.some(s => s.getTracks().some(t => t.readyState !== "live"))) {
      throw new Error("Устройство отключилось во время подключения.");
    }
    active = r;
    pending = null;
    starting = false;
    for (const ctx of r.contexts) ctx.addEventListener("statechange", () => {
      if (active === r && ctx.state !== "running") {
        const role = ctx === r.zoom ? "Выход 2ch" : "Наушники";
        failAudio("AudioContext.statechange", `Chrome прервал аудио: ${role}, состояние ${ctx.state}.`, r);
      }
    });
    diagnostic("start", "Четыре выбранных устройства подключены; оба AudioContext running.");
    $("audioReason").textContent = "Аудиопроверка включена. Последние события — ниже.";
    status("Проверка включена · без AI");
    $("loopResult").textContent = "Ещё не проверено в этом подключении";
    delete $("loopResult").dataset.result;
    animate(r);
    updateButtons();
  } catch (e) {
    release(r);
    if (epoch === token) {
      diagnostic("start.failed", e.message || "Не удалось включить аудио.", true);
      stop(); error(e.message || "Не удалось включить аудио.");
    }
  }
}
function setPaused() {
  if (!active) return;
  paused = !paused;
  active.paused = paused;
  document.dispatchEvent(new CustomEvent("meeting-pause", {detail:paused}));
  if (paused) testCancel?.();
  $("paused").hidden = !paused;
  $("pause").textContent = paused ? "Продолжить проверку" : "Пауза (я молчу для звонка)";
  status(paused ? "Пауза · собеседника слышно при включённом мониторинге" : "Проверка включена · без AI");
  updateButtons();
}
async function digitalLoop() {
  if (!active || active.checkingDevices || paused || testRunning || !$("testConsent").checked) return;
  const r = active, token = epoch;
  const temp = resources();
  testRunning = true;
  let cancelled = false, oscillator;
  testCancel = () => {
    cancelled = true;
    try { oscillator?.stop(); } catch { /* Already stopped. */ }
    release(temp);
  };
  const check = () => { ensureCurrent(token); if (cancelled || paused) throw new Error("Тест прерван, выход закрыт."); };
  const wait = ms => new Promise(resolve => setTimeout(resolve, ms));
  const levels = [], crossLevels = [], pattern = [0, 1, 0, 1, 1, 0, 1, 0];
  updateButtons();
  $("ownerGate").textContent = "Тестовый сигнал · микрофон не передаётся";
  $("loopResult").textContent = "Проверяю локальную цифровую петлю…";
  delete $("loopResult").dataset.result;
  try {
    const currentDevices = await navigator.mediaDevices.enumerateDevices();
    check();
    const loopInput = currentDevices.find(d => d.kind === "audioinput" && isBlackHoleChannels(d.label, 2));
    if (!loopInput) throw new Error("Вход BlackHole 2ch не найден. Проверьте установку драйвера.");
    const loopStream = await capture(temp, loopInput.deviceId, token);
    check();
    const source = node(temp, r.zoom.createMediaStreamSource(loopStream));
    const analyser = node(temp, r.zoom.createAnalyser());
    analyser.fftSize = 2048;
    const silent = node(temp, r.zoom.createGain());
    silent.gain.value = 0;
    source.connect(analyser).connect(silent).connect(r.zoom.destination);
    oscillator = node(temp, r.zoom.createOscillator());
    const gain = node(temp, r.zoom.createGain());
    gain.gain.value = 0;
    oscillator.frequency.value = 997;
    oscillator.connect(gain).connect(r.zoom.destination);
    oscillator.start();
    for (const bit of pattern) {
      check();
      gain.gain.setTargetAtTime(bit ? 0.04 : 0, r.zoom.currentTime, 0.005);
      await wait(160);
      check();
      levels.push(meter(analyser));
      crossLevels.push(meter(r.guestMeter));
    }
    oscillator.stop();
    const pass = evaluateLoop(levels, pattern);
    const cross = evaluateLoop(crossLevels, pattern);
    $("loopResult").dataset.result = pass && !cross ? "pass" : "fail";
    $("loopResult").textContent = cross
      ? "Обнаружен тестовый сигнал и на BlackHole 16ch. Возможна петля между шинами! Проверьте маршруты, не начинайте звонок."
      : pass
        ? "BlackHole 2ch: цифровая петля пройдена. Переток тестового сигнала на 16ch не обнаружен; это не гарантия акустической изоляции или проверки всего звонка."
        : "Петля не подтверждена. Нет сигнала или есть посторонний звук: проверьте BlackHole 2ch и повторите в тишине.";
  } catch (e) {
    if (epoch === token) {
      $("loopResult").dataset.result = "fail";
      $("loopResult").textContent = e.message || "Тест не завершён.";
    }
  } finally {
    try { oscillator?.stop(); } catch { /* Already stopped. */ }
    release(temp);
    testRunning = false;
    testCancel = null;
    $("ownerGate").textContent = "Выход в видеозвонок закрыт";
    updateButtons();
  }
}

$("discover").addEventListener("click", discover);
$("start").addEventListener("click", start);
$("stop").addEventListener("click", () => {
  diagnostic("manual.stop", "Нажата кнопка «Выключить».", true);
  stop();
});
$("pause").addEventListener("click", setPaused);
$("loop").addEventListener("click", digitalLoop);
$("testConsent").addEventListener("change", () => {
  if (!$("testConsent").checked) testCancel?.();
  updateButtons();
});
$("monitor").addEventListener("change", () => {
  if (active) active.monitorGain.gain.setValueAtTime($("monitor").checked ? 1 : 0, active.headphones.currentTime);
});
$("swap").addEventListener("click", () => {
  $("columns").classList.toggle("swapped");
});
for (const role of ROLES) $(role).addEventListener("change", () => {
  if (active || starting) {
    diagnostic("selection.change", `Изменён выбор: ${roleNames[role]}.`, true);
    stop("Устройства изменены · звук выключен");
  }
  try { storage()?.setItem(PREFS_KEY, JSON.stringify(selection())); }
  catch { error("Браузер запретил сохранение устройств. Выбор действует только до закрытия страницы."); }
});
navigator.mediaDevices?.addEventListener("devicechange", async () => {
  const r = active || pending;
  if (!r) return;
  const token = epoch, check = ++deviceCheckEpoch;
  r.checkingDevices = true;
  updateButtons();
  testCancel?.();
  document.dispatchEvent(new CustomEvent("meeting-audio-recheck"));
  diagnostic("devicechange", "Chrome изменил список устройств. Проверяю именно выбранные четыре; новые фразы и AI-вывод временно закрыты.");
  try {
    const current = await navigator.mediaDevices.enumerateDevices();
    if (epoch !== token || check !== deviceCheckEpoch || (r !== active && r !== pending)) return;
    for (const role of ROLES) {
      const kind = ["ownerMic","zoomIn"].includes(role) ? "audioinput" : "audiooutput";
      if (!current.some(d => d.deviceId === r.config[role] && d.kind === kind && d.label)) {
        throw Error(`Выбранное устройство исчезло: ${roleNames[role]}.`);
      }
    }
    validateDevices(r.config, current);
    for (const [index,stream] of r.streams.entries()) {
      const track = stream.getAudioTracks()[0];
      if (!track || track.readyState !== "live" ||
        track.getSettings().deviceId !== (index === 0 ? r.config.ownerMic : r.config.zoomIn)) {
        throw Error("Chrome отключил или подменил выбранный аудиовход.");
      }
    }
    for (const ctx of r.contexts) {
      if (ctx.state !== "running" || ctx.sinkId !== (ctx === r.zoom ? r.config.zoomOut : r.config.headphones)) {
        throw Error(`Аудиовыход больше не подтверждён: состояние ${ctx.state}.`);
      }
    }
    // During asynchronous setup the output selections have not necessarily settled.
    if (starting) {
      failAudio("devicechange.setup", "Список устройств изменился во время подключения. Повторите включение.", r);
      return;
    }
    devices = current;
    r.checkingDevices = false;
    updateButtons();
    diagnostic("devicechange.verified", "Выбранные четыре устройства, входы и выходы не изменились. Проверка продолжается; старое AI-аудио не переигрывается.");
  } catch (e) {
    if (epoch === token && check === deviceCheckEpoch) failAudio("devicechange.failed", e.message || "Не удалось перепроверить устройства.", r);
  }
});
document.addEventListener("visibilitychange", () => {
  if (active) diagnostic("visibilitychange", "Изменилась видимость страницы; это не команда выключения.");
});
for (const event of ["blur","focus"]) window.addEventListener(event, () => {
  if (active) diagnostic(`window.${event}`, "Изменился фокус окна; аудиопроверка не выключается.");
});
window.addEventListener("pagehide", () => {
  if (active || pending) diagnostic("pagehide", "Страница закрыта или выгружена браузером.", true);
  stop();
});
updateButtons();

export function audioBuses() { return active; }
