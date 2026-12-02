import { createHash } from "node:crypto";
import type { Pool, PoolClient } from "pg";
import { ChatError } from "./contracts";
import { GmailLabMail } from "../callLab/mail";
import { isChatVoiceOwner } from "./voiceAccess";

export const VOICE_MONTHLY_LIMIT = 60_000_000;
export const VOICE_MONTHLY_WARNING = 48_000_000;
export const VOICE_MONTHLY_POLICY = "monthly-postpaid-v1";
export const voiceBudgetRevision = createHash("sha256").update(VOICE_MONTHLY_POLICY).digest("hex");
export function voiceDay(now = new Date()) {
  return new Intl.DateTimeFormat("en-CA", { timeZone: "America/Chicago",
    year: "numeric", month: "2-digit", day: "2-digit" }).format(now);
}
export function modelEstimate(quote: any) {
  // Explicit estimate, never an invoice or a pre-start reservation.
  const input = Number(quote.inputTokenBound) || 0;
  return Math.ceil(input / 4 * 2.5 + Math.min(Number(quote.outputTokenBound) || 512, 512) * 10);
}
const finite = (n: unknown): n is number => typeof n === "number" && Number.isFinite(n) && n >= 0;
export function voiceCost(row: any, now = Date.now()) {
  let actual = 0, estimated = 0;
  if (row.state !== "ended" && row.state !== "unknown") return { actual, estimated, inProgress: true };
  const evidence = row.evidence ?? {};
  const bound = (Number.isFinite(Number(row.max_seconds)) ? Number(row.max_seconds) : 300) + 60;
  const age = ((row.ended_at ? new Date(row.ended_at).getTime() : now) - new Date(row.created_at).getTime()) / 1000;
  const elapsed = Math.min(bound, Number.isFinite(age) ? Math.max(0, age) : bound);
  if (row.agent_id === "hintfox-live-v1") {
    const rate = evidence.tariff?.rateMicroPerMinute ?? 50_000;
    if (evidence.providerAttempted !== true) return { actual, estimated, inProgress: false };
    if (finite(evidence.providerSeconds)) actual = Math.ceil(evidence.providerSeconds * rate / 60);
    else estimated = Math.ceil(elapsed * rate / 60);
  } else {
    const cents = row.provider_cost?.combined_cost;
    if (finite(cents)) actual = Math.ceil(cents * 10_000);
    else if (row.end_reason !== "provider_rejected" &&
      (row.call_id || evidence.providerAttempted === true || evidence.joined === true)) {
      const seconds = finite(row.billed_milliseconds) ? row.billed_milliseconds / 1000 : elapsed;
      const rate = evidence.tariff?.rateMicroPerMinute ?? evidence.tariff?.reserveMicroPerMinute ?? 100_000;
      estimated = Math.ceil(seconds * rate / 60);
    }
    for (const round of Object.values(evidence.modelRounds ?? {}) as any[]) {
      if (round.state === "reported" && finite(round.committedMicro)) actual += round.committedMicro;
      else estimated += modelEstimate(round);
    }
    if (evidence.joined === true && evidence.modelBudgetRevision !== 2 &&
      !Object.keys(evidence.modelRounds ?? {}).length) estimated += modelEstimate({ inputTokenBound: 4096, outputTokenBound: 512 });
  }
  return { actual, estimated, inProgress: false };
}

