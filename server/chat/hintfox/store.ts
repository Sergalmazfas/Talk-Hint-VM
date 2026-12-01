import { randomBytes, randomUUID } from "node:crypto";
import type { Pool, PoolClient } from "pg";
import { ChatError, hash } from "../contracts";
import { digest } from "../agata/policy";
import { LEDGER_AGENT, TOKEN_MS, MAX_SECONDS, heldCost, dayKey, limit, revision, measuredDelay,
  latencyInput } from "./policy";
import { UserMemory } from "../memory/store";

/**
 * Reuse the existing voice ledger, its unique active-user index and advisory lock.
 * No copied balances, new tables, migrations or startup DDL. HintFox rows have a
 * distinct agent marker and evidence.persona. Agata already sums ALL these holds,
 * including in each model-round admission.
 */
export class HintFoxStore {
  constructor(readonly pool: Pool) {}
  async transaction<T>(user: string, fn: (db: PoolClient) => Promise<T>) {
    const db = await this.pool.connect();
    try {
      await db.query("BEGIN");
      await db.query("SELECT pg_advisory_xact_lock(hashtextextended($1,66218))", [user]);
      const v = await fn(db); await db.query("COMMIT"); return v;
    } catch (e) { await db.query("ROLLBACK"); throw e; } finally { db.release(); }
  }
  async own(user: string, id: string) {
    const row = (await this.pool.query(`SELECT * FROM chat_agata_sessions
      WHERE user_id=$1 AND id=$2 AND agent_id=$3`, [user, id, LEDGER_AGENT])).rows[0];
    if (!row) throw new ChatError("NOT_FOUND", 404);
    return row;
  }
  private async expire(db: PoolClient, user: string) {
    // Only rows proven not to have attempted a provider connection may be freed.
    await db.query(`UPDATE chat_agata_sessions SET state='ended',ended_at=now(),
      end_reason='prepared_expired',reserve_micro_usd=0 WHERE user_id=$1 AND agent_id=$2
      AND state='admitting' AND evidence->>'phase' IN ('prepared','attached')
      AND (evidence->>'expiresAt')::timestamptz<now()`, [user, LEDGER_AGENT]);
  }
  async budget(user: string, db: Pool | PoolClient = this.pool) {
    const rows = (await db.query(`SELECT id,agent_id,state,day,reserve_micro_usd,evidence
      FROM chat_agata_sessions WHERE user_id=$1 AND (day=$2 OR state<>'ended')`, [user, dayKey()])).rows;
    // Unknown spend from older days blocks too; it is not a midnight refund.
    const active = rows.find(r => r.state !== "ended");
    const unknown = rows.some(r => r.state === "unknown" ||
      (r.evidence?.joined === true && r.evidence?.modelBudgetRevision !== 2) ||
      Object.values(r.evidence?.modelRounds ?? {}).some((v: any) => v.state !== "reported"));
    const occupied = rows.filter(r => r.day === dayKey()).reduce((n, r) => n + Number(r.reserve_micro_usd), 0);
    return { scope: "chat-voice-shared", day: dayKey(), timeZone: "America/Chicago",
      limitMicroUsd: limit(), occupiedMicroUsd: occupied, remainingMicroUsd: unknown ? 0 : Math.max(0, limit() - occupied),
      revision: revision(), blockedByUnknown: unknown,
      activeSession: active ? { persona: active.agent_id === LEDGER_AGENT ? "hintfox" : "agata", sessionId: active.id } : null };
  }
  async refreshBudget(user: string) {
    return this.transaction(user, async db => { await this.expire(db, user); return this.budget(user, db); });
  }
  async prepare(user: string, conversation: string, input: { clientRequestId: string; language: string; contractVersion?: 1 | 2;
    consent: { budgetRevision: string } }) {
    return this.transaction(user, async db => {
      await this.expire(db, user);
      if (!(await db.query("SELECT id FROM chat_conversations WHERE user_id=$1 AND id=$2", [user, conversation])).rowCount)
        throw new ChatError("NOT_FOUND", 404);
      const prior = (await db.query("SELECT id FROM chat_agata_sessions WHERE user_id=$1 AND request_id=$2",
        [user, input.clientRequestId])).rows[0];
      if (prior) throw new ChatError("REQUEST_ALREADY_USED", 409);
      if (input.consent.budgetRevision !== revision()) throw new ChatError("BUDGET_REVISION_CHANGED", 409);
      const budget = await this.budget(user, db);
      if (budget.blockedByUnknown) throw new ChatError("USAGE_UNRECONCILED", 409);
      if (budget.activeSession) throw new ChatError("AUDIO_BUSY", 409);
      if (budget.remainingMicroUsd < heldCost(MAX_SECONDS)) throw new ChatError("SHARED_VOICE_BUDGET_REACHED", 429);
      const id = randomUUID(), token = randomBytes(32).toString("base64url"), expiresAt = new Date(Date.now() + TOKEN_MS).toISOString();
      await db.query(`INSERT INTO chat_agata_sessions
        (id,user_id,conversation_id,request_id,ticket_hash,day,state,agent_id,max_seconds,reserve_micro_usd,evidence)
        VALUES($1,$2,$3,$4,$5,$6,'admitting',$7,$8,$9,$10::jsonb)`,
      [id, user, conversation, input.clientRequestId, digest(token), budget.day, LEDGER_AGENT,
        MAX_SECONDS, heldCost(MAX_SECONDS), JSON.stringify({ persona: "hintfox", phase: "prepared", language: input.language,
          contractVersion: input.contractVersion ?? 1,
          expiresAt, providerAttempted: false, modelBudgetRevision: 2, modelRounds: {},
          tariff: { rateMicroPerMinute: 50000, closeGraceSeconds: 20, kind: "estimate_not_invoice" } })]);
      return { id, token, expiresAt, budget: { ...budget, occupiedMicroUsd: budget.occupiedMicroUsd + heldCost(MAX_SECONDS),
        remainingMicroUsd: budget.remainingMicroUsd - heldCost(MAX_SECONDS), reservedSessionMicroUsd: heldCost(MAX_SECONDS) } };
    });
  }
  async consume(user: string, token: string) {
    if (!/^[A-Za-z0-9_-]{43}$/.test(token)) throw new ChatError("TOKEN_EXPIRED_OR_USED", 410);
    return this.transaction(user, async db => {
      const row = (await db.query(`UPDATE chat_agata_sessions SET evidence=evidence||'{"phase":"attached"}'::jsonb
        WHERE user_id=$1 AND ticket_hash=$2 AND agent_id=$3 AND state='admitting'
        AND evidence->>'phase'='prepared' AND (evidence->>'expiresAt')::timestamptz>now() RETURNING *`,
      [user, digest(token), LEDGER_AGENT])).rows[0];
      if (!row) throw new ChatError("TOKEN_EXPIRED_OR_USED", 410);
      return row;
    });
  }
  async markAttempt(user: string, id: string) {
    return this.transaction(user, async db => {
      const row = (await db.query(`UPDATE chat_agata_sessions SET evidence=evidence||
        '{"phase":"connecting","providerAttempted":true}'::jsonb WHERE user_id=$1 AND id=$2 AND agent_id=$3
        AND state='admitting' AND evidence->>'phase'='attached'
        AND (evidence->>'expiresAt')::timestamptz>now() RETURNING *`, [user, id, LEDGER_AGENT])).rows[0];
      if (!row) throw new ChatError("TOKEN_EXPIRED_OR_USED", 410);
      return row;
    });
  }
  async active(user: string, id: string) {
    const r = await this.pool.query(`UPDATE chat_agata_sessions SET state='active',evidence=evidence||
      '{"phase":"active"}'::jsonb WHERE user_id=$1 AND id=$2 AND agent_id=$3 AND state='admitting'
      AND evidence->>'phase'='connecting' RETURNING id`, [user, id, LEDGER_AGENT]);
    if (!r.rowCount) throw new ChatError("SESSION_NOT_ACTIVE", 409);
  }
  async finish(user: string, id: string, reason: string, providerSeconds: number | null, stages: Record<string, number> = {}) {
    return this.transaction(user, async db => {
      const row = (await db.query(`SELECT * FROM chat_agata_sessions
        WHERE user_id=$1 AND id=$2 AND agent_id=$3 FOR UPDATE`, [user, id, LEDGER_AGENT])).rows[0];
      if (!row || row.state === "ended") return;
      const attempted = row.evidence.providerAttempted === true;
      const known = !attempted || (typeof providerSeconds === "number" && Number.isFinite(providerSeconds) &&
        providerSeconds >= 0 && providerSeconds <= MAX_SECONDS + 20);
      const cost = !attempted ? 0 : known ? Math.ceil(providerSeconds! * 50000 / 60) : Number(row.reserve_micro_usd);
      await db.query(`UPDATE chat_agata_sessions SET state=$3,reserve_micro_usd=$4,end_reason=$5,
        ended_at=CASE WHEN $3='ended' THEN now() ELSE NULL END,evidence=evidence||$6::jsonb
        WHERE user_id=$1 AND id=$2 AND agent_id=$7`, [user, id, known ? "ended" : "unknown", cost, reason,
        JSON.stringify({ phase: known ? "ended" : "unknown", providerSeconds: known ? providerSeconds ?? 0 : null,
          costMicroUsd: known ? cost : null, stages, stageBoundary: "server_monotonic_not_audible_playback" }), LEDGER_AGENT]);
    });
  }
  async context(user: string, conversation: string) {
    const db = await this.pool.connect();
    try {
      if (!(await db.query("SELECT id FROM chat_conversations WHERE user_id=$1 AND id=$2", [user, conversation])).rowCount)
        throw new ChatError("NOT_FOUND", 404);
      const rows = (await db.query(`SELECT role,text FROM chat_messages WHERE user_id=$1 AND conversation_id=$2
        AND status='complete' AND COALESCE(usage->>'visibility','user')<>'admin'
        AND COALESCE(usage->>'agataSuperseded','false')<>'true'
        AND COALESCE(usage->>'documentHidden','false')<>'true' ORDER BY sequence DESC LIMIT 20`, [user, conversation])).rows;
      let remaining = 12000;
      const history = rows.map(r => { const text = String(r.text).slice(0, remaining); remaining -= text.length;
        return { role: r.role, text }; }).reverse().filter(r => r.text);
      const profile = await new UserMemory(this.pool).snapshot(db, user, "profile", user);
      const profileText = profile.state.status === "active" ? JSON.stringify({
        content: profile.content, provenance: profile.state,
      }).slice(0, 4000) : "";
      return { history, savedProfile: profileText, historyMayBeTruncated: rows.length === 20 || remaining === 0,
        profileMayBeTruncated: profileText.length === 4000 };
    } finally { db.release(); }
  }
  async saveMessage(row: any, segment: { id: string; role: string; text: string; interrupted?: boolean }) {
    return this.transaction(row.user_id, async db => {
      const conv = (await db.query("SELECT next_sequence FROM chat_conversations WHERE user_id=$1 AND id=$2 FOR UPDATE",
        [row.user_id, row.conversation_id])).rows[0];
      if (!conv) throw new ChatError("NOT_FOUND", 404);
      const request = `hintfox:${row.id}:${segment.id}`;
      const previous = (await db.query(`SELECT id,sequence FROM chat_messages
        WHERE user_id=$1 AND conversation_id=$2 AND client_request_id=$3`, [row.user_id, row.conversation_id, request])).rows[0];
      if (previous) return previous;
      const id = randomUUID();
      await db.query(`INSERT INTO chat_messages
        (id,user_id,conversation_id,sequence,client_request_id,input_hash,role,text,status,usage)
        VALUES($1,$2,$3,$4,$5,$6,$7,$8,'complete',$9::jsonb)`, [id, row.user_id, row.conversation_id,
        conv.next_sequence, request, hash(segment.text), segment.role, segment.text,
        JSON.stringify({ source: "hintfox_voice", sessionId: row.id, segmentId: segment.id,
          completeness: "uncertain", playback: segment.interrupted ? "interrupted" : "unverified" })]);
      await db.query(`UPDATE chat_conversations SET next_sequence=next_sequence+1,updated_at=now(),
        title=CASE WHEN next_sequence=1 AND title='New chat' AND $3='user' THEN $4 ELSE title END
        WHERE user_id=$1 AND id=$2`, [row.user_id, row.conversation_id, segment.role, segment.text.slice(0, 80)]);
      await db.query(`UPDATE chat_agata_sessions SET evidence=evidence||$3::jsonb WHERE user_id=$1 AND id=$2`,
        [row.user_id, row.id, JSON.stringify({ lastMessageSequence: conv.next_sequence })]);
      return { id, sequence: conv.next_sequence };
    });
  }
  async latency(user: string, raw: unknown) {
    const value = latencyInput.parse(raw);
    await this.transaction(user, async db => {
      const row = (await db.query("SELECT agent_id FROM chat_agata_sessions WHERE user_id=$1 AND id=$2 FOR UPDATE",
        [user, value.sessionId])).rows[0];
      if (!row || (row.agent_id === LEDGER_AGENT) !== (value.persona === "hintfox")) throw new ChatError("NOT_FOUND", 404);
      // Bounded technical log, no audio or speech. Null means no hook/association.
      await db.query(`UPDATE chat_agata_sessions SET evidence=jsonb_set(evidence,'{latency}',
        (SELECT coalesce(jsonb_agg(x),'[]'::jsonb) FROM (
          SELECT x FROM jsonb_array_elements(coalesce(evidence->'latency','[]'::jsonb)) x
          ORDER BY x->>'measurementId' LIMIT 99) q)||$3::jsonb)
        WHERE user_id=$1 AND id=$2 AND NOT EXISTS(SELECT 1 FROM
          jsonb_array_elements(coalesce(evidence->'latency','[]'::jsonb)) e WHERE e->>'measurementId'=$4)`,
      [user, value.sessionId, JSON.stringify([{ ...value, delayMs: measuredDelay(value) }]), value.measurementId]);
    });
    return { saved: true, measurementId: value.measurementId };
  }
}
