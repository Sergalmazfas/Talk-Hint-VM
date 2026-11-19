// @vitest-environment jsdom
import React, { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
const sdk = vi.hoisted(() => ({ create: vi.fn(), play: vi.fn(), end: vi.fn(), hooks: {} as any }));
vi.mock("retell-client-js-sdk", () => ({ RetellClient: class {
  constructor(options: any) { if (options.key) throw Error("A browser key must never be supplied"); }
  createWebCall(options: any) {
    sdk.create(options); sdk.hooks = options.hooks;
    return { ready: Promise.resolve(), analyzerComponent: { analyser: { connect: vi.fn(), disconnect: vi.fn() } },
      startAudioPlayback: sdk.play, end: sdk.end };
  }
} }));
vi.mock("../../client/src/pages/agata-voice-lab.css", () => ({}));
import AgataVoiceLab from "../../client/src/pages/agata-voice-lab";
import { AGATA_LIVE_BASE as BASE } from "../../shared/agataVoiceLive";

let root: Root | undefined, host: HTMLDivElement;
const series = "80a5334d-ea08-4f7b-82ec-7c5dd1f06d5f", session = "4782d91f-0406-4583-bc80-42d893594dde";
const ended = { id: session, variant: "A", state: "ended", callId: "call_fixture", endReason: "user_closed",
  maxSeconds: 180, committedUsd: 0.1, modelUnknownUsd: 0, turns: [], statistics: [], activeTurn: null };
const baseStatus = { ready: true, baselineCommit: "frozen-production-commit", model: "gpt-6-sol", voice: "retell-Merritt",
  seriesCapUsd: 2, dailyLimitUsd: 5, commonBudget: { limitUsd: 5, availableUsd: 5, committedUsd: 0 }, scene: ["Same GAF scene"] };
const approved = { ...baseStatus, series: { id: series, capUsd: 2, committedUsd: 0, availableUsd: 2 } };
beforeEach(() => { sdk.create.mockClear(); sdk.end.mockClear(); sdk.play.mockReset().mockResolvedValue(undefined); });
afterEach(async () => {
  await act(async () => root?.unmount()); host?.remove(); root = undefined;
  vi.unstubAllGlobals(); vi.restoreAllMocks();
});
async function mount() {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  host = document.createElement("div"); document.body.append(host); root = createRoot(host);
  await act(async () => { root!.render(React.createElement(AgataVoiceLab)); });
}
const button = (name: string) => Array.from(host.querySelectorAll("button")).find(b => b.textContent?.includes(name))!;
it("explains actual baseline drift without launching a paid call", async () => {
  network({ ...baseStatus, ready: false, error: "AGATA_LAB_PRODUCTION_BASELINE_CHANGED" });
  await mount();
  expect(host.textContent).toContain("Рабочие настройки production-Агаты отличаются");
  expect(host.textContent).not.toContain("AGATA_LAB_PRODUCTION_BASELINE_CHANGED");
  expect(sdk.create).not.toHaveBeenCalled();
});
function audio() {
  const track = { stop: vi.fn(), addEventListener: vi.fn() };
  const getUserMedia = vi.fn(async () => ({ getTracks: () => [track] } as unknown as MediaStream));
  const media = new EventTarget() as EventTarget & { getUserMedia: typeof getUserMedia };
  media.getUserMedia = getUserMedia;
  Object.defineProperty(navigator, "mediaDevices", { configurable: true, value: media });
  vi.spyOn(document, "visibilityState", "get").mockReturnValue("visible");
  const ctx = { state: "running", resume: vi.fn(async () => {}), close: vi.fn(async () => {}),
    createAnalyser: () => ({ fftSize: 1024, disconnect: vi.fn(),
      getFloatTimeDomainData: (samples: Float32Array) => samples.fill(0) }),
    createMediaStreamSource: () => ({ connect: vi.fn(), disconnect: vi.fn() }),
  };
  vi.stubGlobal("AudioContext", vi.fn(function () { return ctx; }));
  vi.stubGlobal("requestAnimationFrame", vi.fn(() => 1)); vi.stubGlobal("cancelAnimationFrame", vi.fn());
  vi.stubGlobal("EventSource", class extends EventTarget { close = vi.fn(); });
  return { track, getUserMedia, ctx };
}
function network(initial: any = baseStatus, lost = false, capExpected = 10) {
  let status = initial;
  const net = vi.fn(async (url: string, init?: RequestInit) => {
    const body = init?.body ? JSON.parse(String(init.body)) : {};
    if (init?.method === "POST") expect((init.headers as any)["X-Agata-Voice-Lab"]).toBe("1");
    let result: any = {};
    if (url.endsWith("/status")) result = status;
    else if (url.endsWith("/series")) {
      expect(body.capUsd).toBe(capExpected); expect(body.consent).toBe(true);
      status = {...approved,series:{...approved.series,capUsd:capExpected,availableUsd:capExpected}};
      result = { seriesId: series, status };
    } else if (url.endsWith("/sessions") && init?.method === "POST") {
      if (lost) throw new TypeError("Network response lost");
      result = { id: session, agentId: "agent_lab_A", maxSeconds: 180, report: { ...ended, state: "active" },
        call: { call_id: "call_fixture", access_token: "fixture-not-a-real-token", ice_servers: [] } };
      status = { ...approved, session: result.report };
    } else if (url.endsWith("/stop")) { result = ended; status = { ...approved, session: ended }; }
    else if (url.endsWith("/joined")) result = { joined: true };
    else if (url.includes("/sessions/")) result = { ...ended, state: "active" };
    return new Response(JSON.stringify(result));
  });
  vi.stubGlobal("fetch", net); return net;
}
it("loads readiness without microphone, consent, SDK or paid network side effects", async () => {
  const probe = audio(), net = network();
  await mount();
  expect(host.textContent).toContain("gpt-6-sol");
  expect(button("Подтвердить лимит").disabled).toBe(true);
  expect(net.mock.calls.every(([url, init]) => [BASE+"/status",BASE+"/reports"].includes(url) && !init?.method)).toBe(true);
  expect(probe.getUserMedia).not.toHaveBeenCalled(); expect(sdk.create).not.toHaveBeenCalled();
});
it.each([
  ["daily_budget_reached", "Остановлено защитой бюджета"],
  ["silence_30s", "Разговор завершён после 30 секунд тишины"],
  ["session_limit", "Достигнута максимальная длительность"],
])("shows authoritative %s instead of claiming a connection failure", async (endReason, expected) => {
  audio();
  const net = network({ ...approved, session: { ...ended, endReason,
    budgetReservation: { policy: "dialogue-share-v1", voiceReservedUsd: 0.4, modelRoomAtStartUsd: 1.6 } } });
  await mount();
  expect(host.textContent).toContain(expected);
  expect(host.textContent).toContain("Учтено: расходы + резервы");
  expect(host.textContent).not.toContain("Расход подтверждён");
  expect(host.textContent).not.toContain("Check your connection");
  expect(net.mock.calls.some(([url, init]) => url.endsWith("/sessions") && init?.method === "POST")).toBe(false);
  expect(sdk.create).not.toHaveBeenCalled();
});
it("shows an admin error, never a fake ready state", async () => {
  vi.stubGlobal("fetch", vi.fn(async () => new Response(JSON.stringify({ error: "Admin access required" }), { status: 403 })));
  await mount();
  expect(host.querySelector('[role="alert"]')?.textContent).toContain("Admin access required");
  expect(button("Подтвердить лимит").disabled).toBe(true);
});
it("requires explicit cap consent, then one Start creates one SDK call; Stop releases both audio and cloud", async () => {
  const probe = audio(), net = network();
  await mount();
  await act(async () => (host.querySelector('input[type="checkbox"]') as HTMLInputElement).click());
  await act(async () => button("Подтвердить лимит").click());
  expect(probe.getUserMedia).not.toHaveBeenCalled();
  expect(net.mock.calls.filter(([url]) => url.endsWith("/sessions"))).toHaveLength(0);
  await act(async () => button("Начать вариант A").click());
  expect(probe.getUserMedia).toHaveBeenCalledOnce(); expect(sdk.create).toHaveBeenCalledOnce();
  expect(sdk.play).toHaveBeenCalledOnce();
  await act(async () => sdk.hooks.onStatus("live"));
  expect(host.textContent).toContain("Вариант A");
  await act(async () => button("Остановить").click());
  expect(probe.track.stop).toHaveBeenCalledOnce(); expect(sdk.end).toHaveBeenCalled();
  expect(net.mock.calls.filter(([url]) => url.endsWith("/sessions"))).toHaveLength(1);
  expect(net.mock.calls.some(([url]) => url.endsWith("/joined"))).toBe(true);
  expect(net.mock.calls.some(([url]) => url.endsWith("/stop"))).toBe(true);
});
it.each(["known refusal","lost response"])("allows retry of free limit approval after %s, without any paid admission",async mode=>{
  audio();const net=network();await mount();
  await act(async()=> (host.querySelector('input[type="checkbox"]') as HTMLInputElement).click());
  if(mode==="known refusal")net.mockImplementationOnce(async()=>new Response(JSON.stringify({error:"AGATA_LAB_OWNER_CHAT_REQUIRED"}),{status:409}));
  else net.mockRejectedValueOnce(new TypeError("Response lost"));
  await act(async()=>button("Подтвердить лимит").click());
  expect(button("Подтвердить лимит").disabled).toBe(false);
  expect(host.textContent).toContain("можно повторить");
  await act(async()=>button("Подтвердить лимит").click());
  const approvals=net.mock.calls.filter(([url])=>url.endsWith("/series"));
  expect(approvals).toHaveLength(2);
  if(mode==="lost response")expect(JSON.parse(String(approvals[0][1]?.body)).clientRequestId)
    .toBe(JSON.parse(String(approvals[1][1]?.body)).clientRequestId);
  expect(net.mock.calls.some(([url])=>url.endsWith("/sessions"))).toBe(false);
  expect(button("Начать вариант A")).toBeTruthy();
});
it("lets the owner choose $100, resets consent when editing, and does not start a call on approval",async()=>{
  audio();const net=network(baseStatus,false,100);await mount();
  await act(async()=> (host.querySelector('input[type="checkbox"]') as HTMLInputElement).click());
  const field=host.querySelector('input[type="number"]') as HTMLInputElement;
  await act(async()=>{
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype,"value")!.set!.call(field,"100");
    field.dispatchEvent(new Event("input",{bubbles:true}));
  });
  expect(button("Подтвердить лимит").disabled).toBe(true);
  await act(async()=> (host.querySelector('input[type="checkbox"]') as HTMLInputElement).click());
  await act(async()=>button("Подтвердить лимит").click());
  expect(host.textContent).toContain("$100.00");
  expect(net.mock.calls.some(([url])=>url.endsWith("/sessions"))).toBe(false);
  expect(sdk.create).not.toHaveBeenCalled();
  expect(button("Начать вариант A").disabled).toBe(false);
  await act(async()=>{
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype,"value")!.set!.call(field,"200");
    field.dispatchEvent(new Event("input",{bubbles:true}));
  });
  expect(button("Начать вариант A").disabled).toBe(true);
  expect((host.querySelector('input[type="checkbox"]') as HTMLInputElement).checked).toBe(false);
});
it("can stop A and start B with a fresh paid request key, without re-approving the day",async()=>{
  audio();const net=network(approved);await mount();
  await act(async()=>button("Начать вариант A").click());
  await act(async()=>button("Остановить").click());
  await act(async()=>{(host.querySelector('[role="radio"][aria-pressed="false"]') as HTMLButtonElement).click();});
  await act(async()=>button("Начать вариант B").click());
  const starts=net.mock.calls.filter(([url])=>url.endsWith("/sessions")).map(([,init])=>JSON.parse(String(init?.body)));
  expect(starts.map(s=>s.variant)).toEqual(["A","B"]);
  expect(starts[0].clientRequestId).not.toBe(starts[1].clientRequestId);
  expect(net.mock.calls.some(([url])=>url.endsWith("/series"))).toBe(false);
});
it("downloads a previous trial's JSON after reloading the page without starting another call",async()=>{
  const net=network(),original=net.getMockImplementation()!;
  net.mockImplementation(async(url,init)=>url.endsWith("/reports")?new Response(JSON.stringify({
    sessions:[{...ended,createdAt:"2026-11-18T23:00:00Z"}],nextCursor:null
  })):original(url,init));
  const create=vi.fn((_blob:Blob)=>"blob:fixture"),release=vi.fn();
  vi.stubGlobal("URL",class extends URL {static createObjectURL=create;static revokeObjectURL=release;});
  const click=vi.spyOn(HTMLAnchorElement.prototype,"click").mockImplementation(()=>{});
  await mount();
  await act(async()=>button("Скачать JSON").click());
  expect(create).toHaveBeenCalledOnce();expect(create.mock.calls[0][0].type).toBe("application/json");
  expect(click).toHaveBeenCalledOnce();expect(sdk.create).not.toHaveBeenCalled();
  expect(net.mock.calls.some(([url,init])=>url.endsWith("/sessions")&&init?.method==="POST")).toBe(false);
  // Revoke while the stub URL implementation is still installed.
  await new Promise(resolve=>setTimeout(resolve,1050));
  expect(release).toHaveBeenCalledOnce();
});
it("does not pay if local microphone setup fails", async () => {
  const probe = audio(), net = network(approved);
  probe.getUserMedia.mockRejectedValueOnce(new Error("Permission denied"));
  await mount();
  await act(async () => button("Начать вариант A").click());
  expect(sdk.create).not.toHaveBeenCalled();
  expect(net.mock.calls.some(([url]) => url.endsWith("/sessions"))).toBe(false);
});
it("retains an uncertain admission and prevents a second paid request", async () => {
  const probe = audio(), net = network(approved, true);
  await mount();
  await act(async () => button("Начать вариант A").click());
  expect(host.textContent).toContain("повтор заблокирован");
  expect(button("Начать вариант A").disabled).toBe(true);
  expect(net.mock.calls.filter(([url]) => url.endsWith("/sessions"))).toHaveLength(1);
  expect(probe.track.stop).toHaveBeenCalledOnce(); expect(sdk.create).not.toHaveBeenCalled();
});
it("does not resume a server session's microphone or audio after loading the page", async () => {
  const probe = audio(); network({ ...approved, session: { ...ended, state: "active" } });
  await mount();
  expect(button("Начать вариант A").disabled).toBe(true);
  expect(button("Остановить")).toBeTruthy();
  expect(probe.getUserMedia).not.toHaveBeenCalled(); expect(sdk.create).not.toHaveBeenCalled();
});
it("discards a late microphone grant after unmount without paying", async () => {
  const probe = audio(), net = network(approved);
  let grant!: (value: MediaStream) => void;
  probe.getUserMedia.mockReturnValueOnce(new Promise(resolve => { grant = resolve; }));
  await mount();
  await act(async () => button("Начать вариант A").click());
  await act(async () => { root!.unmount(); root = undefined; });
  await act(async () => grant({ getTracks: () => [probe.track] } as unknown as MediaStream));
  expect(probe.track.stop).toHaveBeenCalledOnce();
  expect(net.mock.calls.some(([url]) => url.endsWith("/sessions"))).toBe(false);
});
