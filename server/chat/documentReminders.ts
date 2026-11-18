import type { Pool, PoolClient } from "pg";
import { randomUUID } from "node:crypto";
import { z } from "zod";
import { ChatError, hash } from "./contracts";
import { UserMemory } from "./memory/store";
export const documentRemindersEnabled = () => process.env.CHAT_DOCUMENT_REMINDERS_ENABLED !== "false";

/** Stored and delivered IN THIS CHAT. No push, APNs, email, phone, calendar or provider calls. */
export class DocumentReminders {
  constructor(private pool: Pool, private clock: () => Date = () => new Date()) {}
  private async append(db: PoolClient, user: string, conversation: string, key: string, text: string, usage: object) {
    const prior = (await db.query(`SELECT id FROM chat_messages WHERE user_id=$1
      AND client_request_id=$2 AND role='assistant'`, [user, key])).rows[0];
    if (prior) return prior.id as string;
    const conv = (await db.query(`UPDATE chat_conversations SET next_sequence=next_sequence+1,updated_at=now()
      WHERE user_id=$1 AND id=$2 RETURNING next_sequence-1 AS n`, [user,conversation])).rows[0];
    if (!conv) throw new ChatError("NOT_FOUND",404);
    const seq = conv.n;
    const id = randomUUID();
    await db.query(`INSERT INTO chat_messages(id,user_id,conversation_id,client_request_id,sequence,role,text,status,attachment_ids,usage,input_hash)
      VALUES($1,$2,$3,$4,$5,'assistant',$6,'complete','[]'::jsonb,$7::jsonb,$8)`,
    [id,user,conversation,key,seq,text,JSON.stringify(usage),hash([text,usage])]);
    return id;
  }
  async schedule(user: string, conversation: string, sourceMessage: string, args: unknown) {
    if (!documentRemindersEnabled()) throw new ChatError("DOCUMENT_REMINDERS_DISABLED",503);
    const input = z.object({ documentId: z.string().uuid(), fieldId: z.string().max(64),
      dueAt: z.string().datetime({ offset: true }), quote: z.string().min(1).max(400) }).strict().parse(args);
    if (Date.parse(input.dueAt) <= this.clock().getTime()) throw new ChatError("REMINDER_PAST_DATE", 422);
    return new UserMemory(this.pool).transaction(user, async db => {
      const source = (await db.query(`SELECT text FROM chat_messages WHERE user_id=$1 AND conversation_id=$2 AND id=$3
        AND role='user' AND status='complete'`, [user,conversation,sourceMessage])).rows[0];
      const doc = (await db.query(`SELECT saved_result FROM user_documents WHERE user_id=$1 AND id=$2
        AND hidden_at IS NULL`, [user,input.documentId])).rows[0];
      const field = doc?.saved_result?.fields?.[input.fieldId];
      if (!source || !field || field.value == null || field.needsReview) throw new ChatError("REMINDER_SOURCE_INVALID", 422);
      const printed = String(field.value), text = source.text as string;
      if (/не\s+(?:нужно\s+)?напомин|do not remind|don't remind|no\s+(?:me\s+)?recuerd/i.test(text))
        throw new ChatError("REMINDER_NOT_AUTHORIZED",422);
      const fromDocument = /deadline|expires|penalt|obligation/i.test(input.fieldId)
        && printed.includes(input.quote) && input.quote.includes(input.dueAt);
      const fromUser = text.includes(input.quote) && input.quote.includes(input.dueAt)
        && /напом|remind|recu[eé]rd|recorda/i.test(text);
      if (!fromDocument && !fromUser) throw new ChatError("REMINDER_EXACT_TIME_ZONE_REQUIRED", 422);
      const key = `doc-reminder:${hash([input.documentId,input.fieldId,new Date(input.dueAt).toISOString()])}`;
      const id = await this.append(db,user,conversation,key,`Напоминание в этом чате: ${input.dueAt}. Оно появится при открытии или обновлении чата; это не фоновый push.`,
        { documentIds:[input.documentId], reminder: { documentId:input.documentId, fieldId:input.fieldId,
          dueAt:input.dueAt,status:"pending",fieldHash:hash([field]) } });
      return { saved:true,id,dueAt:input.dueAt,delivery:"in_chat_when_open",pushScheduled:false,calendarCreated:false };
    });
  }
  async sync(user: string, conversation: string) {
    if (!documentRemindersEnabled()) return {delivered:0};
    return new UserMemory(this.pool).transaction(user, async db => {
      if (!(await db.query("SELECT 1 FROM chat_conversations WHERE user_id=$1 AND id=$2", [user,conversation])).rowCount)
        throw new ChatError("NOT_FOUND",404);
      const pending = await db.query(`SELECT m.id,m.usage->'reminder' AS reminder,d.saved_result FROM chat_messages m
        JOIN user_documents d ON d.id=m.usage->'reminder'->>'documentId' AND d.user_id=m.user_id
        WHERE m.user_id=$1 AND m.conversation_id=$2 AND m.usage->'reminder'->>'status'='pending'
        AND COALESCE(m.usage->>'documentHidden','false')<>'true' AND d.hidden_at IS NULL
        AND (m.usage->'reminder'->>'dueAt')::timestamptz<=$3::timestamptz LIMIT 20`,[user,conversation,this.clock().toISOString()]);
      let delivered=0;
      for (const row of pending.rows) {
        if (hash([row.saved_result?.fields?.[row.reminder.fieldId]]) !== row.reminder.fieldHash) {
          await db.query(`UPDATE chat_messages SET usage=jsonb_set(usage,'{reminder,status}','"stale"'::jsonb)
            WHERE user_id=$1 AND id=$2`,[user,row.id]);
          continue;
        }
        await this.append(db,user,conversation,`doc-reminder-fired:${row.id}`,
          `⏰ Срок по документу: ${row.reminder.dueAt}. Проверьте сохранённые условия.`,
          { documentIds:[row.reminder.documentId] });
        await db.query(`UPDATE chat_messages SET usage=jsonb_set(usage,'{reminder,status}','"delivered"'::jsonb)
          WHERE user_id=$1 AND id=$2`,[user,row.id]);
        delivered++;
      }
      return { delivered };
    });
  }
}
