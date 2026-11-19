/**
 * Local signal estimates only. No MediaRecorder, encoded audio, upload, Retell
 * or model calls. Physical loudspeaker latency and intelligibility are unknown.
 * A local test tone is NEVER reported as an Agata answer.
 */
export const MEASUREMENT_METHOD = {
  id: "signal_estimate_without_recording",
  approved: true,
  frameMs: 32,
  speechThresholdDbfs: -40,
  speechHoldMs: 120,
  silenceMs: 600,
  outputThresholdDbfs: -55,
  outputHoldMs: 40,
  outputReleaseMs: 200,
  maxFrameGapMs: 160,
  physicalUncertaintyMs: null,
  uncertaintyScope: "Sampling/threshold estimate only; NOT a bound on physical first audible word.",
} as const;

export type SignalEvent = {
  kind: "speech_end" | "output_start" | "invalidated";
  atMs: number; epoch: number; samplingUncertaintyMs: number;
  inputDuringOutput?: boolean;
};
export function rmsDbfs(samples: Float32Array) {
  if (!samples.length) return -120;
  let sum = 0;
  for (let i = 0; i < samples.length; i++) {
    if (!Number.isFinite(samples[i])) throw Error("AUDIO_FRAME_INVALID");
    sum += samples[i] * samples[i];
  }
  return Math.max(-120, Math.min(0, 20 * Math.log10(Math.max(1e-6, Math.sqrt(sum / samples.length)))));
}

/** Bounded scalar state only; does not retain waveforms or conversation text. */
export class SignalClock {
  private previous: number | undefined;
  private speechStart: number | undefined;
  private lastSpeech: number | undefined;
  private stableSpeech = false;
  private duringOutput = false;
  private outputStart: number | undefined;
  private outputEmitted = false;
  private lastOutput: number | undefined;
  private frameError = 0;
  epoch = 0;
  constructor(private emit: (event: SignalEvent) => void) {}
  invalidate(now: number) {
    this.previous = this.speechStart = this.lastSpeech = this.outputStart = undefined;
    this.stableSpeech = this.duringOutput = this.outputEmitted = false;
    this.lastOutput = undefined;
    this.frameError = 0;
    this.epoch++;
    this.emit({ kind: "invalidated", atMs: now, epoch: this.epoch, samplingUncertaintyMs: 0 });
  }
  frame(now: number, inputDb: number, outputDb: number | undefined) {
    if (![now, inputDb, ...(outputDb === undefined ? [] : [outputDb])].every(Number.isFinite) || now < 0)
      throw Error("AUDIO_CLOCK_INVALID");
    if (this.previous !== undefined) {
      const gap = now - this.previous;
      if (gap < 0 || gap > MEASUREMENT_METHOD.maxFrameGapMs) this.invalidate(now);
      else this.frameError = Math.max(this.frameError, gap);
    }
    this.previous = now;
    const outputActive = outputDb !== undefined && outputDb > MEASUREMENT_METHOD.outputThresholdDbfs;
    if (outputActive) {
      this.outputStart ??= now;
      this.lastOutput = now;
      if (!this.outputEmitted && now - this.outputStart >= MEASUREMENT_METHOD.outputHoldMs) {
        this.outputEmitted = true;
        this.emit({ kind: "output_start", atMs: this.outputStart, epoch: this.epoch,
          samplingUncertaintyMs: this.frameError });
      }
    } else {
      if (this.lastOutput === undefined || now - this.lastOutput >= MEASUREMENT_METHOD.outputReleaseMs) {
        this.outputStart = this.lastOutput = undefined; this.outputEmitted = false;
      } else if (!this.outputEmitted) {
        this.outputStart = undefined; // separated clicks cannot pass hold
      }
    }
    if (inputDb > MEASUREMENT_METHOD.speechThresholdDbfs) {
      this.speechStart ??= now; this.lastSpeech = now;
      this.stableSpeech ||= now - this.speechStart >= MEASUREMENT_METHOD.speechHoldMs;
      this.duringOutput ||= outputActive;
    } else if (this.lastSpeech !== undefined) {
      if (now - this.lastSpeech >= MEASUREMENT_METHOD.silenceMs) {
        if (this.stableSpeech) this.emit({ kind: "speech_end", atMs: this.lastSpeech, epoch: this.epoch,
          samplingUncertaintyMs: this.frameError, inputDuringOutput: this.duringOutput });
        this.speechStart = this.lastSpeech = undefined;
        this.stableSpeech = this.duringOutput = false;
      } else if (!this.stableSpeech) {
        // Disjoint clicks/noise must not accumulate into sustained speech.
        this.speechStart = undefined;
      }
    }
  }
}

