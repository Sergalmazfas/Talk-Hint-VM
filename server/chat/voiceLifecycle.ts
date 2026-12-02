import type { Pool } from "pg";
import { ChatError } from "./contracts";

type Persona = "agata" | "hintfox";
type CloseVoice = (user: string, id: string) => Promise<unknown>;
const lifecycles = new WeakMap<Pool, VoiceLifecycle>();
export function voiceLifecycle(pool: Pool) {
  let value = lifecycles.get(pool);
  if (!value) { value = new VoiceLifecycle(pool); lifecycles.set(pool, value); }
  return value;
}
/** New tap replaces this owner's old voice; the database's one-active index stays intact. */
export class VoiceLifecycle {
  private closers: Partial<Record<Persona, CloseVoice>> = {};
  private pending = new Map<string, Promise<unknown>>();
  constructor(private pool: Pool) {}
  register(persona: Persona, close: CloseVoice) { this.closers[persona] = close; }
  async close(user: string, row: { id: string; agent_id: string }) {
    const persona = row.agent_id === "hintfox-live-v1" ? "hintfox" : "agata";
    const closer = this.closers[persona];
    if (!closer) throw new ChatError("VOICE_TRANSPORT_UNAVAILABLE", 503);
    try { await closer(user, row.id); }
    catch { console.warn("[ChatVoiceMonthly] previous transport stop unconfirmed", { sessionId: row.id }); }
    await this.pool.query(`UPDATE chat_agata_sessions SET state='ended',ended_at=COALESCE(ended_at,now()),
      end_reason=COALESCE(end_reason,'replaced_by_user'),evidence=evidence||
      '{"usageKind":"estimated","closedForNewStart":true}'::jsonb
      WHERE user_id=$1 AND id=$2 AND state<>'ended'`, [user, row.id]);
  }
  async start<T>(user: string, request: string, create: () => Promise<T>) {
    // Wait before borrowing a connection. Otherwise rapid taps can exhaust the pool
    // with lock waiters and prevent the winning request from settling its old voice.
    const before = this.pending.get(user) ?? Promise.resolve();
    const next = before.catch(() => {}).then(() => this.lockedStart(user, request, create));
    this.pending.set(user, next);
    try { return await next; }
    finally { if (this.pending.get(user) === next) this.pending.delete(user); }
  }
  private async lockedStart<T>(user: string, request: string, create: () => Promise<T>) {
    const db = await this.pool.connect();
    try {
      // Separate lock from short ledger transactions; hold it across stop/receipt/create.
      await db.query("SELECT pg_advisory_lock(hashtextextended($1,66220))", [user]);
      if ((await db.query("SELECT id FROM chat_agata_sessions WHERE user_id=$1 AND request_id=$2",
        [user, request])).rowCount) throw new ChatError("REQUEST_ALREADY_USED", 409);
      const previous = (await db.query(`SELECT id,agent_id FROM chat_agata_sessions WHERE user_id=$1
        AND state<>'ended' AND NOT (evidence ? 'labSeries') ORDER BY created_at,id`, [user])).rows;
      for (const row of previous) await this.close(user, row);
      return await create();
    } finally {
      try { await db.query("SELECT pg_advisory_unlock(hashtextextended($1,66220))", [user]); }
      finally { db.release(); }
    }
  }
}
