/** The owner's ONLY paid approval before choosing a voice: nine short Flash samples.
 * No server imports, STT, model, telephone, cloning, voice-library writes or retries.
 * Files live outside Git in generated-artifacts/. Run once with --approved-nine.
 */
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { createHash, randomUUID } from "node:crypto";
import { join } from "node:path";

const directory = "generated-artifacts/chat-voice-flash-samples";
const voices = [
  { kind: "warm-female", name: "Sarah", id: "EXAVITQu4vr4xnSDxMaL" },
  { kind: "business-female", name: "Matilda", id: "XrExE9yKIg1WjnnlVkGX" },
  { kind: "calm-male", name: "Brian", id: "nPczCjzI2devNBz1zQrb" },
];
const phrases = {
  ru: "Здравствуйте! Я помогу уточнить цену и подготовить поручение, но сначала дождусь вашего подтверждения.",
  es: "Hola, puedo consultar el precio y preparar el encargo, pero primero esperaré tu confirmación.",
  en: "Hi, I can check the price and prepare the task, but I will wait for your confirmation first.",
};
const plan = voices.flatMap(voice => Object.entries(phrases).map(([language, text]) =>
  ({ voice, language, text, file: `${voice.kind}-${language}.mp3`, requestId: randomUUID() })));
if (!process.argv.includes("--approved-nine")) {
  console.log(JSON.stringify({ paidRequests: 0, planned: plan.length,
    characters: plan.reduce((n, x) => n + Array.from(x.text).length, 0), model: "eleven_flash_v2_5" }));
  process.exit(0);
}
if (!process.env.ELEVENLABS_API_KEY) throw Error("ELEVENLABS_KEY_MISSING");
if (process.env.NODE_ENV === "production") throw Error("DEV_ONLY");
await mkdir(directory, { recursive: true });
const path = join(directory, "manifest.json");
try {
  await readFile(path);
  throw Error("MANIFEST_EXISTS_NO_BLIND_RETRY");
} catch (error: any) {
  if (error.code !== "ENOENT") throw error;
}
const manifest: any = {
  createdAt: new Date().toISOString(), model: "eleven_flash_v2_5",
  source: "existing Replit Secret ELEVENLABS_API_KEY, never copied into files",
  paidScope: "nine short samples only", invoiceCostUsd: null,
  note: "Provider credit headers are usage, not a USD invoice. TTFA here is HTTP first byte, NOT end-to-end conversational audio.",
  items: plan.map(x => ({ ...x, characters: Array.from(x.text).length,
    textHash: createHash("sha256").update(x.text).digest("hex"), status: "not_started" })),
};
const save = () => writeFile(path, JSON.stringify(manifest, null, 2));
await save();
for (const item of manifest.items) {
  item.status = "sending"; await save(); // Persist intent before the paid request.
  const start = performance.now();
  try {
    const response = await fetch(
      `https://api.elevenlabs.io/v1/text-to-speech/${item.voice.id}/stream?output_format=mp3_44100_128`,
      { method: "POST", headers: { "xi-api-key": process.env.ELEVENLABS_API_KEY!, "Content-Type": "application/json" },
        body: JSON.stringify({ text: item.text, model_id: "eleven_flash_v2_5", language_code: item.language,
          apply_text_normalization: "off",
          voice_settings: { stability: 0.5, similarity_boost: 0.75, use_speaker_boost: false } }),
        signal: AbortSignal.timeout(30_000) });
    item.httpStatus = response.status;
    item.providerRequestId = response.headers.get("request-id");
    item.providerCharacterCost = response.headers.get("character-cost");
    if (!response.ok || !response.body) throw Error(`ELEVENLABS_HTTP_${response.status}`);
    const chunks: Buffer[] = [];
    for await (const data of response.body as any) {
      if (item.firstByteMs === undefined) item.firstByteMs = Math.round(performance.now() - start);
      chunks.push(Buffer.from(data));
    }
    const bytes = Buffer.concat(chunks);
    if (bytes.length < 100) throw Error("EMPTY_AUDIO");
    await writeFile(join(directory, item.file), bytes);
    item.bytes = bytes.length; item.totalMs = Math.round(performance.now() - start);
    item.status = "complete"; await save();
    console.log(JSON.stringify({ voice: item.voice.name, language: item.language, status: item.status,
      firstByteMs: item.firstByteMs, characters: item.characters, providerCharacterCost: item.providerCharacterCost }));
  } catch (error: any) {
    item.status = "failed_or_unknown";
    item.error = /^ELEVENLABS_HTTP_\d+$|^EMPTY_AUDIO$/.test(error.message) ? error.message : "REQUEST_FAILED_OR_UNKNOWN";
    await save();
    throw Error("SAMPLE_STOPPED_NO_AUTOMATIC_RETRY");
  }
}
manifest.estimatedFlashUsdAtPublicRate = plan.reduce((n, x) => n + Array.from(x.text).length, 0) * 0.04 / 1000;
manifest.reservedUpperBoundUsd = plan.reduce((n, x) => n + Array.from(x.text).length, 0) * 0.08 / 1000;
await save();
console.log(JSON.stringify({ complete: true, requests: manifest.items.length,
  estimatedFlashUsdAtPublicRate: manifest.estimatedFlashUsdAtPublicRate,
  reservedUpperBoundUsd: manifest.reservedUpperBoundUsd }));
