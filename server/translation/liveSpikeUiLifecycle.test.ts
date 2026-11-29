import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import express from "express";
import request from "supertest";
import { createContext, runInContext } from "node:vm";
import { registerTranslatorSpike } from "./spike";

let script: string;
beforeAll(async () => {
  const previous = process.env.NODE_ENV;
  process.env.NODE_ENV = "development";
  try {
    const app = express(); registerTranslatorSpike(app);
    const page = await request(app).get("/translator-spike").expect(200);
    script = page.text.match(/<script>([\s\S]*?)<\/script>/)![1];
  } finally { process.env.NODE_ENV = previous; }
});
afterEach(() => vi.useRealTimers());
const tick = async () => { for (let i = 0; i < 30; i++) await Promise.resolve(); };
function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>(r => { resolve = r; });
  return { promise, resolve };
}
class Element {
  value = ""; disabled = false; style = {}; textContent = ""; innerHTML = "";
  className = ""; scrollTop = 0; scrollHeight = 0;
  parentElement = { style: {} }; option = { disabled: false };
  onclick?: (...args: any[]) => any; onchange?: (...args: any[]) => any;
  appendChild() {} append() {} replaceChildren() {}
  querySelector() { return this.option; }
}
type Stage = "microphone" | "resume" | "worklet" | "ticket" | "socket";
function harness(stage: Stage = "socket", initial = "openai-realtime", agree = true) {
  const elements = new Map<string, Element>();
  const el = (id: string) => {
    if (!elements.has(id)) elements.set(id, new Element());
    return elements.get(id)!;
  };
  Object.entries({ providerSel: initial, directionSel: "directed", inLang: "ru", outLang: "en", voiceSel: "marin" })
    .forEach(([id, value]) => { el(id).value = value; });
  const pause = deferred<any>(), sockets: Socket[] = [], track = { stop: vi.fn() };
  const stream = { getTracks: () => [track] };
  let block = stage !== "socket";
  let unknownBudget = false;
  const getUserMedia = vi.fn(() => stage === "microphone" && block ? pause.promise : Promise.resolve(stream));
  class Context {
    sampleRate = 24000; currentTime = 0; state = "running"; destination = {};
    audioWorklet = { addModule: vi.fn(() => stage === "worklet" && block ? pause.promise : Promise.resolve()) };
    resume() { return stage === "resume" && block ? pause.promise : Promise.resolve(); }
    async close() { this.state = "closed"; }
    createMediaStreamSource() { return { connect() {} }; }
  }
  class Socket {
    readyState = 0; binaryType = ""; sent: any[] = [];
    onopen?: () => void; onclose?: () => void; onmessage?: (event: any) => void;
    onerror?: () => void;
    constructor(public url: string) { sockets.push(this); }
    send(raw: string) { this.sent.push(JSON.parse(raw)); }
    open() { this.readyState = 1; this.onopen?.(); }
    close() { if (this.readyState === 3) return; this.readyState = 3; this.onclose?.(); }
    event(e: object) { this.onmessage?.({ data: JSON.stringify(e) }); }
  }
  const confirm = vi.fn(() => agree);
  const fetch = vi.fn((url: string) => {
    if (url.includes("live-budget")) return Promise.resolve({
      ok: true, json: async () => ({
        remainingMicroUsd: 19000000, runs: unknownBudget ? { old: { state: "unknown" } } : {},
      }),
    });
    const ticket = { ok: true, json: async () => ({ ticket: "fixture-only-admin-ticket" }) };
    return stage === "ticket" && block ? pause.promise : Promise.resolve(ticket);
  });
  const context = createContext({
    document: { getElementById: el, querySelector: el, createElement: () => new Element() },
    window: { AudioContext: Context }, AudioWorkletNode: class { port = {}; disconnect() {} },
    WebSocket: Socket, navigator: { mediaDevices: { getUserMedia } }, fetch, confirm,
    location: { protocol: "https:", host: "fixture.invalid" },
    URL: { createObjectURL: () => "blob:fixture", revokeObjectURL() {} },
    Blob, setTimeout, clearTimeout, console,
  });
  runInContext(script, context);
  return {
    el, sockets, confirm, fetch, getUserMedia, track,
    start: () => el("startBtn").onclick!(),
    stop: () => el("stopBtn").onclick!(),
    change: async (provider: string) => { el("providerSel").value = provider; await el("providerSel").onchange!(); },
    unblock: () => {
      block = false;
      pause.resolve(stage === "microphone" ? stream : stage === "ticket"
        ? { ok: true, json: async () => ({ ticket: "fixture-only-admin-ticket" }) } : undefined);
    },
    unknown: () => { unknownBudget = true; },
  };
}
describe("Actual embedded Translator UI startup and disconnect lifecycle, mocked APIs only", () => {
  it.each<Stage>(["microphone", "resume", "worklet", "ticket", "socket"])(
    "Realtime → Live during pending %s cannot change the submitted model or invent consent", async stage => {
      const h = harness(stage);
      const starting = h.start(); await tick();
      expect(h.el("providerSel").disabled).toBe(true);
      await h.change("openai-live-1.1");
      // Force even a programmatic mutation after onchange. The request must
      // remain immutable, not merely protected by disabled DOM controls.
      h.el("providerSel").value = "openai-live-1.1";
      h.unblock(); await starting;
      expect(h.sockets).toHaveLength(1);
      h.sockets[0].open();
      expect(h.sockets[0].sent[0]).toMatchObject({ provider: "openai-realtime", consent: false, inputLang: "ru", outputLang: "en", voice: "marin" });
      expect(h.confirm).not.toHaveBeenCalled();
      expect(h.fetch.mock.calls.some(([url]) => url.includes("live-budget"))).toBe(false);
      h.stop();
    },
  );
  it("Live startup sends exactly the settings that were confirmed, not later selectors", async () => {
    const h = harness("microphone", "openai-live-1.1");
    const starting = h.start(); await tick();
    expect(h.confirm).toHaveBeenCalledOnce();
    expect(h.confirm.mock.calls[0][0]).toContain("input ru, output en, voice marin");
    h.el("outLang").value = "es"; h.el("voiceSel").value = "cedar";
    h.unblock(); await starting; h.sockets[0].open();
    expect(h.sockets[0].sent[0]).toMatchObject({ provider: "openai-live-1.1", consent: true, outputLang: "en", voice: "marin" });
    h.sockets[0].close();
  });
  it("declining Live never obtains a microphone or creates a socket", async () => {
    const h = harness("socket", "openai-live-1.1", false);
    await h.start();
    expect(h.getUserMedia).not.toHaveBeenCalled();
    expect(h.sockets).toHaveLength(0);
    expect(h.el("startBtn").disabled).toBe(false);
    expect(h.el("providerSel").disabled).toBe(false);
  });
  it("Stop during microphone permission releases a late stream and never starts a session", async () => {
    const h = harness("microphone", "openai-live-1.1");
    const starting = h.start(); await tick();
    await h.start(); // duplicate gesture cannot open another attempt
    expect(h.getUserMedia).toHaveBeenCalledOnce();
    h.stop(); expect(h.el("startBtn").disabled).toBe(false);
    h.unblock(); await starting;
    expect(h.track.stop).toHaveBeenCalledOnce();
    expect(h.sockets).toHaveLength(0);
  });
  it("browser socket loss restores controls, retains UNKNOWN, never auto-restarts and respects the ledger", async () => {
    const h = harness("socket", "openai-live-1.1");
    await h.start(); const socket = h.sockets[0]; socket.open();
    socket.event({ type: "session_config", provider: "openai-live-1.1",
      capabilities: { turnLifecycle: false }, liveUsage: { usageSeconds: null, estimatedCostUsd: null } });
    h.unknown(); socket.close();
    expect(h.el("startBtn").disabled).toBe(false);
    expect(h.el("providerSel").disabled).toBe(false);
    expect(h.el("status").textContent).toContain("UNKNOWN");
    expect(h.track.stop).toHaveBeenCalledOnce();
    expect(h.sockets).toHaveLength(1);
    expect(h.el("summary").innerHTML).toContain("UNKNOWN");
    await h.start(); // manual retry is checked against budget BEFORE capture
    expect(h.sockets).toHaveLength(1);
    expect(h.getUserMedia).toHaveBeenCalledOnce();
  });
  it("missing stop ACK cannot leave controls disabled forever or create a new session", async () => {
    vi.useFakeTimers();
    const h = harness("socket", "openai-live-1.1");
    await h.start(); const socket = h.sockets[0]; socket.open();
    h.stop(); expect(h.el("startBtn").disabled).toBe(true);
    await vi.advanceTimersByTimeAsync(7001);
    expect(h.el("startBtn").disabled).toBe(false);
    expect(h.el("providerSel").disabled).toBe(false);
    expect(h.el("status").textContent).toContain("UNKNOWN");
    expect(h.sockets).toHaveLength(1);
  });
  it("a queued Realtime control restart cannot turn into an automatic Live start", async () => {
    vi.useFakeTimers();
    const h = harness(); await h.start(); h.sockets[0].open();
    h.el("voiceSel").value = "cedar"; h.el("voiceSel").onchange!();
    await h.change("openai-live-1.1");
    await vi.advanceTimersByTimeAsync(301);
    expect(h.sockets).toHaveLength(1);
    expect(h.confirm).not.toHaveBeenCalled();
    expect(h.getUserMedia).toHaveBeenCalledOnce();
    expect(h.el("startBtn").disabled).toBe(false);
  });
  it("normal Stop retains final usage before closing, without late-frame contamination", async () => {
    const h = harness("socket", "openai-live-1.1"); await h.start();
    const socket = h.sockets[0]; socket.open();
    socket.event({ type: "session_config", provider: "openai-live-1.1", capabilities: { turnLifecycle: false } });
    h.stop();
    expect(socket.sent.at(-1)).toEqual({ type: "stop" });
    expect(h.el("startBtn").disabled).toBe(true);
    socket.event({ type: "session_usage", usageSeconds: 12, estimatedCostUsd: 0.01 });
    socket.event({ type: "stopped" });
    expect(h.el("startBtn").disabled).toBe(false);
    expect(socket.readyState).toBe(3);
    const before = h.el("summary").innerHTML;
    expect(before).toContain("0.010");
    socket.event({ type: "session_usage", usageSeconds: null, estimatedCostUsd: null });
    expect(h.el("summary").innerHTML).toBe(before);
  });
});
