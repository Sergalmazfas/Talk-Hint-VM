import type WebSocket from "ws";

/**
 * Standard North American (US) ringback tone generator:
 * 440 Hz + 480 Hz dual tone, 2.0 s ON + 4.0 s OFF (6.0 s cycle),
 * encoded as 8 kHz μ-law (G.711) 20 ms frames (160 bytes each)
 * for direct streaming into the Owner Twilio Media Stream while
 * the Guest leg is dialing or ringing.
 */

const SAMPLE_RATE = 8_000;
const FRAME_BYTES = 160; // 20 ms at 8 kHz μ-law
const ON_MS = 2_000;
const OFF_MS = 4_000;
const FADE_SAMPLES = 80; // 10 ms linear ramp to avoid clicks
const MULAW_SILENCE = 0xff;

function linearToMulaw(sample: number): number {
  const BIAS = 0x84;
  const CLIP = 32635;
  let sign = 0;
  let pcm = sample;
  if (pcm < 0) {
    sign = 0x80;
    pcm = -pcm;
  }
  if (pcm > CLIP) pcm = CLIP;
  pcm += BIAS;
  let exponent = 7;
  for (let mask = 0x4000; (pcm & mask) === 0 && exponent > 0; exponent--, mask >>= 1) {
    // find highest set bit
  }
  const mantissa = (pcm >> (exponent + 3)) & 0x0f;
  return (~(sign | (exponent << 4) | mantissa)) & 0xff;
}

let cachedCycleFrames: string[] | null = null;

/** Returns 300 base64-encoded 20 ms μ-law frames (2s 440+480Hz tone + 4s silence). */
export function getUsRingbackCycleFrames(): string[] {
  if (cachedCycleFrames) return cachedCycleFrames;
  const onSamples = (SAMPLE_RATE * ON_MS) / 1000; // 16,000
  const offSamples = (SAMPLE_RATE * OFF_MS) / 1000; // 32,000
  const buf = Buffer.alloc(onSamples + offSamples, MULAW_SILENCE);
  const amplitude = 3_600; // gentle comfort level (~ -16 dBm0 per tone)

  for (let i = 0; i < onSamples; i++) {
    let env = 1;
    if (i < FADE_SAMPLES) env = i / FADE_SAMPLES;
    else if (i >= onSamples - FADE_SAMPLES) env = (onSamples - 1 - i) / FADE_SAMPLES;
    const t = i / SAMPLE_RATE;
    const pcm = Math.round(
      env * amplitude * (Math.sin(2 * Math.PI * 440 * t) + Math.sin(2 * Math.PI * 480 * t)),
    );
    buf[i] = linearToMulaw(pcm);
  }

  const frames: string[] = [];
  for (let offset = 0; offset < buf.length; offset += FRAME_BYTES) {
    frames.push(buf.subarray(offset, offset + FRAME_BYTES).toString("base64"));
  }
  cachedCycleFrames = frames;
  return frames;
}

export interface RingbackTarget {
  ws: WebSocket;
  streamSid: string;
}

export interface RingbackPlayer {
  start(): void;
  stop(clearAudio?: boolean): void;
  isPlaying(): boolean;
}

/**
 * Streams US ringback frames into the Owner Twilio Media Stream at 20 ms cadence.
 * Calling `stop(true)` halts the timer and immediately sends Twilio `clear` so
 * any buffered ringback audio cuts off cleanly the instant Guest answers.
 */
export function createRingbackPlayer(
  getTarget: () => RingbackTarget | undefined,
  intervalMs = 20,
  initialDelayMs = 180,
): RingbackPlayer {
  const frames = getUsRingbackCycleFrames();
  let startTimer: ReturnType<typeof setTimeout> | null = null;
  let timer: ReturnType<typeof setInterval> | null = null;
  let playing = false;
  let sentAnyFrame = false;
  let frameIndex = 0;

  const sendNextFrame = () => {
    const target = getTarget();
    if (!target || target.ws.readyState !== target.ws.OPEN) return;
    target.ws.send(JSON.stringify({
      event: "media",
      streamSid: target.streamSid,
      media: { payload: frames[frameIndex] },
    }));
    sentAnyFrame = true;
    frameIndex = (frameIndex + 1) % frames.length;
  };

  return {
    start() {
      if (playing) return;
      playing = true;
      sentAnyFrame = false;
      frameIndex = 0;
      const beginInterval = () => {
        startTimer = null;
        if (!playing) return;
        sendNextFrame();
        timer = setInterval(sendNextFrame, intervalMs);
        (timer as any).unref?.();
      };
      if (initialDelayMs > 0) {
        startTimer = setTimeout(beginInterval, initialDelayMs);
        (startTimer as any).unref?.();
      } else {
        beginInterval();
      }
    },
    stop(clearAudio = true) {
      const hadAudio = sentAnyFrame;
      playing = false;
      sentAnyFrame = false;
      if (startTimer) {
        clearTimeout(startTimer);
        startTimer = null;
      }
      if (timer) {
        clearInterval(timer);
        timer = null;
      }
      if (hadAudio && clearAudio) {
        const target = getTarget();
        if (target && target.ws.readyState === target.ws.OPEN) {
          target.ws.send(JSON.stringify({ event: "clear", streamSid: target.streamSid }));
        }
      }
    },
    isPlaying() {
      return playing;
    },
  };
}
