// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { readFileSync } from "node:fs";
import vm from "node:vm";

const root = `${process.cwd()}/server/meeting/public/`;
const html = readFileSync(root + "index.html", "utf8");
const script = readFileSync(root + "preflight.js", "utf8");
const policy = readFileSync(root + "policy.mjs", "utf8");
const pure = vm.runInNewContext(
  policy.replaceAll("export ", "") + "\n;({validateDevices,evaluateLoop,readPreferences,ROLES,PREFS_KEY,isBlackHoleChannels})",
);
const devices = [
  { kind: "audioinput", deviceId: "mic", label: "AirPods Microphone" },
  { kind: "audioinput", deviceId: "bh16", label: "BlackHole 16ch" },
  { kind: "audioinput", deviceId: "bh2-in", label: "BlackHole 2ch" },
  { kind: "audiooutput", deviceId: "ears", label: "AirPods Headphones" },
  { kind: "audiooutput", deviceId: "bh2", label: "BlackHole 2ch" },
  { kind: "audiooutput", deviceId: "bh16-out", label: "BlackHole 16ch" },
  { kind: "audioinput", deviceId: "default", label: "Default microphone" },
];
const config = { ownerMic: "mic", headphones: "ears", zoomIn: "bh16", zoomOut: "bh2" };
const $ = (id: string) => document.getElementById(id) as HTMLInputElement;

describe("meeting device and loop policy", () => {
  it("accepts exact four roles", () => {
    expect(pure.validateDevices(config, devices).zoomIn.deviceId).toBe("bh16");
  });
  it.each([
    { ownerMic: "" }, { ownerMic: "default" }, { ownerMic: "bh2-in" },
    { headphones: "bh16-out" }, { zoomIn: "bh2-in" }, { zoomOut: "bh16-out" },
    { headphones: "disconnected" }, { zoomOut: "ears" },
  ])("rejects missing, swapped, virtual or default route %j", change => {
    expect(() => pure.validateDevices({ ...config, ...change }, devices)).toThrow();
  });
  it("rejects undisclosed labels and prefix ambiguities", () => {
    expect(() => pure.validateDevices(config, devices.map(d => ({ ...d, label: "" })))).toThrow();
    expect(pure.isBlackHoleChannels("BlackHole 216ch", 16)).toBe(false);
  });
  it("requires active pilot AND quiet gaps; no false pass on constant tone or silence", () => {
    const bits = [0, 1, 0, 1];
    expect(pure.evaluateLoop([0, .03, 0, .03], bits)).toBe(true);
    for (const levels of [[0, 0, 0, 0], [.03, .03, .03, .03], [0, .03], [0, NaN, 0, .03]]) {
      expect(pure.evaluateLoop(levels, bits)).toBe(false);
    }
  });
  it("only reads role IDs from preferences and tolerates denied/corrupt storage", () => {
    expect(pure.readPreferences(null)).toEqual({});
    expect(pure.readPreferences({ getItem: () => "bad" })).toEqual({});
    expect(pure.readPreferences({ getItem: () => '{"ownerMic":"mic","audio":"private","zoomIn":42}' })).toEqual({ownerMic:"mic"});
  });
});

type MockNode = { kind: string; ctx: any; links: MockNode[]; connect: any; disconnect: any;
  gain: any; fftSize: number; getFloatTimeDomainData: any };
