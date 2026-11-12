/** Import only already completed, owner-authorized sample usage. NO provider calls. */
import { readFile } from "node:fs/promises";
import { Pool } from "pg";
import { ChatVoiceBudget, voiceDay } from "../server/chat/voiceBudget";

if (process.env.NODE_ENV === "production") throw Error("DEV_ONLY");
const owners = (process.env.BENCHMARK_ADMIN_EMAILS ?? "").split(",").map(x => x.trim().toLowerCase()).filter(Boolean);
if (owners.length !== 1) throw Error("VOICE_OWNER_AMBIGUOUS");
const numbers = process.argv.includes("--numbers");
const folder = numbers ? "chat-voice-flash-number-samples" : "chat-voice-flash-samples";
const manifest = JSON.parse(await readFile(`generated-artifacts/${folder}/manifest.json`, "utf8"));
if (manifest.model !== "eleven_flash_v2_5" || manifest.items.length !== (numbers ? 3 : 9)
    || manifest.items.some((x: any) => x.status !== "complete") || voiceDay(new Date(manifest.createdAt)) !== voiceDay())
  throw Error("SAMPLE_MANIFEST_INVALID_OR_PREVIOUS_DAY");
const pool = new Pool({ connectionString: process.env.DATABASE_URL, connectionTimeoutMillis: 5000 });
try {
  const users = (await pool.query("SELECT id FROM users WHERE lower(email)=$1", [owners[0]])).rows;
  if (users.length !== 1) throw Error("VOICE_OWNER_NOT_UNIQUE");
  const user = users[0].id, budget = new ChatVoiceBudget(pool);
  for (const x of manifest.items) {
    try {
      await budget.reserve(user, x.requestId, `sample${numbers ? "-numbers" : ""}:${x.voice.id}:${x.language}`, 0, x.text, x.voice.id);
      await budget.record(x.requestId, "complete", x.providerRequestId, x.providerCharacterCost, x.firstByteMs);
    } catch (e: any) { if (e.code !== "VOICE_AUDIO_ALREADY_REQUESTED") throw e; }
  }
  console.log(JSON.stringify({ importedSamples: manifest.items.length, budget: await budget.status(user), providerCalls: 0 }));
} finally { await pool.end(); }
