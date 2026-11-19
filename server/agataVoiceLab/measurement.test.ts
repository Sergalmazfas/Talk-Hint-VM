import { describe, it, expect, vi } from "vitest";
import { BrowserSignalProbe, MEASUREMENT_METHOD, SignalClock, rmsDbfs,
  type ProbeState, type SignalEvent } from "../../client/src/lib/agata-voice-measurement";

describe("owner-selected no-recording signal estimate", () => {
  it("records approval of an estimate, not a physical timing guarantee", () => {
    expect(MEASUREMENT_METHOD.id).toBe("signal_estimate_without_recording");
    expect(MEASUREMENT_METHOD.physicalUncertaintyMs).toBeNull();
  });
  it("computes scalar RMS without changing or retaining the input", () => {
    const samples = new Float32Array([0.1, -0.1, 0.1, -0.1]);
    expect(rmsDbfs(samples)).toBeCloseTo(-20, 3);
    expect(samples).toEqual(new Float32Array([0.1, -0.1, 0.1, -0.1]));
    expect(rmsDbfs(new Float32Array())).toBe(-120);
    expect(rmsDbfs(new Float32Array([0, 0]))).toBe(-120);
    expect(rmsDbfs(new Float32Array([2]))).toBe(0);
    expect(() => rmsDbfs(new Float32Array([NaN]))).toThrow("AUDIO_FRAME_INVALID");
  });
  function signal() {
    const events: SignalEvent[] = [];
    const clock = new SignalClock(e => events.push(e));
    const frames = (from: number, to: number, inputDb: number, outputDb?: number) => {
      for (let t = from; t <= to; t += 32) clock.frame(t, inputDb, outputDb);
    };
    return { events, clock, frames };
  }
  it("backdates speech end to last above-threshold sample rather than adding the silence timer", () => {
    const s = signal();
    s.frames(0, 160, -20); s.frames(192, 800, -100);
    expect(s.events).toEqual([{ kind: "speech_end", atMs: 160, epoch: 0,
      samplingUncertaintyMs: 32, inputDuringOutput: false }]);
    s.frames(832, 1200, -100);
    expect(s.events).toHaveLength(1);
  });
  it("does not classify silence or short clicks as a completed phrase", () => {
    const s = signal(); s.frames(0, 160, -100);
    for (let t = 192; t < 800; t += 32) s.clock.frame(t, t % 64 ? -10 : -100, undefined);
    s.frames(800, 1600, -100);
    expect(s.events).toEqual([]);
  });
  it("does not cut a natural short pause into two phrase ends", () => {
    const s = signal(); s.frames(0, 160, -20); s.frames(192, 480, -100);
    s.frames(512, 672, -20); s.frames(704, 1344, -100);
    expect(s.events.filter(e => e.kind === "speech_end")).toHaveLength(1);
    expect(s.events[0].atMs).toBe(672);
  });
  it("flags possible microphone echo/overlap instead of claiming verified speech", () => {
    const s = signal(); s.frames(0, 160, -20, -25); s.frames(192, 800, -100, -25);
    expect(s.events.find(e => e.kind === "speech_end")?.inputDuringOutput).toBe(true);
  });
  it("uses observed output energy, not a talking notification", () => {
    const s = signal(); s.frames(0, 96, -100, -100);
    s.frames(128, 256, -100, -25);
    expect(s.events).toEqual([{ kind: "output_start", atMs: 128, epoch: 0, samplingUncertaintyMs: 32 }]);
  });
  it("rejects separated clicks and ignores short syllable gaps in output", () => {
    const s = signal();
    s.clock.frame(0, -100, -20); s.clock.frame(32, -100, -100);
    s.clock.frame(64, -100, -20); s.clock.frame(96, -100, -100);
    expect(s.events).toHaveLength(0);
    s.frames(128, 256, -100, -20); s.frames(288, 320, -100, -100);
    s.frames(352, 480, -100, -20);
    expect(s.events.filter(e => e.kind === "output_start")).toHaveLength(1);
  });
  it("invalidates on tab-throttled gaps rather than manufacturing a cross-pause result", () => {
    const s = signal(); s.frames(0, 160, -20);
    s.clock.frame(2000, -100, -100); s.frames(2032, 2672, -100);
    expect(s.events.map(e => e.kind)).toEqual(["invalidated"]);
    expect(s.clock.epoch).toBe(1);
  });
  it("invalidates when the monotonic clock goes backwards", () => {
    const s = signal(); s.clock.frame(100, -20, undefined); s.clock.frame(50, -100, undefined);
    expect(s.events[0].kind).toBe("invalidated");
  });
  it.each([NaN, Infinity, -1])("rejects invalid timestamps %s", value => {
    const s = signal(); expect(() => s.clock.frame(value, -20, undefined)).toThrow("AUDIO_CLOCK_INVALID");
  });
});