function fixture() {
  const contexts: any[] = [], tracks: any[] = [], nodes: MockNode[] = [];
  let pilot = 0;
  const makeNode = (kind: string, ctx: any) => {
    const n: MockNode = { kind, ctx, links: [], gain: {value: 1, setValueAtTime: vi.fn(), setTargetAtTime:vi.fn()},
      fftSize: 2048, connect:vi.fn(), disconnect:vi.fn(), getFloatTimeDomainData:(a:Float32Array)=>a.fill(0) };
    n.connect.mockImplementation((dest:MockNode)=>{n.links.push(dest);return dest;});
    n.gain.setTargetAtTime.mockImplementation((value:number)=>{pilot=value;});
    nodes.push(n);return n;
  };
  class Context extends EventTarget {
    state = "running"; sinkId = ""; currentTime = 0; destination = makeNode("destination", this);
    constructor() { super(); contexts.push(this); }
    async setSinkId(id: string) { this.sinkId = id; }
    resume = vi.fn(async () => {});
    close = vi.fn(async () => {this.state = "closed";});
    createAnalyser = () => makeNode("analyser", this);
    createGain = () => makeNode("gain", this);
    createMediaStreamSource = (stream: any) => makeNode("source:" + stream.id, this);
    createChannelSplitter = () => makeNode("splitter", this);
    createChannelMerger = () => makeNode("merger", this);
    createOscillator = () => Object.assign(makeNode("oscillator",this), {
      frequency:{value:0},start:vi.fn(),stop:vi.fn(),
    });
  }
  const media = new EventTarget() as any;
  media.enumerateDevices = vi.fn(async () => devices);
  const browser = new EventTarget();
  const makeStream = (id = "permission") => {
    const track = Object.assign(new EventTarget(), { readyState: "live",
      getSettings: () => ({deviceId:id}), stop:vi.fn() });
    tracks.push(track);
    return { id, getTracks:()=>[track], getAudioTracks:()=>[track] };
  };
  media.getUserMedia = vi.fn(async (opts:any) => makeStream(opts.audio?.deviceId?.exact));
  const net = vi.fn(() => {throw Error("Network forbidden in preflight");});
  const scope = {
    document, window:{isSecureContext:true, AudioContext:Context, localStorage,
      addEventListener:browser.addEventListener.bind(browser)},
    navigator:{mediaDevices:media}, AudioContext:Context, Option, Float32Array,
    requestAnimationFrame:vi.fn(()=>1),cancelAnimationFrame:vi.fn(),setTimeout,clearTimeout,
    fetch:net, WebSocket:net, CustomEvent, ...pure,
  };
  vm.runInNewContext(script.replace(/^import .+;\n/, "").replace(/^export /gm, ""), scope);
  const ready = async () => {
    $("discover").click();
    await flush();
    for (const [key,value] of Object.entries(config)) $(key).value = value;
  };
  const begin = async () => { await ready(); $("start").click(); await flush(); };
  return {contexts, tracks, nodes, media, browser, makeStream, Context, scope, net, ready, begin,
    pilot:()=>pilot};
}
async function flush() { for(let i=0;i<30;i++) await Promise.resolve(); }
const visibilityListeners:EventListenerOrEventListenerObject[]=[];
beforeEach(() => {
  document.documentElement.innerHTML = html.replace(/<!doctype html>/i, "");
  localStorage.clear();
  const add=document.addEventListener.bind(document);
  vi.spyOn(document,"addEventListener").mockImplementation(((type:string,listener:any,options:any)=>{
    if(type==="visibilitychange")visibilityListeners.push(listener);
    add(type,listener,options);
  }) as any);
});
afterEach(() => {
  for(const listener of visibilityListeners.splice(0))document.removeEventListener("visibilitychange",listener);
  vi.restoreAllMocks(); vi.useRealTimers();
});

