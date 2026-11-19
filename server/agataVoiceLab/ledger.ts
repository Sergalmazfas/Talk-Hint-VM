import { randomBytes, randomUUID } from "node:crypto";
import type { PoolClient } from "pg";
import { AgataStore } from "../chat/agata/store";
import { digest, AGATA_RATE_MICRO_PER_MINUTE, AGATA_CALL_FEE_RESERVE_MICRO, AGATA_MODEL_HEADROOM_MICRO } from "../chat/agata/policy";
import { validRoundQuote, type ChatRoundMeter } from "../chat/roundMeter";
import { ChatError } from "../chat/contracts";
import { SERIES_CAP_USD, MAX_LAB_CAP_USD, LAB_MAX_SECONDS, type LiveVariant } from "../../shared/agataVoiceLive";

export const labDay = () => new Intl.DateTimeFormat("en-CA", { timeZone: "America/Chicago" }).format(new Date());
export function labError(code: string, status = 409): never { throw new ChatError(code, status); }
// Reserve the FULL provider-enforced duration, but do not allocate the whole
// day to hypothetical future audio. Leave >=80% for dialogue rounds (including
// unknown/cancelled usage). Small budgets may fund a minimum one-minute call
// only if the existing minimum model headroom still fits.
export function planLabReservation(available: number) {
  const minimumVoice = AGATA_RATE_MICRO_PER_MINUTE + AGATA_CALL_FEE_RESERVE_MICRO;
  const voiceBudget = Math.min(
    Math.max(minimumVoice, Math.floor(available / 5)),
    available - AGATA_MODEL_HEADROOM_MICRO,
  );
  const seconds = Math.min(LAB_MAX_SECONDS,
    Math.floor((voiceBudget - AGATA_CALL_FEE_RESERVE_MICRO) * 60 / AGATA_RATE_MICRO_PER_MINUTE));
  if (seconds < 60) labError("AGATA_LAB_BUDGET_REACHED", 429);
  const reserve = Math.ceil(seconds * AGATA_RATE_MICRO_PER_MINUTE / 60) + AGATA_CALL_FEE_RESERVE_MICRO;
  return { seconds, reserve, modelRoom: available - reserve };
}
const modelHeld = (e: any) => Object.values(e?.modelRounds ?? {}).reduce<number>((n, r: any) => n + r.committedMicro, 0);
const durable = new Set(["turnKey", "handledTurnKeys", "replyId", "replyTranscriptStart", "userMessageId",
  "userTurnCount", "orbState", "closeIntent", "lastResponseError", "budgetExceeded", "voiceErrorCode"]);

/** Uses the SAME money rows and advisory lock as live Agata. No new wallet,
 * startup DDL or schema changes. Only lab-tagged rows may be changed here.
 */