function environment() {
  let time = 0, visible = true, requestId = 0, scheduled: (() => void) | undefined;
  let timer: (() => void) | undefined;
  const track = { stop: vi.fn(), addEventListener: vi.fn() };
  const stream = { getTracks: () => [track] } as unknown as MediaStream;
  const input = { fftSize: 1024, disconnect: vi.fn(),
    getFloatTimeDomainData: vi.fn((values: Float32Array) => values.fill(0.1)) };
  const toneNode = { ...input, disconnect: vi.fn() };
  const oscillator = { frequency: { value: 0 }, connect: vi.fn(), disconnect: vi.fn(),
    start: vi.fn(), stop: vi.fn(), onended: null as (() => void) | null };
  const gain = { gain: { value: 0 }, connect: vi.fn(), disconnect: vi.fn() };
  let analyserCalls = 0;
  const source = { connect: vi.fn(), disconnect: vi.fn() };
  const ctx = { state: "running", currentTime: 0, destination: {},
    resume: vi.fn(async () => {}), close: vi.fn(async () => {}),
    createAnalyser: () => ++analyserCalls === 1 ? input : { ...toneNode, connect: vi.fn() },
    createMediaStreamSource: () => source,
    createOscillator: () => oscillator, createGain: () => gain,
  };
  const media = { getUserMedia: vi.fn(async () => stream) };
  const states: ProbeState[] = [], events: SignalEvent[] = [];
  const env = { media, context: () => ctx as unknown as AudioContext,
    now: () => time, visible: () => visible,
    raf: (fn: FrameRequestCallback) => { scheduled = () => fn(time); return ++requestId; },
    cancel: vi.fn(() => { scheduled = undefined; }),
    timer: (fn: () => void, ms: number) => { expect(ms).toBe(12_000); timer = fn; return 1 as any; },
    clearTimer: vi.fn(),
  };
  const probe = new BrowserSignalProbe(s => states.push(s), e => events.push(e), env);
  return { probe, states, events, ctx, track, input, media, oscillator, gain, source,
    tick: (ms = 32) => { time += ms; const next = scheduled; scheduled = undefined; next?.(); },
    expire: () => timer?.(), hide: () => { visible = false; } };
}