describe("actual preflight browser script, offline", () => {
  it("does not request a microphone or network on load", () => {
    const f=fixture();
    expect(f.media.getUserMedia).not.toHaveBeenCalled();
    expect(f.net).not.toHaveBeenCalled();
    expect($("loop").disabled).toBe(true);
  });
  it("connects owner ONLY through zero gain; guest only to headphones; no AI network", async () => {
    const f=fixture(); await f.begin();
    expect($("error").hidden).toBe(true);
    expect($("stop").disabled).toBe(false);
    const owner=f.nodes.find(n=>n.kind==="source:mic")!;
    const path=[owner,owner.links[0],owner.links[0].links[0],owner.links[0].links[0].links[0]];
    expect(path.map(n=>n.kind)).toEqual(["source:mic","analyser","gain","destination"]);
    expect(path[2].gain.value).toBe(0);
    expect(path.at(-1)!.ctx.sinkId).toBe("bh2");
    const guest=f.nodes.find(n=>n.kind==="source:bh16")!;
    expect(guest.ctx.sinkId).toBe("ears");
    expect(f.net).not.toHaveBeenCalled();
    $("stop").click();
    expect(f.tracks.every(t=>t.stop.mock.calls.length>0)).toBe(true);
    expect(f.contexts.every(c=>c.close.mock.calls.length>0)).toBe(true);
  });
  it("enables monitoring explicitly, and pause does not cut the guest path", async () => {
    const f=fixture();await f.begin();
    expect($("monitor").checked).toBe(false);
    $("monitor").click();
    const guestGain=f.nodes.find(n=>n.kind==="gain"&&n.ctx.sinkId==="ears")!;
    expect(guestGain.gain.setValueAtTime).toHaveBeenLastCalledWith(1,0);
    $("pause").click();
    expect($("paused").hidden).toBe(false);
    expect(f.tracks.at(-1).stop).not.toHaveBeenCalled();
    expect($("loop").disabled).toBe(true);
  });
  it("prevents a digital tone until the user confirms the external call is muted", async () => {
    const f=fixture();await f.begin();
    expect($("loop").disabled).toBe(true);
    $("testConsent").click();
    expect($("loop").disabled).toBe(false);
    $("pause").click();
    expect($("loop").disabled).toBe(true);
  });
  it("keeps exact routes when only default/communications devices change", async () => {
    const f=fixture();await f.begin();
    f.media.enumerateDevices.mockResolvedValue([...devices,{kind:"audiooutput",deviceId:"communications",label:"Zoom communications"}]);
    f.media.dispatchEvent(new Event("devicechange"));await flush();
    expect($("stop").disabled).toBe(false);
    expect(f.contexts.every(c=>!c.close.mock.calls.length)).toBe(true);
    expect($("audioEvents").textContent).toContain("devicechange.verified");
    expect(f.net).not.toHaveBeenCalled();
  });
  it("stops rather than silently substitutes a missing selected device", async () => {
    const f=fixture(); await f.begin();
    f.media.enumerateDevices.mockResolvedValue(devices.filter(d=>d.deviceId!=="ears"));
    f.media.dispatchEvent(new Event("devicechange"));await flush();
    expect($("stop").disabled).toBe(true);
    expect($("audioReason").textContent).toContain("devicechange.failed");
    expect($("audioReason").textContent).toContain("Наушники");
    expect(f.tracks.every(t=>t.stop.mock.calls.length>0)).toBe(true);
  });
  it("shows unreadable device inventory, without claiming a specific hardware failure",async()=>{
    const f=fixture();await f.begin();
    f.media.enumerateDevices.mockRejectedValue(Error("inventory unavailable"));
    f.media.dispatchEvent(new Event("devicechange"));await flush();
    expect($("stop").disabled).toBe(true);
    expect($("audioReason").textContent).toContain("inventory unavailable");
  });
  it("ignores stale successful verification after a later device disappearance",async()=>{
    const f=fixture();await f.begin();
    let resolve:any;
    f.media.enumerateDevices.mockImplementationOnce(()=>new Promise(r=>{resolve=r;}))
      .mockResolvedValueOnce(devices.filter(d=>d.deviceId!=="bh2"));
    f.media.dispatchEvent(new Event("devicechange"));
    f.media.dispatchEvent(new Event("devicechange"));await flush();
    resolve(devices);await flush();
    expect($("stop").disabled).toBe(true);
    expect($("audioReason").textContent).toContain("Выход 2ch");
    expect($("audioEvents").textContent).not.toContain("devicechange.verified");
  });
  it("does not stop on blur, focus or hidden tab and records them locally",async()=>{
    const f=fixture();await f.begin();
    f.browser.dispatchEvent(new Event("blur"));
    document.dispatchEvent(new Event("visibilitychange"));
    f.browser.dispatchEvent(new Event("focus"));
    expect($("stop").disabled).toBe(false);
    expect($("audioEvents").textContent).toContain("window.blur");
    expect($("audioEvents").textContent).toContain("visibilitychange");
    expect(f.net).not.toHaveBeenCalled();
  });
  it("preserves the original interruption reason when closing the other context",async()=>{
    const f=fixture();await f.begin();
    f.contexts[1].state="interrupted";f.contexts[1].dispatchEvent(new Event("statechange"));
    f.contexts[0].dispatchEvent(new Event("statechange"));
    expect($("audioReason").textContent).toContain("Выход 2ch");
    expect($("audioReason").textContent).toContain("interrupted");
    expect($("stop").disabled).toBe(true);
  });
  it("distinguishes an ended input and a genuine page unload",async()=>{
    const f=fixture();await f.begin();
    f.tracks.find(t=>t.getSettings().deviceId==="mic").dispatchEvent(new Event("ended"));
    expect($("audioReason").textContent).toContain("track.ended");
    await f.begin();f.browser.dispatchEvent(new Event("pagehide"));
    expect($("audioReason").textContent).toContain("pagehide");
    expect($("stop").disabled).toBe(true);
  });
  it("closes resources when selection changes and stores only IDs", async () => {
    const f=fixture();await f.begin();
    $("headphones").dispatchEvent(new Event("change"));
    expect($("stop").disabled).toBe(true);
    expect(Object.keys(JSON.parse(localStorage.getItem(pure.PREFS_KEY)!))).toEqual(pure.ROLES);
  });
  it("rejects a browser that substitutes the requested input", async () => {
    const f=fixture();await f.ready();
    f.media.getUserMedia.mockImplementation(async()=>f.makeStream("wrong-device"));
    $("start").click();await flush();
    expect($("error").textContent).toContain("подменил");
    expect(f.tracks.every(t=>t.stop.mock.calls.length>0)).toBe(true);
    expect($("stop").disabled).toBe(true);
  });
  it("cancels pending start without resurrecting a late capture", async () => {
    const f=fixture();await f.ready();
    let resolve:any;
    f.media.getUserMedia.mockImplementationOnce(()=>new Promise(r=>{resolve=r;}));
    $("start").click();await flush();
    $("stop").click();
    expect(f.contexts.every(c=>c.close.mock.calls.length>0)).toBe(true);
    const late=f.makeStream("mic");resolve(late);await flush();
    expect(late.getTracks()[0].stop).toHaveBeenCalled();
    expect($("stop").disabled).toBe(true);
    expect($("status").textContent).toBe("Звук выключен");
  });
  it("freezes selection before await, cancelling if edited during startup", async () => {
    const f=fixture();await f.ready();
    let resolve:any;
    f.media.enumerateDevices.mockImplementationOnce(()=>new Promise(r=>{resolve=r;}));
    $("start").click();
    $("zoomOut").value="bh16-out";$("zoomOut").dispatchEvent(new Event("change"));
    resolve(devices);await flush();
    expect(f.contexts.length).toBe(0);
    expect($("stop").disabled).toBe(true);
  });
  it("fails closed when Chrome interrupts an output context", async () => {
    const f=fixture();await f.begin();
    f.contexts[0].state="suspended";f.contexts[0].dispatchEvent(new Event("statechange"));
    expect($("error").textContent).toContain("Chrome прервал");
    expect($("stop").disabled).toBe(true);
  });
  it("measures the digital pilot, closes temporary capture, and never opens owner speech", async () => {
    vi.useFakeTimers();
    const f=fixture();await f.begin();
    $("testConsent").click();$("loop").click();await flush();
    const loopAnalyser=f.nodes.filter(n=>n.kind==="analyser").at(-1)!;
    loopAnalyser.getFloatTimeDomainData=(data:Float32Array)=>data.fill(f.pilot());
    await vi.advanceTimersByTimeAsync(1500);
    expect($("loopResult").dataset.result).toBe("pass");
    expect(f.tracks.at(-1).getSettings().deviceId).toBe("bh2-in");
    expect(f.tracks.at(-1).stop).toHaveBeenCalled();
    const ownerGain=f.nodes.find(n=>n.kind==="gain"&&n.ctx.sinkId==="bh2")!;
    expect(ownerGain.gain.value).toBe(0);
  });
  it("does not green-light a pilot leaking into the guest input", async () => {
    vi.useFakeTimers();
    const f=fixture();await f.begin();
    $("testConsent").click();$("loop").click();await flush();
    for(const n of f.nodes.filter(n=>n.kind==="analyser")) {
      n.getFloatTimeDomainData=(data:Float32Array)=>data.fill(f.pilot());
    }
    await vi.advanceTimersByTimeAsync(1500);
    expect($("loopResult").dataset.result).toBe("fail");
    expect($("loopResult").textContent).toContain("Возможна петля");
  });
  it("stops the test oscillator immediately on pause and never resumes it automatically", async () => {
    vi.useFakeTimers();
    const f=fixture();await f.begin();
    $("testConsent").click();$("loop").click();await flush();
    const osc=f.nodes.find(n=>n.kind==="oscillator")! as any;
    $("pause").click();
    expect(osc.stop).toHaveBeenCalled();
    expect(f.tracks.at(-1).stop).toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(1500);
    expect($("loopResult").dataset.result).toBe("fail");
    $("pause").click();
    expect(osc.start).toHaveBeenCalledTimes(1);
  });
});