export class VoiceLabLedger extends AgataStore {
  private ephemeral = new Map<string, Record<string, unknown>>();
  async locked<T>(user: string, fn: (db: PoolClient) => Promise<T>) {
    const db = await this.pool.connect();
    try {
      await db.query("BEGIN");
      await db.query("SELECT pg_advisory_xact_lock(hashtextextended($1,66218))", [user]);
      const result = await fn(db); await db.query("COMMIT"); return result;
    } catch (e) { await db.query("ROLLBACK"); throw e; } finally { db.release(); }
  }
  async labOwn(user: string, id: string) {
    const row = await super.own(user, id);
    if (!row.evidence?.labSeries && !row.evidence?.labSeriesRoot) labError("AGATA_LAB_SCOPE_REJECTED", 403);
    return row;
  }
  override async own(user: string, id: string) {
    const row = await this.labOwn(user, id);
    return { ...row, evidence: { ...row.evidence, ...this.ephemeral.get(id) } };
  }
  override async evidence(id: string, patch: any) {
    this.ephemeral.set(id, { ...this.ephemeral.get(id), ...patch });
    const safe = Object.fromEntries(Object.entries(patch).filter(([key]) => durable.has(key)));
    // Never persist private utterances, generated text, readbacks or voice assent.
    await this.pool.query(`UPDATE chat_agata_sessions SET evidence=evidence||$2::jsonb
      WHERE id=$1 AND evidence ? 'labSeries'`, [id, JSON.stringify({ ...safe, approvalReady: false, readbackComplete: false })]);
  }
  override async played() { /* Lab has no chat_messages and no extra transcript persistence. */ }
  clear(id: string) { this.ephemeral.delete(id); }
  private async amounts(db: Pick<PoolClient, "query">, user: string, day: string, series: string) {
    const rows = (await db.query(`SELECT reserve_micro_usd,evidence FROM chat_agata_sessions WHERE user_id=$1 AND day=$2`,
      [user, day])).rows;
    const legacy = rows.some(r => r.evidence?.joined === true && r.evidence?.modelBudgetRevision !== 2);
    return {
      legacy,
      common: rows.reduce((s, r) => s + Number(r.reserve_micro_usd), 0),
      series: rows.filter(r => r.evidence?.labSeries === series)
        .reduce((s, r) => s + Number(r.reserve_micro_usd), 0),
      unknown: rows.some(r => r.evidence?.labSeries && r.evidence?.retellCostUnreported),
    };
  }
  async approve(user: string, request: string, capUsd = SERIES_CAP_USD, consent: "owner_button" | "owner_chat" = "owner_button") {
    if (!Number.isFinite(capUsd) || capUsd < 0.01 || capUsd > MAX_LAB_CAP_USD ||
      Math.abs(capUsd * 100 - Math.round(capUsd * 100)) > 0.000001) labError("AGATA_LAB_INVALID_LIMIT", 400);
    const capMicro = Math.round(capUsd * 1e6);
    return this.locked(user, async db => {
      const previous = (await db.query("SELECT * FROM chat_agata_sessions WHERE user_id=$1 AND request_id=$2", [user, request])).rows[0];
      if (previous) {
        if (!previous.evidence?.labSeriesRoot || previous.day !== labDay() ||
          previous.evidence.capMicro !== capMicro) labError("AGATA_LAB_REQUEST_CONFLICT");
        return previous.id as string;
      }
      if ((await db.query("SELECT id FROM chat_agata_sessions WHERE user_id=$1 AND state<>'ended' LIMIT 1", [user])).rowCount)
        labError("AGATA_SESSION_UNRECONCILED");
      const totals = await this.amounts(db, user, labDay(), "");
      if (capMicro < totals.common) labError("AGATA_LAB_LIMIT_BELOW_COMMITTED", 409);
      // A Dev identity need not have a production conversation. This empty
      // technical container satisfies the existing owned FK; no chat is read.
      const conversation = (await db.query(`INSERT INTO chat_conversations
        (id,user_id,client_request_id,input_hash,title) VALUES($1,$2,$3,$4,$5)
        ON CONFLICT(user_id,client_request_id) DO UPDATE SET client_request_id=excluded.client_request_id RETURNING id`,
      [randomUUID(), user, "agata-voice-lab-anchor-v1", digest("agata-voice-lab-anchor-v1"), "Voice lab · служебный контейнер"])).rows[0];
      const id = randomUUID();
      await db.query(`INSERT INTO chat_agata_sessions
        (id,user_id,conversation_id,request_id,ticket_hash,day,state,agent_id,max_seconds,reserve_micro_usd,evidence)
        VALUES($1,$2,$3,$4,$5,$6,'ended','agata_voice_lab_series',0,0,$7::jsonb)`,
      [id, user, conversation.id, request, digest(randomBytes(32).toString("base64url")), labDay(),
        JSON.stringify({ labSeriesRoot: true, capMicro, consent, budgetScope: "dev_voice_day",
          modelBudgetRevision: 2, measurement: "signal_estimate_without_recording" })]);
      return id;
    });
  }
  async series(user: string, id: string) {
    const row = await this.labOwn(user, id);
    if (!row.evidence?.labSeriesRoot || row.day !== labDay()) labError("AGATA_LAB_SERIES_EXPIRED");
    return row;
  }
  async admitLab(user: string, series: string, variant: LiveVariant, request: string, agent: string) {
    return this.locked(user, async db => {
      const root = (await db.query("SELECT * FROM chat_agata_sessions WHERE user_id=$1 AND id=$2 FOR UPDATE", [user, series])).rows[0];
      if (!root?.evidence?.labSeriesRoot || root.day !== labDay())
        labError("AGATA_LAB_SERIES_EXPIRED");
      const latest = (await db.query(`SELECT id FROM chat_agata_sessions WHERE user_id=$1 AND day=$2
        AND evidence->>'labSeriesRoot'='true' ORDER BY created_at DESC,id DESC LIMIT 1`, [user, root.day])).rows[0];
      if (latest?.id !== series) labError("AGATA_LAB_LIMIT_CHANGED");
      if ((await db.query("SELECT id FROM chat_agata_sessions WHERE user_id=$1 AND request_id=$2", [user, request])).rowCount)
        labError("AGATA_LAB_ADMISSION_ALREADY_ATTEMPTED");
      if ((await db.query("SELECT id FROM chat_agata_sessions WHERE user_id=$1 AND state<>'ended' LIMIT 1", [user])).rowCount)
        labError("AGATA_SESSION_UNRECONCILED");
      const totals = await this.amounts(db, user, root.day, series);
      if (totals.legacy) labError("AGATA_MODEL_SPEND_UNRECONCILED");
      if (totals.unknown) labError("AGATA_LAB_SPEND_UNRECONCILED");
      const available = root.evidence.capMicro - totals.common;
      const { seconds, reserve, modelRoom } = planLabReservation(available);
      const id = randomUUID(), ticket = randomBytes(32).toString("base64url");
      await db.query(`INSERT INTO chat_agata_sessions
        (id,user_id,conversation_id,request_id,ticket_hash,day,state,agent_id,max_seconds,reserve_micro_usd,evidence)
        VALUES($1,$2,$3,$4,$5,$6,'admitting',$7,$8,$9,$10::jsonb)`,
      [id, user, root.conversation_id, request, digest(ticket), root.day, agent, seconds, reserve,
        JSON.stringify({ labSeries: series, variant, joined: true, language: "ru", modelBudgetRevision: 2,
          retellReserveMicroUsd: reserve, modelRounds: {}, labTurns: [], modelInputMicroPerToken: 2.5,
          modelOutputMicroPerToken: 10, reserveRetellMicroPerMinute: AGATA_RATE_MICRO_PER_MINUTE,
          labReservation: { policy: "dialogue-share-v1", voiceReservedUsd: reserve / 1e6,
            modelRoomAtStartUsd: modelRoom / 1e6 } })]);
      return { id, ticket, seconds };
    });
  }
  override modelMeter(user: string, conversation: string, id: string): ChatRoundMeter {
    const original = super.modelMeter(user, conversation, id);
    return {
      reserve: quote => this.locked(user, async db => {
        const row = (await db.query("SELECT * FROM chat_agata_sessions WHERE id=$1 AND user_id=$2 FOR UPDATE", [id, user])).rows[0];
        if (!row?.evidence?.labSeries || row.conversation_id !== conversation || row.state !== "active")
          labError("AGATA_SESSION_NOT_ACTIVE");
        if (!validRoundQuote(quote)) labError("AGATA_INVALID_QUOTE", 503);
        const root = (await db.query("SELECT * FROM chat_agata_sessions WHERE id=$1 AND user_id=$2", [row.evidence.labSeries, user])).rows[0];
        if (!root?.evidence?.labSeriesRoot || root.day !== labDay()) labError("AGATA_LAB_SERIES_EXPIRED");
        const totals = await this.amounts(db, user, row.day, root.id);
        if (totals.legacy) labError("AGATA_MODEL_SPEND_UNRECONCILED");
        if (totals.common + quote.reserveMicro > root.evidence.capMicro) labError("AGATA_DAILY_BUDGET_REACHED", 429);
        const key = randomUUID(), rounds = { ...row.evidence.modelRounds,
          [key]: { ...quote, committedMicro: quote.reserveMicro, state: "held" } };
        await db.query("UPDATE chat_agata_sessions SET reserve_micro_usd=$2,evidence=evidence||$3::jsonb WHERE id=$1",
          [id, row.evidence.retellReserveMicroUsd + modelHeld({ modelRounds: rounds }), JSON.stringify({ modelRounds: rounds })]);
        return key;
      }),
      // Unknown/cancelled usage keeps the FULL quoted hold, just as A does.
      // Do not replay that paid turn. A fresh owner turn is allowed only if its
      // own reservation fits in BOTH caps alongside all retained holds.
      settle: original.settle,
    };
  }
  async budgetForSeries(user: string, id: string) {
    const root = await this.labOwn(user, id);
    if (!root.evidence?.labSeriesRoot) labError("AGATA_LAB_SCOPE_REJECTED", 403);
    const totals = await this.amounts(this.pool, user, root.day, id);
    const latest = (await this.pool.query(`SELECT id FROM chat_agata_sessions WHERE user_id=$1 AND day=$2
      AND evidence->>'labSeriesRoot'='true' ORDER BY created_at DESC,id DESC LIMIT 1`, [user, root.day])).rows[0];
    return { id, capUsd: root.evidence.capMicro / 1e6, committedUsd: totals.common / 1e6,
      availableUsd: root.day !== labDay() || totals.legacy || totals.unknown ? 0
        : latest?.id !== id ? 0 : Math.max(0, root.evidence.capMicro - totals.common) / 1e6 };
  }
}
