import type { Pool, PoolClient } from "pg";
import { randomUUID } from "node:crypto";
import { ChatError, hash, type MessageInput, type Message, type Attachment, type MessageAttachment } from "./contracts";
import { proposedPlan, type ChatPlanAction } from "./plans";
import { explicitVoiceApproval } from "./voicePlan";
import { professionCardFromProfile } from "../../shared/taskIntake";
import { isPlanAcknowledgement, planAcknowledgementReply } from "./planAcknowledgement";
import { PersonalHistory } from "./personalHistory";
import { UserMemory, professionInMemory } from "./memory/store";
import { memoryNotice, type MemoryAction } from "./memory/contracts";
import { answerPresentation, readableAnswersEnabled } from "./answerPresentation";
import { DocumentReminders } from "./documentReminders";

function camel(row: any): any {
  return Object.fromEntries(Object.entries(row).map(([k, v]) => [
    k.replace(/_([a-z])/g, (_, a) => a.toUpperCase()), v instanceof Date ? v.toISOString() : v,
  ]));
}
function publicMessage(row: any): Message {
  const { usage, input_hash, lease_until, provider_request_id, ...visible } = row;
  const memoryAction = usage?.memoryAction as MemoryAction | undefined;
  const status = memoryAction?.status === "proposed" && Date.parse(memoryAction.expiresAt) <= Date.now() ? "expired" : memoryAction?.status;
  if (usage?.documentHidden) return { ...camel(visible), text: "Документ скрыт.",
    attachmentIds: [], action: null, status: "complete" };
  return { ...camel(visible), ...(usage?.event ? { event: usage.event } : {}),
    ...(usage?.source === "hintfox_voice" ? { voiceSource: { persona: "hintfox" as const,
      sessionId: usage.sessionId, segmentId: usage.segmentId, completeness: "uncertain" as const,
      playback: usage.playback === "interrupted" ? "interrupted" as const : "unverified" as const } } : {}),
    ...(readableAnswersEnabled() && row.role === "assistant" && row.status === "complete"
      && !usage?.documentHidden && !usage?.agataSuperseded && usage?.visibility !== "admin"
      ? { presentation: answerPresentation(visible.text ?? "", usage?.documentIds) } : {}),
    ...(memoryAction ? { memoryAction: { ...memoryAction, status: status!, notice: memoryNotice(status!) } } : {}),
    ...(usage?.context ? { context: usage.context } : {}) };
}
export class ChatRepository {
  constructor(private pool: Pool) {}
  personalHistory(user: string, conversation: string, reply?: string, sourceMessage?: string, mode: "chat" | "agata" = "chat") {
    return new PersonalHistory(this.pool).forUser(user, conversation, reply, sourceMessage, mode);
  }
  async decideMemory(user: string, conversation: string, message: string, memoryHash: string, operation: "save" | "cancel") {
    await new UserMemory(this.pool).decide(user, conversation, message, memoryHash, operation);
    return { message: await this.one(user, conversation, message), dialed: false };
  }
  async professionCard(user: string) {
    const r = await this.pool.query("SELECT user_context FROM users WHERE id=$1", [user]);
    return professionInMemory(this.pool as any, user, r.rows[0]?.user_context);
  }
  async professionScenario(user: string) { return new UserMemory(this.pool).scenario(user); }
  async syncDocumentReminders(user: string, conversation: string) { return new DocumentReminders(this.pool).sync(user, conversation); }
  private async transaction<T>(fn: (c: PoolClient) => Promise<T>): Promise<T> {
    const c = await this.pool.connect();
    try { await c.query("BEGIN"); const result = await fn(c); await c.query("COMMIT"); return result; }
    catch (e) { await c.query("ROLLBACK"); throw e; }
    finally { c.release(); }
  }
  async create(user: string, id: string, title = "New chat") {
    const fingerprint = hash([title]);
    const result = await this.pool.query(`INSERT INTO chat_conversations
      (id,user_id,client_request_id,input_hash,title) VALUES ($1,$2,$3,$4,$5)
      ON CONFLICT (user_id,client_request_id) DO UPDATE SET client_request_id=EXCLUDED.client_request_id
      RETURNING *`, [randomUUID(), user, id, fingerprint, title]);
    const row = result.rows[0];
    if (row.input_hash !== fingerprint) throw new ChatError("IDEMPOTENCY_CONFLICT");
    return camel(row);
  }
  async list(user: string, before?: string) {
    const result = await this.pool.query(`SELECT * FROM chat_conversations
      WHERE user_id=$1 AND ($2::text IS NULL OR (updated_at,id) <
        (SELECT updated_at,id FROM chat_conversations WHERE user_id=$1 AND id=$2))
      ORDER BY updated_at DESC,id DESC LIMIT 101`, [user, before || null]);
    return { conversations: result.rows.slice(0, 100).map(camel),
      nextCursor: result.rows.length > 100 ? result.rows[99].id : null };
  }
  private async attachMetadata(user: string, rows: any[], messages: Message[]): Promise<Message[]> {
    const ids = Array.from(new Set(messages.flatMap(m => m.attachmentIds ?? [])));
    const byId = new Map<string, MessageAttachment>();
    if (ids.length) {
      const found = await this.pool.query(
        `SELECT id, name, mime_type, size, status FROM chat_attachments
         WHERE user_id=$1 AND id=ANY($2::varchar[]) AND status='ready'`,
        [user, ids],
      );
      for (const a of found.rows) {
        byId.set(a.id, {
          id: a.id, name: a.name, mimeType: a.mime_type, size: Number(a.size), status: a.status,
          downloadUrl: `/api/chat-v1/attachments/${a.id}`,
        });
      }
    }
    return messages.map((m, i) => {
      const row = rows[i];
      if (row?.usage?.documentHidden) return { ...m, attachments: [] };
      const list: MessageAttachment[] = [];
      for (const id of m.attachmentIds ?? []) {
        const meta = byId.get(id);
        if (meta) list.push(meta);
      }
      const exports = Array.isArray(row?.usage?.exportFiles) ? row.usage.exportFiles : [];
      for (const exp of exports) {
        if (exp && typeof exp.id === "string" && typeof exp.downloadUrl === "string" &&
          typeof exp.name === "string" && typeof exp.mimeType === "string" &&
          !list.some(item => item.downloadUrl === exp.downloadUrl)) {
          list.push({
            id: exp.id, name: exp.name, mimeType: exp.mimeType,
            size: Number(exp.size) || 0, status: "ready", downloadUrl: exp.downloadUrl,
          });
        }
      }
      return list.length ? { ...m, attachments: list } : m;
    });
  }
  async messages(user: string, conversation: string, before?: number, admin = false) {
    const owns = await this.pool.query("SELECT id FROM chat_conversations WHERE id=$1 AND user_id=$2", [conversation, user]);
    if (!owns.rowCount) throw new ChatError("NOT_FOUND", 404);
    // Never restart paid work after a process loss, even when a UI reconnects.
    await this.pool.query(`UPDATE chat_messages SET status='interrupted', error_code='GENERATION_INTERRUPTED',
      updated_at=now() WHERE user_id=$1 AND conversation_id=$2
      AND status IN ('queued','generating') AND lease_until < now()`, [user, conversation]);
    const result = await this.pool.query(`SELECT * FROM chat_messages WHERE user_id=$1 AND conversation_id=$2
      AND ($3::integer IS NULL OR sequence < $3)
      AND COALESCE(usage->>'agataSuperseded','false')<>'true'
      AND ($4::boolean OR COALESCE(usage->>'visibility','user')<>'admin')
      ORDER BY sequence DESC LIMIT 101`, [user, conversation, before || null, admin]);
    const orderedRows = result.rows.slice(0, 100).reverse();
    const mapped = await this.attachMetadata(user, orderedRows, orderedRows.map(publicMessage));
    return { messages: mapped, hasMore: result.rows.length > 100 };
  }
  async one(user: string, conversation: string, id: string, admin = false): Promise<Message> {
    await this.messages(user, conversation);
    const r = await this.pool.query("SELECT * FROM chat_messages WHERE user_id=$1 AND conversation_id=$2 AND id=$3",
      [user, conversation, id]);
    if (!r.rowCount || r.rows[0].usage?.agataSuperseded === true || r.rows[0].usage?.documentHidden === true ||
      (!admin && r.rows[0].usage?.visibility === "admin")) throw new ChatError("NOT_FOUND", 404);
    const [enriched] = await this.attachMetadata(user, [r.rows[0]], [publicMessage(r.rows[0])]);
    return enriched;
  }
  /** Retell may extend the SAME user turn after requesting an early response.
   * Keep the original capture for audit, but exclude the superseded pair from normal history/context.
   * Caller must abort the old generation first. No unrelated or completed spoken turns are rewritten.
   */
  async supersedeAgataTurn(user: string, conversation: string, userMessage: string, reply: string) {
    await this.transaction(async db => {
      await db.query("SELECT pg_advisory_xact_lock(hashtextextended($1,92731))", [user]);
      const rows=await db.query(`SELECT id,role,status,usage FROM chat_messages
        WHERE user_id=$1 AND conversation_id=$2 AND id=ANY($3::varchar[]) FOR UPDATE`,
        [user,conversation,[userMessage,reply]]);
      const input=rows.rows.find(r=>r.id===userMessage&&r.role==="user");
      const output=rows.rows.find(r=>r.id===reply&&r.role==="assistant");
      if(!input||!output||input.usage?.mode!=="voice"||["queued","generating"].includes(output.status))
        throw new ChatError("AGATA_TURN_REVISION_REJECTED",409);
      await db.query(`UPDATE chat_messages SET status='interrupted',
        usage=coalesce(usage,'{}'::jsonb)||'{"visibility":"admin","agataSuperseded":true}'::jsonb
        WHERE user_id=$1 AND conversation_id=$2 AND id=ANY($3::varchar[])`,
        [user,conversation,[userMessage,reply]]);
    });
  }
  async accept(user: string, conversation: string, input: MessageInput, available: boolean) {
    const fingerprint = hash([input.text, input.attachmentIds, input.language, ...(input.context ? [input.context] : []),
      ...(input.mode ? [input.mode] : [])]);
    return this.transaction(async c => {
      // Serializes per owner, including sends to different conversations.
      await c.query("SELECT pg_advisory_xact_lock(hashtextextended($1,92731))", [user]);
      const conv = await c.query("SELECT * FROM chat_conversations WHERE id=$1 AND user_id=$2 FOR UPDATE", [conversation, user]);
      if (!conv.rowCount) throw new ChatError("NOT_FOUND", 404);
      const previous = await c.query(`SELECT * FROM chat_messages WHERE user_id=$1 AND conversation_id=$2
        AND client_request_id=$3 ORDER BY sequence`, [user, conversation, input.clientRequestId]);
      if (previous.rowCount) {
        if (previous.rows[0].input_hash !== fingerprint) throw new ChatError("IDEMPOTENCY_CONFLICT");
        return { message: camel(previous.rows[0]), reply: camel(previous.rows[1]), created: false };
      }
      if (!available) throw new ChatError("MODEL_UNAVAILABLE", 503);
      await c.query(`UPDATE chat_messages SET status='interrupted',error_code='GENERATION_INTERRUPTED',
        updated_at=now() WHERE user_id=$1 AND status IN ('queued','generating') AND lease_until < now()`, [user]);
      const busy = await c.query("SELECT id FROM chat_messages WHERE user_id=$1 AND status IN ('queued','generating') LIMIT 1", [user]);
      if (busy.rowCount) throw new ChatError("CHAT_BUSY");
      const rate = await c.query(`SELECT count(*)::int AS n FROM chat_messages
        WHERE user_id=$1 AND role='user' AND created_at > now()-interval '1 hour'`, [user]);
      if (rate.rows[0].n >= 60) throw new ChatError("CHAT_RATE_LIMIT", 429);
      if (input.attachmentIds.length) {
        const attachments = await c.query(`SELECT id FROM chat_attachments WHERE user_id=$1
          AND id=ANY($2::varchar[]) AND status='ready'`, [user, input.attachmentIds]);
        if (attachments.rowCount !== input.attachmentIds.length) throw new ChatError("ATTACHMENT_NOT_READY", 400);
      }
      let acknowledgement: { id: string; action: ChatPlanAction } | undefined;
      if (!input.attachmentIds.length && isPlanAcknowledgement(input.text)) {
        const card = (await c.query(`SELECT id,sequence,action FROM chat_messages
          WHERE user_id=$1 AND conversation_id=$2 AND role='assistant' AND status='complete'
          AND action IS NOT NULL AND COALESCE(usage->>'agataSuperseded','false')<>'true'
          AND COALESCE(usage->>'visibility','user')<>'admin'
          ORDER BY sequence DESC LIMIT 1`, [user, conversation])).rows[0];
        if (card && ["proposed", "confirmed"].includes(card.action.status) && !card.action.result?.taskId &&
            (!card.action.result?.expiresAt || Date.parse(card.action.result.expiresAt) > Date.now())) {
          const later = await c.query(`SELECT id FROM chat_messages WHERE user_id=$1
            AND conversation_id=$2 AND sequence>$3 AND role='user'
            AND COALESCE(usage->>'voiceApprovalFor','')<>$4
            AND COALESCE(usage->>'agataSuperseded','false')<>'true'
            AND COALESCE(usage->>'planAcknowledgementFor','')<>$4 LIMIT 1`,
            [user, conversation, card.sequence, card.id]);
          // Never resurrect a card after a correction, nor repair a mismatching hash.
          if (!later.rowCount && proposedPlan(card.action.plan).planHash === card.action.planHash)
            acknowledgement = card;
        }
      }
      const sequence = conv.rows[0].next_sequence;
      const result = await c.query(`INSERT INTO chat_messages
        (id,user_id,conversation_id,sequence,client_request_id,input_hash,role,text,status,attachment_ids,lease_until,usage)
        VALUES ($1,$2,$3,$4,$5,$6,'user',$7,'complete',$8::jsonb,NULL,$11::jsonb),
         ($9,$2,$3,$10,$5,$6,'assistant',$12,$13,'[]'::jsonb,
           CASE WHEN $13='queued' THEN now()+interval '120 seconds' ELSE NULL END,$14::jsonb)
        RETURNING *`, [randomUUID(), user, conversation, sequence, input.clientRequestId, fingerprint,
        input.text, JSON.stringify(input.attachmentIds), randomUUID(), sequence + 1,
        JSON.stringify({ language: input.language, ...(input.context ? { context: input.context } : {}),
          ...(input.mode ? { mode: input.mode } : {}),
          ...(acknowledgement ? { planAcknowledgementFor: acknowledgement.id } : {}) }),
        acknowledgement ? planAcknowledgementReply(input.language, acknowledgement.action.plan.executor,
          acknowledgement.action.status === "confirmed") : "",
        acknowledgement ? "complete" : "queued",
        acknowledgement ? JSON.stringify({ planAcknowledgementFor: acknowledgement.id, deterministic: "plan_acknowledgement" }) : null]);
      await c.query(`UPDATE chat_conversations SET next_sequence=next_sequence+2,updated_at=now(),
        title=CASE WHEN next_sequence=1 AND title='New chat' THEN $3 ELSE title END WHERE id=$1 AND user_id=$2`,
        [conversation, user, (input.text || "Attachment").replace(/\s+/g, " ").slice(0, 70)]);
      return { message: camel(result.rows[0]), reply: camel(result.rows[1]), created: true };
    });
  }
  async claim(user: string, id: string): Promise<boolean> {
    const r = await this.pool.query(`UPDATE chat_messages SET status='generating',updated_at=now()
      WHERE id=$1 AND user_id=$2 AND status='queued' AND lease_until>now() RETURNING id`, [id, user]);
    return !!r.rowCount;
  }
  /** Explicit response-only retry. No duplicate user turn, no action replay. */
  async retryAnswer(user: string, conversation: string, original: string, request: string, available: boolean) {
    return this.transaction(async c => {
      await c.query("SELECT pg_advisory_xact_lock(hashtextextended($1,92731))", [user]);
      const conv = (await c.query("SELECT * FROM chat_conversations WHERE id=$1 AND user_id=$2 FOR UPDATE",
        [conversation, user])).rows[0];
      if (!conv) throw new ChatError("NOT_FOUND", 404);
      const fingerprint = hash(["answer_only", original]);
      const previous = (await c.query(`SELECT * FROM chat_messages WHERE user_id=$1 AND conversation_id=$2
        AND client_request_id=$3 ORDER BY sequence`, [user, conversation, request])).rows[0];
      if (previous) {
        if (previous.input_hash !== fingerprint) throw new ChatError("IDEMPOTENCY_CONFLICT");
        return { reply: publicMessage(previous), created: false };
      }
      const source = (await c.query(`SELECT * FROM chat_messages WHERE user_id=$1 AND conversation_id=$2
        AND id=$3 FOR UPDATE`, [user, conversation, original])).rows[0];
      if (!source || source.usage?.agataSuperseded || source.usage?.documentHidden ||
        source.usage?.visibility === "admin") throw new ChatError("NOT_FOUND", 404);
      if (source.role !== "assistant" || !["failed", "interrupted"].includes(source.status))
        throw new ChatError("ANSWER_RETRY_NOT_AVAILABLE");
      const later = await c.query(`SELECT id FROM chat_messages WHERE user_id=$1 AND conversation_id=$2
        AND sequence>$3 AND COALESCE(usage->>'agataSuperseded','false')<>'true'
        AND COALESCE(usage->>'visibility','user')<>'admin' LIMIT 1`, [user, conversation, source.sequence]);
      if (later.rowCount) throw new ChatError("ANSWER_RETRY_STALE");
      if (!available) throw new ChatError("MODEL_UNAVAILABLE", 503);
      const busy = await c.query(`SELECT id FROM chat_messages WHERE user_id=$1
        AND status IN ('queued','generating') LIMIT 1`, [user]);
      if (busy.rowCount) throw new ChatError("CHAT_BUSY");
      const rate = (await c.query(`SELECT count(*)::int AS n FROM chat_messages WHERE user_id=$1
        AND created_at>now()-interval '1 hour' AND (role='user' OR usage->>'answerOnly'='true')`, [user])).rows[0].n;
      if (rate >= 60) throw new ChatError("CHAT_RATE_LIMIT", 429);
      const reply = (await c.query(`INSERT INTO chat_messages
        (id,user_id,conversation_id,sequence,client_request_id,input_hash,role,text,status,attachment_ids,lease_until,usage)
        VALUES($1,$2,$3,$4,$5,$6,'assistant','','queued','[]'::jsonb,now()+interval '120 seconds',$7::jsonb)
        RETURNING *`, [randomUUID(), user, conversation, conv.next_sequence, request, fingerprint,
        JSON.stringify({ answerOnly: true, retryOf: original })])).rows[0];
      await c.query("UPDATE chat_conversations SET next_sequence=next_sequence+1,updated_at=now() WHERE id=$1 AND user_id=$2",
        [conversation, user]);
      return { reply: publicMessage(reply), created: true };
    });
  }
  async documentLease(user: string, id: string) {
    await this.pool.query(`UPDATE chat_messages SET lease_until=now()+interval '30 minutes'
      WHERE user_id=$1 AND id=$2 AND status='generating'`, [user, id]);
  }
  async save(user: string, id: string, text: string, status: string, errorCode: string | null = null,
    evidence: { model?: string; documentIds?: string[]; requestId?: string; usage?: unknown; action?: ChatPlanAction; memoryAction?: MemoryAction; validation?: unknown[];
      toolDiagnostics?: import("./memory/toolPolicy").SavedToolDiagnostic[] } = {}) {
    const r = await this.pool.query(`UPDATE chat_messages SET text=$3,status=$4,error_code=$5,updated_at=now(),
      model=COALESCE($6,model),provider_request_id=COALESCE($7,provider_request_id),
      usage=COALESCE(usage,'{}'::jsonb)||COALESCE($8::jsonb,'{}'::jsonb),
      action=COALESCE($9::jsonb,action)
      WHERE id=$1 AND user_id=$2 AND status IN ('queued','generating') AND lease_until>now() RETURNING id`,
      [id, user, text, status, errorCode, evidence.model || null, evidence.requestId || null,
      evidence.documentIds?.length || evidence.memoryAction || evidence.validation?.length || evidence.toolDiagnostics?.length
        ? JSON.stringify({ ...(evidence.usage as object ?? {}),
          ...(evidence.documentIds?.length ? { documentIds: evidence.documentIds } : {}),
          ...(evidence.memoryAction ? { memoryAction: evidence.memoryAction } : {}),
          ...(evidence.validation?.length ? { validation: evidence.validation } : {}),
          ...(evidence.toolDiagnostics?.length ? { toolDiagnostics: evidence.toolDiagnostics } : {}) })
        : evidence.usage ? JSON.stringify(evidence.usage) : null,
      evidence.action ? JSON.stringify(evidence.action) : null]);
    if (!r.rowCount) throw new ChatError("GENERATION_LEASE_LOST");
  }
  async confirmPlan(user: string, conversation: string, message: string, expectedHash: string,
    apply: (action: ChatPlanAction) => Promise<ChatPlanAction["result"]>, approvalText?: string,
    authorize?: (db: PoolClient, action: ChatPlanAction) => Promise<string | undefined>) {
    if (approvalText !== undefined && !explicitVoiceApproval(approvalText))
      throw new ChatError("EXPLICIT_APPROVAL_REQUIRED", 400);
    return this.transaction(async c => {
      // Same lock as accept: a correction and confirmation cannot pass each other.
      await c.query("SELECT pg_advisory_xact_lock(hashtextextended($1,92731))", [user]);
      const row = (await c.query(`SELECT * FROM chat_messages
        WHERE user_id=$1 AND conversation_id=$2 AND id=$3 FOR UPDATE`, [user, conversation, message])).rows[0];
      if (!row) throw new ChatError("NOT_FOUND", 404);
      if (row.role !== "assistant" || row.status !== "complete" || !row.action)
        throw new ChatError("PLAN_NOT_READY");
      // Agata cards cannot bypass playback by calling the ordinary text/tap route.
      if (row.action.voiceTransport === "agata" && !authorize)
        throw new ChatError("AGATA_CARD_SESSION_REQUIRED", 409);
      const checked = proposedPlan(row.action.plan);
      if (checked.planHash !== expectedHash || row.action.planHash !== expectedHash)
        throw new ChatError("PLAN_CHANGED");
      const later = await c.query(`SELECT id FROM chat_messages WHERE user_id=$1
        AND conversation_id=$2 AND sequence>$3 AND role='user'
        AND COALESCE(usage->>'voiceApprovalFor','')<>$4
        AND COALESCE(usage->>'agataSuperseded','false')<>'true'
        AND COALESCE(usage->>'planAcknowledgementFor','')<>$4 LIMIT 1`, [user, conversation, row.sequence, message]);
      if (later.rowCount) throw new ChatError("PLAN_STALE");
      // Keep the session row locked through plan mutation: corrections/stop cannot
      // race between an out-of-transaction readback check and authorization.
      if (authorize) approvalText = await authorize(c, checked);
      if (row.action.status !== "confirmed") {
        const result = await apply(checked);
        row.action = { ...checked, intake: row.action.intake, warnings: row.action.warnings,
          ...(row.action.voiceTransport === "agata" ? {voiceTransport:"agata"} : {}), status: "confirmed", result };
        await c.query("UPDATE chat_messages SET action=$3::jsonb,updated_at=now() WHERE user_id=$1 AND id=$2",
          [user, message, JSON.stringify(row.action)]);
        if (approvalText !== undefined) {
          // One confirmation transcript per card, inside the same owner lock/transaction.
          // No assistant/model generation and no dialer invocation here.
          const sequence = (await c.query(`SELECT next_sequence FROM chat_conversations
            WHERE id=$1 AND user_id=$2 FOR UPDATE`, [conversation, user])).rows[0].next_sequence;
          await c.query(`INSERT INTO chat_messages
            (id,user_id,conversation_id,sequence,client_request_id,input_hash,role,text,status,attachment_ids,usage)
            VALUES ($1,$2,$3,$4,$5,$6,'user',$7,'complete','[]'::jsonb,$8::jsonb)`,
          [randomUUID(), user, conversation, sequence, `voice-approval:${message}`,
            hash([message, approvalText]), approvalText, JSON.stringify({ voiceApprovalFor: message })]);
          await c.query(`UPDATE chat_conversations SET next_sequence=next_sequence+1,updated_at=now()
            WHERE id=$1 AND user_id=$2`, [conversation, user]);
        }
      }
      return camel(row) as Message;
    });
  }
  async attachment(user: string, id: string): Promise<Attachment> {
    const r = await this.pool.query("SELECT * FROM chat_attachments WHERE id=$1 AND user_id=$2", [id, user]);
    if (!r.rowCount) throw new ChatError("NOT_FOUND", 404);
    return camel(r.rows[0]);
  }
  async attachmentIntent(user: string, request: string, a: Omit<Attachment, "id" | "status">) {
    return this.transaction(async c => {
      await c.query("SELECT pg_advisory_xact_lock(hashtextextended($1,92731))", [user]);
      const existing = await c.query("SELECT * FROM chat_attachments WHERE user_id=$1 AND client_request_id=$2 FOR UPDATE", [user, request]);
      if (existing.rowCount) {
        const row = camel(existing.rows[0]);
        if (row.inputHash !== a.inputHash) throw new ChatError("IDEMPOTENCY_CONFLICT");
        return { attachment: row as Attachment, created: false };
      }
      const quota = await c.query("SELECT count(*)::int AS n,COALESCE(sum(size),0)::bigint AS bytes FROM chat_attachments WHERE user_id=$1 AND status<>'document_deleted'", [user]);
      if (quota.rows[0].n >= 200 || Number(quota.rows[0].bytes) + a.size > 100 * 1024 * 1024)
        throw new ChatError("ATTACHMENT_QUOTA", 429);
      const r = await c.query(`INSERT INTO chat_attachments
        (id,user_id,client_request_id,input_hash,name,mime_type,size,storage_key,status)
        VALUES ($1,$2,$3,$4,$5,$6,$7,$8,'uploading') RETURNING *`,
        [randomUUID(), user, request, a.inputHash, a.name, a.mimeType, a.size, a.storageKey]);
      return { attachment: camel(r.rows[0]) as Attachment, created: true };
    });
  }
  async attachmentStatus(user: string, id: string, status: string) {
    await this.pool.query("UPDATE chat_attachments SET status=$3 WHERE user_id=$1 AND id=$2", [user, id, status]);
  }
}