describe("real browser preflight lifecycle without paid or recording APIs", () => {
  it("first output attachment preserves the microphone epoch; replacement invalidates it", async () => {
    const e = environment(); await e.probe.start();
    const before = e.events.filter(event => event.kind === "invalidated").length;
    e.probe.attachSdkOutput({} as AnalyserNode);
    expect(e.events.filter(event => event.kind === "invalidated")).toHaveLength(before);
    e.probe.attachSdkOutput({} as AnalyserNode);
    expect(e.events.filter(event => event.kind === "invalidated")).toHaveLength(before + 1);
    e.probe.stop();
  });
  it("collects T0 then first remote sound T5 on one clock without recording", async () => {
    const e = environment(); await e.probe.start();
    for (let i = 0; i < 6; i++) e.tick();
    e.input.getFloatTimeDomainData.mockImplementation(values => values.fill(0));
    for (let i = 0; i < 20; i++) e.tick();
    const end = e.events.find(event => event.kind === "speech_end");
    expect(end?.atMs).toBe(192);
    e.probe.attachSdkOutput({ context: { state: "running" },
      getFloatTimeDomainData: (values: Float32Array) => values.fill(0.1) } as unknown as AnalyserNode);
    for (let i = 0; i < 3; i++) e.tick();
    const start = e.events.find(event => event.kind === "output_start");
    expect(start?.epoch).toBe(end?.epoch);
    expect(start?.atMs).toBe(864);
    expect(start!.atMs - end!.atMs).toBe(672);
    e.probe.stop();
  });
  it("does nothing on construction; start is an explicit operation, mic is not monitored to speaker", async () => {
    const e = environment(); expect(e.media.getUserMedia).not.toHaveBeenCalled();
    expect(e.ctx.resume).not.toHaveBeenCalled();
    await e.probe.start();
    expect(e.media.getUserMedia).toHaveBeenCalledWith({ audio: {
      echoCancellation: true, noiseSuppression: true, autoGainControl: true,
    }, video: false });
    expect(e.source.connect).toHaveBeenCalledTimes(1);
    expect(e.source.connect).toHaveBeenCalledWith(e.input);
    e.tick(); expect(e.states.at(-1)?.inputDbfs).toBeCloseTo(-20, 2);
    e.probe.stop();
    expect(e.track.stop).toHaveBeenCalledOnce(); expect(e.ctx.close).toHaveBeenCalledOnce();
  });
  it("does not reacquire the microphone on a duplicate start", async () => {
    const e = environment();
    await e.probe.start(); await e.probe.start();
    expect(e.media.getUserMedia).toHaveBeenCalledOnce();
    e.probe.stop();
  });
  it("stops after twelve seconds, without restarting or reporting a live Agata sample", async () => {
    const e = environment(); await e.probe.start(); e.expire();
    expect(e.track.stop).toHaveBeenCalledOnce();
    expect(e.states.at(-1)?.stopReason).toBe("timeout_12s");
    expect(e.events.every(event => event.kind !== "output_start")).toBe(true);
  });
  it("stops after tab suspension and never auto-resumes", async () => {
    const e = environment(); await e.probe.start(); e.hide(); e.tick();
    expect(e.states.at(-1)?.stopReason).toBe("browser_suspended");
    expect(e.track.stop).toHaveBeenCalledOnce(); e.tick();
    expect(e.media.getUserMedia).toHaveBeenCalledOnce();
  });
  it("stops if the context is interrupted", async () => {
    const e = environment(); await e.probe.start(); e.ctx.state = "suspended"; e.tick();
    expect(e.states.at(-1)?.stopReason).toBe("browser_suspended");
    expect(e.track.stop).toHaveBeenCalledOnce();
  });
  it("cleans up permission denial with an understandable error", async () => {
    const e = environment(); e.media.getUserMedia.mockRejectedValueOnce({ name: "NotAllowedError" });
    await e.probe.start();
    expect(e.states.at(-1)?.state).toBe("error");
    expect(e.states.at(-1)?.error).toContain("Доступ к микрофону запрещён");
    expect(e.ctx.close).toHaveBeenCalledOnce();
  });
  it("drains a microphone grant that arrives after Stop", async () => {
    const e = environment();
    let grant!: (value: MediaStream) => void;
    e.media.getUserMedia.mockReturnValueOnce(new Promise(resolve => { grant = resolve; }));
    const pending = e.probe.start(); await Promise.resolve(); await Promise.resolve();
    e.probe.stop();
    grant({ getTracks: () => [e.track] } as unknown as MediaStream);
    await pending;
    expect(e.track.stop).toHaveBeenCalledOnce(); expect(e.ctx.close).toHaveBeenCalledOnce();
    expect(e.states.at(-1)?.state).toBe("stopped");
    expect(e.source.connect).not.toHaveBeenCalled();
  });
  it("explicit local tone is not emitted as T5 or an Agata response", async () => {
    const e = environment(); await e.probe.start();
    e.probe.playLocalTone(); e.tick(); e.tick(); e.tick();
    expect(e.oscillator.start).toHaveBeenCalledOnce();
    expect(e.oscillator.stop).toHaveBeenCalledWith(0.2);
    expect(e.gain.gain.value).toBe(0.02);
    expect(e.states.at(-1)?.localToneObserved).toBe(true);
    expect(e.events.some(event => event.kind === "output_start")).toBe(false);
    e.probe.stop();
  });
  it("a later SDK output node is measured without rewiring its playback", async () => {
    const e = environment(); await e.probe.start();
    const connect = vi.fn(), disconnect = vi.fn();
    const sdkOutput = { context: { state: "running" }, connect, disconnect,
      getFloatTimeDomainData: (values: Float32Array) => values.fill(0.03) };
    e.probe.attachSdkOutput(sdkOutput as unknown as AnalyserNode);
    e.tick(); e.tick(); e.tick();
    expect(e.states.at(-1)?.sdkOutputAttached).toBe(true);
    expect(e.events.some(event => event.kind === "output_start")).toBe(true);
    e.probe.stop();
    expect(connect).not.toHaveBeenCalled(); expect(disconnect).not.toHaveBeenCalled();
  });
});