export type ProbeState = {
  state: "idle" | "requesting" | "running" | "stopped" | "error";
  inputDbfs: number | null;
  estimatedSpeechEnds: number;
  sdkOutputAttached: boolean;
  localToneObserved: boolean;
  error?: string;
  stopReason?: string;
};
type ProbeEnvironment = {
  media: Pick<MediaDevices, "getUserMedia">;
  context: () => AudioContext;
  now: () => number;
  raf: typeof requestAnimationFrame;
  cancel: typeof cancelAnimationFrame;
  timer: (fn: () => void, ms: number) => ReturnType<typeof setTimeout>;
  clearTimer: (id: ReturnType<typeof setTimeout>) => void;
  visible: () => boolean;
};
const browserEnvironment = (): ProbeEnvironment => ({
  media: navigator.mediaDevices,
  context: () => new AudioContext(),
  now: () => performance.now(),
  raf: fn => requestAnimationFrame(fn), cancel: id => cancelAnimationFrame(id),
  timer: (fn, ms) => setTimeout(fn, ms), clearTimer: id => clearTimeout(id),
  visible: () => document.visibilityState === "visible",
});
const errorLabel = (cause: unknown) => {
  const name = (cause as { name?: string })?.name;
  if (name === "NotAllowedError") return "Доступ к микрофону запрещён. Разрешите его в настройках браузера.";
  if (name === "NotFoundError") return "Микрофон не найден.";
  return "Не удалось запустить локальную проверку звука. Микрофон остановлен.";
};

