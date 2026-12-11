/**
 * Pure ITU-T Q.23 DTMF tone generator producing 8 kHz μ-law (G.711) 20 ms frames
 * (160 bytes each) suitable for direct injection into an active Twilio Media Stream
 * without reconnecting or redirecting the PSTN call.
 */

const SAMPLE_RATE = 8_000;
const FRAME_BYTES = 160; // 20 ms at 8 kHz μ-law
const TONE_MS = 180; // 9 frames (ITU-T Q.24 minimum >= 40 ms; 180 ms is reliable across IVRs)
const PAUSE_MS = 80; // 4 frames inter-digit silence
const FADE_SAMPLES = 16; // 2 ms linear ramp to avoid clicks
const MULAW_SILENCE = 0xff;

const DTMF_FREQS: Record<string, readonly [number, number]> = {
  "1": [697, 1209],
  "2": [697, 1336],
  "3": [697, 1477],
  "4": [770, 1209],
  "5": [770, 1336],
  "6": [770, 1477],
  "7": [852, 1209],
  "8": [852, 1336],
  "9": [852, 1477],
  "*": [941, 1209],
  "0": [941, 1336],
  "#": [941, 1477],
};

export const MAX_DTMF_DIGITS = 16;

export function isValidDtmfDigits(raw: unknown): raw is string {
  return typeof raw === "string" && /^[0-9*#]{1,16}$/.test(raw);
}

/** Standard ITU-T G.711 μ-law encoder for signed 16-bit linear PCM. */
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

/**
 * Generates base64-encoded 20 ms (160-byte) μ-law frames for the given DTMF digits.
 * Throws if `digits` contains invalid characters or exceeds MAX_DTMF_DIGITS.
 */
export function generateDtmfMulawFrames(digits: string): string[] {
  if (!isValidDtmfDigits(digits)) {
    throw new Error("Invalid DTMF digits");
  }
  const toneSamples = (SAMPLE_RATE * TONE_MS) / 1000; // 1440
  const pauseSamples = (SAMPLE_RATE * PAUSE_MS) / 1000; // 640
  const totalSamples = digits.length * (toneSamples + pauseSamples);
  const buf = Buffer.alloc(totalSamples, MULAW_SILENCE);
  const amplitude = 8_000; // ~ -9 dBm0 per tone; sum stays well under clip

  let writeIdx = 0;
  for (const ch of digits) {
    const [lowHz, highHz] = DTMF_FREQS[ch];
    for (let i = 0; i < toneSamples; i++) {
      let env = 1;
      if (i < FADE_SAMPLES) env = i / FADE_SAMPLES;
      else if (i >= toneSamples - FADE_SAMPLES) env = (toneSamples - 1 - i) / FADE_SAMPLES;
      const t = i / SAMPLE_RATE;
      const pcm = Math.round(
        env * amplitude * (Math.sin(2 * Math.PI * lowHz * t) + Math.sin(2 * Math.PI * highHz * t)),
      );
      buf[writeIdx++] = linearToMulaw(pcm);
    }
    writeIdx += pauseSamples; // already filled with MULAW_SILENCE
  }

  const frames: string[] = [];
  for (let offset = 0; offset < buf.length; offset += FRAME_BYTES) {
    frames.push(buf.subarray(offset, offset + FRAME_BYTES).toString("base64"));
  }
  return frames;
}
