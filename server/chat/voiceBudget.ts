import type { Pool } from "pg";
import { createHash } from "node:crypto";
import { ChatError } from "./contracts";
import { GmailLabMail } from "../callLab/mail";

export const VOICE_DAILY_MICRO_USD = 5_000_000;
// Conservative ceiling: $0.08/1k input characters, twice the public Flash rate.
// Includes requests whose delivery/billing is unknown. This is NOT an invoice.
export const VOICE_MICRO_USD_PER_CHAR = 80;
async function mailDeadline<T>(work: Promise<T>): Promise<T> {
  let timer: ReturnType<typeof setTimeout>;
  try {
    return await Promise.race([work, new Promise<never>((_, reject) => {
      timer = setTimeout(() => reject(Error("VOICE_BUDGET_MAIL_TIMEOUT")), 10000);
    })]);
  } finally { clearTimeout(timer!); }
}
export function voiceDay(now = new Date()) {
  const parts = new Intl.DateTimeFormat("en-US", { timeZone: "America/Chicago",
    year: "numeric", month: "2-digit", day: "2-digit" }).formatToParts(now);
  const get = (type: string) => parts.find(p => p.type === type)!.value;
  return `${get("year")}-${get("month")}-${get("day")}`;
}
export class ChatVoiceBudget {
  constructor(private db: Pool, private mail = new GmailLabMail()) {}
  async status(user: string) {
    const row = (await this.db.query(`SELECT reserved_micro_usd,blocked,alert_state
      FROM chat_voice_days WHERE user_id=$1 AND day=$2`, [user, voiceDay()])).rows[0];
    return { limitUsd: 5, timezone: "America/Chicago", conservativeReservedUsd: (row?.reserved_micro_usd ?? 0) / 1e6,
      blocked: row?.blocked === 1, mailStatus: row?.alert_state ?? "not_needed",
      note: "conservative reservation at $0.08/1000 characters; not provider invoice" };
  }
  async reserve(user: string, id: string, resource: string, offset: number, text: string, voice: string, exclusive = false) {
    const day = voiceDay(), key = `${user}:${day}`;
    const fingerprint = createHash("sha256").update(JSON.stringify([resource, offset, text, voice, "eleven_flash_v2_5"])).digest("hex");
    const characters = Array.from(text).length, cost = characters * VOICE_MICRO_USD_PER_CHAR;
    const client = await this.db.connect();
    try {
      await client.query("BEGIN");
      await client.query("SELECT pg_advisory_xact_lock(hashtextextended($1,0))", [`chat-voice:${user}`]);
      if ((await client.query(`SELECT 1 FROM chat_voice_requests WHERE user_id=$1
        AND ($2::boolean OR resource_key LIKE 'read-aloud:%') AND state IN ('reserved','sending')
        AND created_at>now()-interval '35 seconds' LIMIT 1`, [user,exclusive])).rowCount)
        throw new ChatError("READ_ALOUD_BUSY", 409);
      const prior = (await client.query(`SELECT id,input_hash FROM chat_voice_requests
        WHERE id=$1 OR (user_id=$2 AND resource_key=$3 AND text_offset=$4)`, [id, user, resource, offset])).rows[0];
      if (prior) throw new ChatError(prior.input_hash === fingerprint
        ? "VOICE_AUDIO_ALREADY_REQUESTED" : "IDEMPOTENCY_CONFLICT", 409);
      await client.query(`INSERT INTO chat_voice_days(key,user_id,day) VALUES($1,$2,$3)
        ON CONFLICT(key) DO NOTHING`, [key, user, day]);
      const current = (await client.query("SELECT * FROM chat_voice_days WHERE key=$1 FOR UPDATE", [key])).rows[0];
      if (current.blocked || current.reserved_micro_usd + cost > VOICE_DAILY_MICRO_USD) {
        await client.query(`UPDATE chat_voice_days SET blocked=1,
          alert_state=CASE WHEN alert_state='not_needed' THEN 'pending' ELSE alert_state END,
          updated_at=now() WHERE key=$1`, [key]);
        await client.query("COMMIT");
        throw new ChatError("VOICE_DAILY_BUDGET_REACHED", 429);
      }
      await client.query(`INSERT INTO chat_voice_requests
        (id,user_id,day,resource_key,text_offset,input_hash,characters,reserved_micro_usd,state)
        VALUES($1,$2,$3,$4,$5,$6,$7,$8,'reserved')`, [id, user, day, resource, offset, fingerprint, characters, cost]);
      await client.query(`UPDATE chat_voice_days SET reserved_micro_usd=reserved_micro_usd+$2,
        blocked=CASE WHEN reserved_micro_usd+$2 >= $3 THEN 1 ELSE 0 END,
        alert_state=CASE WHEN reserved_micro_usd+$2 >= $3 AND alert_state='not_needed'
          THEN 'pending' ELSE alert_state END,updated_at=now() WHERE key=$1`,
      [key, cost, VOICE_DAILY_MICRO_USD]);
      await client.query("COMMIT");
    } catch (e) {
      await client.query("ROLLBACK").catch(() => {});
      throw e;
    } finally { client.release(); }
  }
  async record(id: string, state: string, providerId?: string | null, credits?: string | null, firstByteMs?: number) {
    await this.db.query(`UPDATE chat_voice_requests SET state=$2,provider_id=COALESCE($3,provider_id),
      provider_character_cost=COALESCE($4,provider_character_cost),first_byte_ms=COALESCE($5,first_byte_ms)
      WHERE id=$1`, [id, state, providerId ?? null, credits ?? null, firstByteMs ?? null]);
  }
  /** One email per owner/day. A send of unknown outcome is never blindly repeated. */
  async notifyIfNeeded(user: string, email: string) {
    const key = `${user}:${voiceDay()}`;
    const row = (await this.db.query(`UPDATE chat_voice_days SET alert_state='preparing',updated_at=now()
      WHERE key=$1 AND (alert_state IN ('pending','preflight_failed')
        OR (alert_state='preparing' AND updated_at<now()-interval '5 minutes'))
      RETURNING reserved_micro_usd`, [key])).rows[0];
    if (!row) return;
    const messageId = createHash("sha256").update(`chat-voice-budget:${key}`).digest("hex") + "@talkhint-lab.invalid";
    let sending = false;
    try {
      const binding = await mailDeadline(this.mail.bindingFor(email));
      await this.db.query("UPDATE chat_voice_days SET alert_state='sending' WHERE key=$1", [key]);
      sending = true;
      const deadline = Date.now() + 10000;
      const id = await mailDeadline(this.mail.sendNotice(binding, messageId, "TalkHint: дневная озвучка остановлена",
        `Дневной потолок озвучки — $5 (America/Chicago).\n`
        + `Консервативно зарезервировано $${(row.reserved_micro_usd / 1e6).toFixed(4)}; `
        + `остатка недостаточно для следующего фрагмента либо потолок достигнут.\n`
        + `Новая озвучка остановлена до следующего дня. Текстовый чат продолжает работать.\n`
        + `Это защитный учёт, не счёт ElevenLabs; неопределённые запросы учтены полностью.`,
        async () => Date.now() < deadline && (await this.db.query(
          "SELECT 1 FROM chat_voice_days WHERE key=$1 AND alert_state='sending' AND blocked=1", [key])).rowCount === 1));
      await this.db.query(`UPDATE chat_voice_days SET alert_state='delivered',alert_provider_id=$2,updated_at=now()
        WHERE key=$1`, [key, id]);
    } catch {
      await this.db.query("UPDATE chat_voice_days SET alert_state=$2,updated_at=now() WHERE key=$1",
        [key, sending ? "unknown_no_retry" : "preflight_failed"]);
      console.error("[ChatVoice] budget email not confirmed", { state: sending ? "unknown_no_retry" : "preflight_failed" });
    }
  }
}
