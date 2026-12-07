import { createHash } from "node:crypto";
import type { Pool, PoolClient } from "pg";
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
  // Container charge is separate from model tokens; never fabricate token usage.
  for (const charge of Object.values(evidence.tableContainers ?? {}) as any[]) {
    if (finite(charge.microUsd)) estimated += charge.microUsd;
  }
  for (const charge of Object.values(evidence.mapRequests ?? {}) as any[])
    if (finite(charge.microUsd)) estimated += charge.microUsd;
  for (const charge of Object.values(evidence.webRequests ?? {}) as any[])
    if (finite(charge.microUsd)) estimated += charge.microUsd;
  const bound = (Number.isFinite(Number(row.max_seconds)) ? Number(row.max_seconds) : 300) + 60;
  const age = ((row.ended_at ? new Date(row.ended_at).getTime() : now) - new Date(row.created_at).getTime()) / 1000;
  const elapsed = Math.min(bound, Number.isFinite(age) ? Math.max(0, age) : bound);
  if (row.agent_id === "hintfox-live-v1") {
    const rate = evidence.tariff?.rateMicroPerMinute ?? 50_000;
    if (evidence.providerAttempted !== true) return { actual, estimated, inProgress: false };
    if (finite(evidence.providerSeconds)) actual = Math.ceil(evidence.providerSeconds * rate / 60);
    else estimated += Math.ceil(elapsed * rate / 60);
    for (const round of Object.values(evidence.modelRounds ?? {}) as any[]) {
      if (round.state === "reported" && finite(round.committedMicro)) actual += round.committedMicro;
      else estimated += modelEstimate(round);
    }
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

/** $60 is notification-only. Accounting and mail never authorize or stop voice. */
export class MonthlyVoiceBudget {
  constructor(readonly pool: Pool, private mail = new GmailLabMail()) {}
  async status(user: string, db: Pool | PoolClient = this.pool, month = voiceDay().slice(0, 7)) {
    const rows = (await db.query(`SELECT id,agent_id,state,evidence,created_at,ended_at,max_seconds,
      billed_milliseconds,provider_cost,end_reason FROM chat_agata_sessions
      WHERE user_id=$1 AND day LIKE $2 AND NOT (evidence ? 'labSeries') ORDER BY created_at,id`,
    [user, month + "-%"])).rows;
    const costs = rows.map(row => voiceCost(row));
    // Existing calls JSONB is the durable ledger for the Hint owner pilot.
    // No pseudo voice sessions, new tables, active-session locks or Dev budget.
    const hintRows = (await db.query(`SELECT v.value AS charge FROM calls c
      CROSS JOIN LATERAL jsonb_each(COALESCE(c.metadata->'hintVoiceCosts','{}'::jsonb)) v
      WHERE c.user_id=$1 AND v.value->>'month'=$2`, [user, month])).rows;
    let hintActual = 0, hintEstimated = 0;
    for (const row of hintRows) {
      const x = row.charge;
      if (!x || !Number.isSafeInteger(x.microUsd) || x.microUsd < 0) continue;
      if (x.estimated) hintEstimated += x.microUsd; else hintActual += x.microUsd;
    }
    const actualMicroUsd = costs.reduce((n, c) => n + c.actual, 0) + hintActual;
    const estimatedMicroUsd = costs.reduce((n, c) => n + c.estimated, 0) + hintEstimated;
    const occupiedMicroUsd = actualMicroUsd + estimatedMicroUsd;
    return { scope: "chat-voice-shared", policy: VOICE_MONTHLY_POLICY, month, day: voiceDay(),
      timeZone: "America/Chicago", limitMicroUsd: VOICE_MONTHLY_LIMIT, occupiedMicroUsd,
      actualMicroUsd, estimatedMicroUsd, remainingMicroUsd: Math.max(0, VOICE_MONTHLY_LIMIT - occupiedMicroUsd),
      blocked: false, thresholdReached: occupiedMicroUsd >= VOICE_MONTHLY_LIMIT, revision: voiceBudgetRevision,
      blockedByUnknown: false, activeSession: null,
      mailStatus: rows[0]?.evidence?.monthlyWarning?.state ?? "not_needed" };
  }
  async recordHintCharge(user: string, callSid: string, attemptId: string, charge: {
    microUsd: number; estimated: boolean; model: string; cancelled: boolean; usage?: unknown;
    evidenceRank?: number; observation?: { outputTokens: number; outputBytes?: number };
  }) {
    if (!Number.isSafeInteger(charge.microUsd) || charge.microUsd < 0 ||
      !/^[a-f0-9-]{36}$/i.test(attemptId)) throw Error("HINT_USAGE_INVALID");
    const value = { ...charge, month: voiceDay().slice(0, 7), at: new Date().toISOString() };
    const row = await this.pool.query(`UPDATE calls SET metadata=jsonb_set(
      COALESCE(metadata,'{}'::jsonb),'{hintVoiceCosts}',
      COALESCE(metadata->'hintVoiceCosts','{}'::jsonb)||jsonb_build_object($3::text,
        $4::jsonb||jsonb_build_object('month',COALESCE(metadata->'hintVoiceCosts'->$3->>'month',$4::jsonb->>'month'))))
      WHERE user_id=$1 AND call_sid=$2
      AND (NOT (COALESCE(metadata->'hintVoiceCosts','{}'::jsonb) ? $3)
        OR ((metadata->'hintVoiceCosts'->$3->>'estimated')::boolean=true AND (
          ($4::jsonb->>'estimated')::boolean=false OR
          COALESCE(($4::jsonb->>'evidenceRank')::int,0) >
            COALESCE((metadata->'hintVoiceCosts'->$3->>'evidenceRank')::int,0) OR (
          ($4::jsonb->>'evidenceRank')::int=10 AND
          (metadata->'hintVoiceCosts'->$3->>'evidenceRank')::int=10 AND
          (COALESCE(($4::jsonb->'observation'->>'outputBytes')::int,0) >
            COALESCE((metadata->'hintVoiceCosts'->$3->'observation'->>'outputBytes')::int,0) OR (
          COALESCE(($4::jsonb->'observation'->>'outputBytes')::int,0) =
            COALESCE((metadata->'hintVoiceCosts'->$3->'observation'->>'outputBytes')::int,0) AND
          (($4::jsonb->>'cancelled')::boolean=true AND
            COALESCE((metadata->'hintVoiceCosts'->$3->>'cancelled')::boolean,false)=false)))))))
      RETURNING id`, [user, callSid, attemptId, JSON.stringify(value)]);
    return !!row.rowCount;
  }
  async assertStart(user: string, db: Pool | PoolClient) {
    // No ledger I/O in admission: a failed accounting read must not block voice.
    return { scope: "chat-voice-shared", policy: VOICE_MONTHLY_POLICY, day: voiceDay(),
      month: voiceDay().slice(0, 7), limitMicroUsd: VOICE_MONTHLY_LIMIT,
      blocked: false, budgetEnforced: false, revision: voiceBudgetRevision };
  }
  /** Owner-only, one email PER threshold/month. Ambiguous sends are never blindly repeated. */
  async notify(user: string, month = voiceDay().slice(0, 7)) {
    const budget = await this.status(user, this.pool, month);
    if (budget.occupiedMicroUsd < VOICE_MONTHLY_WARNING) return;
    const email = (await this.pool.query("SELECT email FROM users WHERE id=$1", [user])).rows[0]?.email;
    if (!isChatVoiceOwner(email)) return;
    for (const level of [80, 100] as const) {
      if (budget.occupiedMicroUsd >= VOICE_MONTHLY_LIMIT * level / 100)
        await this.notifyLevel(user, month, budget, email, level);
    }
  }
  private async notifyLevel(user: string, month: string,
    budget: { actualMicroUsd: number; estimatedMicroUsd: number }, email: string, level: 80 | 100) {
    // Keep the old 80% keys/message id so existing receipts still deduplicate.
    const sessionKey = level === 80 ? "monthlyWarning" : "monthlyWarning100";
    const callKey = level === 80 ? "voiceMonthlyWarning" : "voiceMonthlyWarning100";
    const db = await this.pool.connect();
    let anchor: string | undefined;
    try {
      await db.query("BEGIN");
      await db.query("SELECT pg_advisory_xact_lock(hashtextextended($1,66218))", [user]);
      const claimed = (await db.query(`SELECT 1 AS claimed FROM (
        SELECT evidence->'${sessionKey}' AS warning FROM chat_agata_sessions WHERE user_id=$1 AND day LIKE $2
        UNION ALL SELECT metadata->'${callKey}' FROM calls WHERE user_id=$1) w
        WHERE warning->>'month'=$3 AND warning->>'state' IN ('sending','delivered','unknown_no_retry') LIMIT 1`,
      [user, month + "-%", month])).rows[0]?.claimed;
      if (claimed) { await db.query("COMMIT"); return; }
      const row = (await db.query(`SELECT id,evidence FROM chat_agata_sessions WHERE user_id=$1
        AND day LIKE $2 AND NOT (evidence ? 'labSeries') ORDER BY created_at,id LIMIT 1 FOR UPDATE`,
      [user, month + "-%"])).rows[0];
      const warning = row?.evidence?.[sessionKey];
      if (row && (!warning || warning.month !== month || warning.state === "preflight_failed" ||
        (warning.state === "preparing" && Date.now() - Date.parse(warning.at) > 60_000))) {
        anchor = row.id;
        await db.query(`UPDATE chat_agata_sessions SET evidence=jsonb_set(evidence,'{${sessionKey}}',$2::jsonb)
          WHERE id=$1`, [anchor, JSON.stringify({ month, state: "preparing", at: new Date().toISOString() })]);
      }
      if (!row) {
        const hint = (await db.query(`SELECT id,metadata FROM calls c WHERE user_id=$1
          AND EXISTS(SELECT 1 FROM jsonb_each(COALESCE(c.metadata->'hintVoiceCosts','{}'::jsonb)) v
            WHERE v.value->>'month'=$2) ORDER BY started_at,id LIMIT 1 FOR UPDATE`, [user, month])).rows[0];
        const w = hint?.metadata?.[callKey];
        if (hint && (!w || w.month !== month || w.state === "preflight_failed" ||
          (w.state === "preparing" && Date.now() - Date.parse(w.at) > 60_000))) {
          anchor = "hint:" + hint.id;
          await db.query(`UPDATE calls SET metadata=jsonb_set(COALESCE(metadata,'{}'::jsonb),
            '{${callKey}}',$2::jsonb) WHERE id=$1`, [hint.id,
            JSON.stringify({ month, state: "preparing", at: new Date().toISOString() })]);
        }
      }
      await db.query("COMMIT");
    } catch (e) { await db.query("ROLLBACK"); throw e; } finally { db.release(); }
    if (!anchor) return;
    let sending = false;
    try {
      const binding = await deadline(this.mail.bindingFor(email));
      await this.warning(anchor, { month, state: "sending" }, level);
      sending = true;
      const messageId = createHash("sha256").update(`chat-voice-month:${user}:${month}${level === 100 ? ":100" : ""}`).digest("hex") + "@talkhint-lab.invalid";
      const until = Date.now() + 10_000;
      const id = await deadline(this.mail.sendNotice(binding, messageId, `TalkHint: использовано ${level}% месячного ориентира голоса`,
        `Агата + HintFox + Hint, ${month}, America/Chicago.\nМесячный ориентир уведомлений — $60.\n`
        + `Фактический учёт: $${(budget.actualMicroUsd / 1e6).toFixed(4)}; `
        + `оценка неподтверждённого: $${(budget.estimatedMicroUsd / 1e6).toFixed(4)}.\n`
        + `Это только уведомление: новые и текущие разговоры не блокируются и не останавливаются. `
        + `Итог может превысить $60. Это учёт TalkHint, не счёт провайдера.`,
        async () => Date.now() < until));
      await this.warning(anchor, { month, state: "delivered", providerId: id }, level);
    } catch {
      await this.warning(anchor, { month, state: sending ? "unknown_no_retry" : "preflight_failed" }, level);
      console.warn("[ChatVoiceMonthly] warning email not confirmed", { state: sending ? "unknown_no_retry" : "preflight_failed" });
    }
  }
  private warning(id: string, value: object, level: 80 | 100) {
    if (id.startsWith("hint:")) return this.pool.query(`UPDATE calls SET metadata=jsonb_set(
      COALESCE(metadata,'{}'::jsonb),'{${level === 80 ? "voiceMonthlyWarning" : "voiceMonthlyWarning100"}}',$2::jsonb) WHERE id=$1`, [id.slice(5), JSON.stringify(value)]);
    return this.pool.query(`UPDATE chat_agata_sessions SET evidence=jsonb_set(evidence,'{${level === 80 ? "monthlyWarning" : "monthlyWarning100"}}',$2::jsonb)
      WHERE id=$1`, [id, JSON.stringify(value)]);
  }
}
async function deadline<T>(work: Promise<T>): Promise<T> {
  let timer: ReturnType<typeof setTimeout>;
  try { return await Promise.race([work, new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(Error("VOICE_MONTHLY_MAIL_TIMEOUT")), 10_000); timer.unref?.();
  })]); } finally { clearTimeout(timer!); }
}
