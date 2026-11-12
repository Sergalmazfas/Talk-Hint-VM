/** Owner's separate approval: Sarah, exactly 3 normalized RU/ES/EN samples, <=$0.10. */
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { randomUUID } from "node:crypto";
import { normalizeChatSpeech, type SpeechLanguage } from "../server/chat/speechText";

const voice = { id: "EXAVITQu4vr4xnSDxMaL", name: "Sarah", kind: "warm-female" };
const phrases: Record<SpeechLanguage, string> = {
  ru: "Цена $189, объём 3.1 кубического фута, телефон +1 (202) 555-0147, адрес 350 Park Ridge Rd.",
  es: "Precio $189, capacidad 3.1 pies cúbicos, teléfono +1 (202) 555-0147, dirección 350 Park Ridge Rd.",
  en: "The price is $189, capacity 3.1 cubic feet, phone +1 (202) 555-0147, address 350 Park Ridge Rd.",
};
const items = Object.entries(phrases).map(([language, raw]) => {
  const text = normalizeChatSpeech(raw, language as SpeechLanguage);
  if (/\d/.test(text)) throw Error("UNNORMALIZED_NUMBER");
  return { voice, language, raw, text, characters: Array.from(text).length,
    requestId: randomUUID(), file: `Sarah-numbers-${language}.mp3`, status: "not_started" };
});
const upperBound = items.reduce((n, x) => n + x.characters * 0.08 / 1000, 0);
if (upperBound > 0.10) throw Error("SAMPLE_BUDGET_EXCEEDS_APPROVAL");
if (!process.argv.includes("--approved-three")) {
  console.log(JSON.stringify({ paidRequests: 0, upperBoundUsd: upperBound, items }, null, 2));
  process.exit(0);
}
if (process.env.NODE_ENV === "production") throw Error("DEV_ONLY");
if (!process.env.ELEVENLABS_API_KEY) throw Error("ELEVENLABS_KEY_MISSING");
const directory = "generated-artifacts/chat-voice-flash-number-samples";
await mkdir(directory, { recursive: true });
const path = join(directory, "manifest.json");
try { await readFile(path); throw Error("MANIFEST_EXISTS_NO_BLIND_RETRY"); }
catch (e: any) { if (e.code !== "ENOENT") throw e; }
const manifest: any = { model: "eleven_flash_v2_5", createdAt: new Date().toISOString(),
  paidScope: "owner approved exactly three number samples <= $0.10", paidBudgetUsd: 0.10,
  normalization: "local-ru-es-en; provider native on requires Enterprise; account is Creator",
  reservedUpperBoundUsd: upperBound, invoiceCostUsd: null, items };
const save = () => writeFile(path, JSON.stringify(manifest, null, 2));
await save();
for (const item of manifest.items) {
  item.status = "sending"; await save();
  const start = performance.now();
  try {
    const response = await fetch(`https://api.elevenlabs.io/v1/text-to-speech/${voice.id}/stream?output_format=mp3_44100_128`, {
      method: "POST", headers: { "Content-Type": "application/json", "xi-api-key": process.env.ELEVENLABS_API_KEY },
      body: JSON.stringify({ text: item.text, model_id: "eleven_flash_v2_5", language_code: item.language,
        apply_text_normalization: "off", voice_settings: { stability: 0.5, similarity_boost: 0.75, use_speaker_boost: false } }),
      signal: AbortSignal.timeout(30000),
    });
    item.httpStatus = response.status; item.providerRequestId = response.headers.get("request-id");
    item.providerCharacterCost = response.headers.get("character-cost");
    if (!response.ok || !response.body) throw Error(`ELEVENLABS_HTTP_${response.status}`);
    const chunks: Buffer[] = [];
    for await (const value of response.body as any) {
      item.firstByteMs ??= Math.round(performance.now() - start);
      chunks.push(Buffer.from(value));
    }
    const bytes = Buffer.concat(chunks);
    if (bytes.length < 100) throw Error("EMPTY_AUDIO");
    await writeFile(join(directory, item.file), bytes);
    item.bytes = bytes.length; item.status = "complete"; await save();
    console.log(JSON.stringify({ language: item.language, status: item.status, firstByteMs: item.firstByteMs, characters: item.characters }));
  } catch (e: any) {
    item.status = "failed_or_unknown"; item.error = /^ELEVENLABS_HTTP_\d+$|^EMPTY_AUDIO$/.test(e.message)
      ? e.message : "REQUEST_FAILED_OR_UNKNOWN";
    await save(); throw Error("STOPPED_NO_AUTOMATIC_RETRY");
  }
}
manifest.estimatedFlashUsdAtPublicRate = items.reduce((n, x) => n + x.characters * 0.04 / 1000, 0);
await save();
console.log(JSON.stringify({ paidRequests: 3, estimatedFlashUsdAtPublicRate: manifest.estimatedFlashUsdAtPublicRate,
  upperBoundUsd: upperBound, invoiceCostUsd: null }));