/** This is a start threshold, NOT a provider invoice ceiling. Running calls are never money-stopped. */
export class MonthlyVoiceBudget {
  constructor(readonly pool: Pool, private mail = new GmailLabMail()) {}
  async status(user: string, db: Pool | PoolClient = this.pool, month = voiceDay().slice(0, 7)) {
    const rows = (await db.query(`SELECT id,agent_id,state,evidence,created_at,ended_at,max_seconds,
      billed_milliseconds,provider_cost,end_reason FROM chat_agata_sessions
      WHERE user_id=$1 AND day LIKE $2 AND NOT (evidence ? 'labSeries') ORDER BY created_at,id`,
    [user, month + "-%"])).rows;
    const costs = rows.map(row => voiceCost(row));
    const actualMicroUsd = costs.reduce((n, c) => n + c.actual, 0);
    const estimatedMicroUsd = costs.reduce((n, c) => n + c.estimated, 0);
    const occupiedMicroUsd = actualMicroUsd + estimatedMicroUsd;
    return { scope: "chat-voice-shared", policy: VOICE_MONTHLY_POLICY, month, day: voiceDay(),
      timeZone: "America/Chicago", limitMicroUsd: VOICE_MONTHLY_LIMIT, occupiedMicroUsd,
      actualMicroUsd, estimatedMicroUsd, remainingMicroUsd: Math.max(0, VOICE_MONTHLY_LIMIT - occupiedMicroUsd),
      blocked: occupiedMicroUsd >= VOICE_MONTHLY_LIMIT, revision: voiceBudgetRevision,
      blockedByUnknown: false, activeSession: null,
      mailStatus: rows[0]?.evidence?.monthlyWarning?.state ?? "not_needed" };
  }
  async assertStart(user: string, db: Pool | PoolClient) {
    const budget = await this.status(user, db);
    if (budget.blocked) throw new ChatError("VOICE_MONTHLY_LIMIT_REACHED", 429);
    return budget;
  }
  /** Owner-only, one warning per month. Ambiguous Gmail sends are not blindly repeated. */
  async notify(user: string, month = voiceDay().slice(0, 7)) {
    const budget = await this.status(user, this.pool, month);
    if (budget.occupiedMicroUsd < VOICE_MONTHLY_WARNING) return;
    const email = (await this.pool.query("SELECT email FROM users WHERE id=$1", [user])).rows[0]?.email;
    if (!isChatVoiceOwner(email)) return;
    const db = await this.pool.connect();
    let anchor: string | undefined;
    try {
      await db.query("BEGIN");
      await db.query("SELECT pg_advisory_xact_lock(hashtextextended($1,66218))", [user]);
      const row = (await db.query(`SELECT id,evidence FROM chat_agata_sessions WHERE user_id=$1
        AND day LIKE $2 AND NOT (evidence ? 'labSeries') ORDER BY created_at,id LIMIT 1 FOR UPDATE`,
      [user, month + "-%"])).rows[0];
      const warning = row?.evidence?.monthlyWarning;
      if (row && (!warning || warning.state === "preflight_failed" ||
        (warning.state === "preparing" && Date.now() - Date.parse(warning.at) > 60_000))) {
        anchor = row.id;
        await db.query(`UPDATE chat_agata_sessions SET evidence=jsonb_set(evidence,'{monthlyWarning}',$2::jsonb)
          WHERE id=$1`, [anchor, JSON.stringify({ month, state: "preparing", at: new Date().toISOString() })]);
      }
      await db.query("COMMIT");
    } catch (e) { await db.query("ROLLBACK"); throw e; } finally { db.release(); }
    if (!anchor) return;
    let sending = false;
    try {
      const binding = await deadline(this.mail.bindingFor(email));
      await this.warning(anchor, { month, state: "sending" });
      sending = true;
      const messageId = createHash("sha256").update(`chat-voice-month:${user}:${month}`).digest("hex") + "@talkhint-lab.invalid";
      const until = Date.now() + 10_000;
      const id = await deadline(this.mail.sendNotice(binding, messageId, "TalkHint: использовано 80% месячного лимита голоса",
        `Агата + HintFox, ${month}, America/Chicago.\nМесячный порог новых запусков — $60.\n`
        + `Фактический учёт: $${(budget.actualMicroUsd / 1e6).toFixed(4)}; `
        + `оценка неподтверждённого: $${(budget.estimatedMicroUsd / 1e6).toFixed(4)}.\n`
        + `При $60 новые разговоры не стартуют. Текущий разговор не обрывается из-за денег, `
        + `поэтому итог может превысить порог. Это учёт TalkHint, не счёт провайдера.`,
        async () => Date.now() < until));
      await this.warning(anchor, { month, state: "delivered", providerId: id });
    } catch {
      await this.warning(anchor, { month, state: sending ? "unknown_no_retry" : "preflight_failed" });
      console.warn("[ChatVoiceMonthly] warning email not confirmed", { state: sending ? "unknown_no_retry" : "preflight_failed" });
    }
  }
  private warning(id: string, value: object) {
    return this.pool.query(`UPDATE chat_agata_sessions SET evidence=jsonb_set(evidence,'{monthlyWarning}',$2::jsonb)
      WHERE id=$1`, [id, JSON.stringify(value)]);
  }
}
async function deadline<T>(work: Promise<T>): Promise<T> {
  let timer: ReturnType<typeof setTimeout>;
  try { return await Promise.race([work, new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(Error("VOICE_MONTHLY_MAIL_TIMEOUT")), 10_000); timer.unref?.();
  })]); } finally { clearTimeout(timer!); }
}
