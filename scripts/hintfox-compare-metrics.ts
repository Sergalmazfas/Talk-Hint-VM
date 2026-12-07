/** Synthetic bench metrics, not iPhone playback or native Live turn boundaries. */
export function words(text: string) {
  return text.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, " ").trim().split(/\s+/).filter(Boolean);
}
export function completedAfterInput(status: unknown, doneAt: number, inputEnd: number | undefined) {
  return status === "completed" && inputEnd !== undefined && doneAt >= inputEnd;
}
export function wordErrors(reference: string, actual: string) {
  const a = words(reference), b = words(actual);
  let prev = Array.from({ length: b.length + 1 }, (_, j) => j);
  for (let i = 1; i <= a.length; i++) {
    const next = [i];
    for (let j = 1; j <= b.length; j++)
      next[j] = Math.min(prev[j] + 1, next[j - 1] + 1, prev[j - 1] + Number(a[i - 1] !== b[j - 1]));
    prev = next;
  }
  return { errors: prev[b.length], referenceWords: a.length };
}
export function firstVoicedSample(pcm: Buffer, threshold = .012) {
  for (let i = 0; i < pcm.length; i += 960) {
    const end = Math.min(i + 960, pcm.length);
    let energy = 0;
    for (let j = i; j + 1 < end; j += 2) energy += (pcm.readInt16LE(j) / 32768) ** 2;
    if (Math.sqrt(energy / ((end - i) / 2)) > threshold) return i / 2;
  }
  return null;
}
export function speechEndEstimate(pcm: Buffer) {
  const energies: number[] = [];
  for (let i = 0; i < pcm.length; i += 960) {
    const b = pcm.subarray(i, i + 960); let n = 0;
    for (let j = 0; j + 1 < b.length; j += 2) n += b.readInt16LE(j) ** 2;
    energies.push(Math.sqrt(n / (b.length / 2)));
  }
  const sorted = [...energies].sort((a, b) => a - b);
  const threshold = Math.max(300, (sorted[Math.floor(sorted.length * .2)] ?? 0) * 2);
  const endFrame = energies.findLastIndex(n => n > threshold);
  return Math.min(pcm.length / 2, (endFrame + 1) * 480);
}
export function addCabinNoise(pcm: Buffer) {
  let energy = 0, seed = 1234567, low = 0;
  for (let j = 0; j < pcm.length; j += 2) energy += pcm.readInt16LE(j) ** 2;
  const gain = Math.sqrt(energy / (pcm.length / 2)) / 10 ** (8 / 20);
  const n: number[] = [];
  for (let j = 0; j < pcm.length / 2; j++) {
    seed = (1664525 * seed + 1013904223) >>> 0;
    low = .96 * low + .04 * (seed / 0xffffffff * 2 - 1);
    n.push(low + .15 * Math.sin(j * 2 * Math.PI * 70 / 24000));
  }
  const rms = Math.sqrt(n.reduce((s, v) => s + v * v, 0) / n.length), out = Buffer.alloc(pcm.length);
  n.forEach((v, i) => out.writeInt16LE(Math.round(Math.max(-32768, Math.min(32767,
    pcm.readInt16LE(i * 2) + gain * v / rms))), i * 2));
  return out;
}
export function realtimeCost(usage: any): number | null {
  const i = usage?.input_token_details, o = usage?.output_token_details;
  if (![i?.text_tokens, i?.audio_tokens, o?.text_tokens, o?.audio_tokens]
    .every(n => Number.isSafeInteger(n) && n >= 0)) return null;
  if (i.text_tokens + i.audio_tokens !== usage.input_tokens ||
      o.text_tokens + o.audio_tokens !== usage.output_tokens) return null;
  const ct = i.cached_tokens_details?.text_tokens ?? 0, ca = i.cached_tokens_details?.audio_tokens ?? 0;
  if (![ct, ca].every(n => Number.isSafeInteger(n) && n >= 0) || ct > i.text_tokens || ca > i.audio_tokens) return null;
  return ((i.text_tokens - ct) * 4 + (i.audio_tokens - ca) * 32 + (ct + ca) * .4 +
    o.text_tokens * 24 + o.audio_tokens * 64) / 1e6;
}
