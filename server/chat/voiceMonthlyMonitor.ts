import type { Pool } from "pg";
import { MonthlyVoiceBudget, voiceDay } from "./voiceMonthly";
import { isChatVoiceOwner } from "./voiceAccess";

/** Recovery of orphaned chat voice only. Does not create calls, touch labs or run models. */
export class VoiceMonthlyMonitor {
  private running = false;
  constructor(private pool: Pool,
    private close: (persona: "agata" | "hintfox", user: string, id: string) => Promise<unknown>,
    private budget = new MonthlyVoiceBudget(pool)) {}
  async tick() {
    if (this.running) return;
    this.running = true;
    try {
      const month = voiceDay().slice(0, 7);
      const users = (await this.pool.query(`SELECT DISTINCT u.id,u.email FROM users u
        WHERE EXISTS(SELECT 1 FROM chat_agata_sessions s WHERE s.user_id=u.id
          AND (s.day LIKE $1 OR s.state<>'ended') AND NOT (s.evidence ? 'labSeries'))
        OR EXISTS(SELECT 1 FROM calls c
          CROSS JOIN LATERAL jsonb_each(COALESCE(c.metadata->'hintVoiceCosts','{}'::jsonb)) v
          WHERE c.user_id=u.id AND v.value->>'month'=$2)`, [month + "-%", month])).rows;
      for (const user of users) {
        if (!isChatVoiceOwner(user.email)) continue;
        const stale = (await this.pool.query(`SELECT id,agent_id FROM chat_agata_sessions WHERE user_id=$1
          AND state<>'ended' AND NOT (evidence ? 'labSeries')
          AND created_at<=now()-(max_seconds+60)*interval '1 second'`, [user.id])).rows;
        for (const row of stale) {
          try { await this.close(row.agent_id === "hintfox-live-v1" ? "hintfox" : "agata", user.id, row.id); }
          catch { console.warn("[ChatVoiceMonthly] stale provider close unconfirmed"); }
          // Unknown is now an estimate in reports, not a reason to retain a live ledger row.
          await this.pool.query(`UPDATE chat_agata_sessions SET state='ended',ended_at=COALESCE(ended_at,now()),
            end_reason=COALESCE(end_reason,'stale_timeout'),evidence=evidence||
            '{"usageKind":"estimated","staleClosed":true}'::jsonb WHERE user_id=$1 AND id=$2
            AND state<>'ended' AND created_at<=now()-(max_seconds+60)*interval '1 second'`, [user.id, row.id]);
        }
        try { await this.budget.notify(user.id); }
        catch { console.warn("[ChatVoiceMonthly] monthly warning check unavailable"); }
      }
    } finally { this.running = false; }
  }
}