export class BrowserSignalProbe {
  private env: ProbeEnvironment;
  private context?: AudioContext;
  private stream?: MediaStream;
  private input?: AnalyserNode;
  private source?: MediaStreamAudioSourceNode;
  private output?: AnalyserNode;
  private toneAnalyser?: AnalyserNode;
  private tone?: OscillatorNode;
  private timer?: ReturnType<typeof setTimeout>;
  private frame?: number;
  private generation = 0;
  private clock: SignalClock;
  private sample: ProbeState = {
    state: "idle", inputDbfs: null, estimatedSpeechEnds: 0, sdkOutputAttached: false, localToneObserved: false,
  };
  constructor(private notify: (state: ProbeState) => void,
    private event: (event: SignalEvent) => void = () => {},
    env?: ProbeEnvironment) {
    this.env = env ?? browserEnvironment();
    this.clock = new SignalClock(e => {
      if (e.kind === "speech_end") this.sample.estimatedSpeechEnds++;
      this.event(e);
    });
  }
  private publish() { this.notify({ ...this.sample }); }
  /** Must be called from an explicit owner gesture. Auto-stops after 12 s. */
  async start(maxMilliseconds = 12_000) {
    if (!Number.isSafeInteger(maxMilliseconds) || maxMilliseconds < 12_000 || maxMilliseconds > 3_600_000)
      throw Error("AUDIO_PROBE_DURATION_INVALID");
    if (["running", "requesting"].includes(this.sample.state)) return;
    const gen = ++this.generation;
    this.sample = { state: "requesting", inputDbfs: null, estimatedSpeechEnds: 0,
      sdkOutputAttached: false, localToneObserved: false };
    this.clock.invalidate(this.env.now()); this.publish();
    try {
      if (!this.env.media?.getUserMedia || !this.env.visible()) throw Error("AUDIO_PREFLIGHT_UNAVAILABLE");
      const ctx = this.context = this.env.context();
      await ctx.resume();
      if (gen !== this.generation) return;
      const stream = await this.env.media.getUserMedia({ audio: {
        echoCancellation: true, noiseSuppression: true, autoGainControl: true,
      }, video: false });
      if (gen !== this.generation) { stream.getTracks().forEach(t => t.stop()); return; }
      this.stream = stream;
      const input = this.input = ctx.createAnalyser();
      input.fftSize = 1024;
      this.source = ctx.createMediaStreamSource(stream);
      this.source.connect(input); // NO connection from mic to speakers.
      stream.getTracks().forEach(track => track.addEventListener("ended", () => this.stop("microphone_ended"), { once: true }));
      this.sample.state = "running"; this.publish();
      const micSamples = new Float32Array(input.fftSize);
      const outSamples = new Float32Array(1024);
      const tick = () => {
        if (gen !== this.generation) return;
        if (!this.env.visible() || ctx.state !== "running") return this.stop("browser_suspended");
        try {
          input.getFloatTimeDomainData(micSamples);
          this.sample.inputDbfs = rmsDbfs(micSamples);
          let outputDb: number | undefined;
          if (this.output) {
            // The SDK owns this node/context; never reconnect it to our destination.
            if (this.output.context.state !== "running") return this.stop("output_suspended");
            this.output.getFloatTimeDomainData(outSamples); outputDb = rmsDbfs(outSamples);
          }
          if (this.toneAnalyser) {
            this.toneAnalyser.getFloatTimeDomainData(outSamples);
            this.sample.localToneObserved ||= rmsDbfs(outSamples) > MEASUREMENT_METHOD.outputThresholdDbfs;
          }
          this.clock.frame(this.env.now(), this.sample.inputDbfs, outputDb);
          this.publish();
          this.frame = this.env.raf(tick);
        } catch { this.fail(); }
      };
      this.timer = this.env.timer(() => this.stop(maxMilliseconds === 12_000 ? "timeout_12s" : "session_limit"), maxMilliseconds);
      this.frame = this.env.raf(tick);
    } catch (cause) {
      if (gen !== this.generation) return;
      this.fail(cause);
    }
  }
  /** For a future authenticated live SDK session. No SDK or call is started here. */
  attachSdkOutput(node: AnalyserNode | undefined) {
    if (this.sample.state !== "running") throw Error("AUDIO_PROBE_NOT_RUNNING");
    // First remote analyser attachment does not change the microphone clock.
    // Dropping that epoch discarded T0 of the first real user utterance.
    if (this.output && this.output !== node) this.clock.invalidate(this.env.now());
    this.output = node; this.sample.sdkOutputAttached = Boolean(node); this.publish();
  }
  /** Quiet local test tone, explicit separate gesture; not speech or a T5 sample. */
  playLocalTone() {
    const ctx = this.context;
    if (!ctx || ctx.state !== "running" || this.sample.state !== "running" || this.tone) return;
    const oscillator = this.tone = ctx.createOscillator(), gain = ctx.createGain();
    const analyser = this.toneAnalyser = ctx.createAnalyser(); analyser.fftSize = 1024;
    oscillator.frequency.value = 440; gain.gain.value = 0.02;
    oscillator.connect(gain); gain.connect(analyser); analyser.connect(ctx.destination);
    oscillator.onended = () => {
      oscillator.disconnect(); gain.disconnect(); analyser.disconnect();
      if (this.tone === oscillator) { this.tone = undefined; this.toneAnalyser = undefined; }
    };
    oscillator.start(); oscillator.stop(ctx.currentTime + 0.2);
  }
  private fail(cause?: unknown) {
    this.stop("error");
    this.sample = { ...this.sample, state: "error", error: errorLabel(cause) }; this.publish();
  }
  stop(reason = "owner_stop") {
    ++this.generation;
    if (this.frame !== undefined) this.env.cancel(this.frame);
    if (this.timer !== undefined) this.env.clearTimer(this.timer);
    this.frame = this.timer = undefined;
    this.stream?.getTracks().forEach(t => t.stop()); this.stream = undefined;
    this.source?.disconnect(); this.source = undefined; this.input?.disconnect(); this.input = undefined;
    try { this.tone?.stop(); } catch { /* already ended */ }
    this.tone = undefined; this.toneAnalyser = undefined; this.output = undefined;
    const ctx = this.context; this.context = undefined;
    if (ctx && ctx.state !== "closed") void ctx.close().catch(() => {});
    this.clock.invalidate(this.env.now());
    this.sample = { ...this.sample, state: "stopped", inputDbfs: null, sdkOutputAttached: false, stopReason: reason };
    this.publish();
  }
}
