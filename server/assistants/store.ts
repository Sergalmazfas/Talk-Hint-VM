import { randomUUID, createHash } from "node:crypto";
import type { Pool, PoolClient } from "pg";
import type { ChatPlanAction } from "../chat/plans";
import type { ChatRoundMeter } from "../chat/roundMeter";
import { validRoundQuote, meteredUsageMicro } from "../chat/roundMeter";
import { modelEstimate } from "../chat/voiceMonthly";
import { safeModelFailure } from "../chat/modelFailure";
import { ChatError } from "../chat/contracts";
import { stableCaseText } from "./catalog";
import { CallPlanStore } from "../callPlans/store";
import { isChatVoiceOwner } from "../chat/voiceAccess";
import type { TableWork } from "./tables";
import type { MemoryAction } from "../chat/memory/contracts";

export type CaseState = "accepted" | "running" | "waiting_jobs" | "needs_input" | "ready" | "failed" | "cancelled";
export type CaseRecord = {
  id: string; user: string; conversation: string; session: string; request: string;
  generation: number; state: CaseState; text: string; updatedAt: number; deliveries: Record<string, string>;
  requests?: string[];
  questionsAsked?: number;
  assistant?: "katya_card" | "hint_prep" | "tables" | "documents" | "maps" | "memory" | "web";
  tableWork?: TableWork;
  evidence?: Record<string, unknown>;
  sourceSequence?: number;
  sourceAttachmentIds?: string[];
};
const decode = (row: any): CaseRecord => ({ ...row.usage.assistantCase, id: row.id });
/** Durable chat-scoped work/outbox in existing JSONB, NOT workbook jobs or new DDL.
 * Row status stays complete so ordinary ChatRepository leases cannot steal it.
 */
export class AssistantStore {
  constructor(readonly pool: Pool) {}
  async authorized(user: string, conversation: string, session: string) {
    if (session === `chat:${conversation}`) {
      const row = (await this.pool.query(`SELECT u.email FROM users u
        JOIN chat_conversations c ON c.user_id=u.id WHERE u.id=$1 AND c.id=$2`,
      [user, conversation])).rows[0];
      return !!row && isChatVoiceOwner(row.email);
    }
    const row = (await this.pool.query(`SELECT u.email FROM users u
      JOIN chat_agata_sessions s ON s.user_id=u.id
      JOIN chat_conversations c ON c.id=s.conversation_id AND c.user_id=u.id
       WHERE u.id=$1 AND c.id=$2 AND s.id=$3 AND s.agent_id IS NOT NULL`,
    [user, conversation, session])).rows[0];
    return !!row && isChatVoiceOwner(row.email);
  }
  async cancelQueuedForSession(user: string, conversation: string, session: string): Promise<number> {
    const r = await this.pool.query(`UPDATE chat_messages SET lease_until=NULL,updated_at=now(),
      usage=jsonb_set(usage,'{assistantCase,state}','"cancelled"')
      WHERE user_id=$1 AND conversation_id=$2
      AND usage->'assistantCase'->>'session'=$3
      AND usage->'assistantCase'->>'state'='accepted' RETURNING id`,
    [user, conversation, session]);
    return r.rowCount ?? 0;
  }
  async assign(task: CaseRecord, assistant: NonNullable<CaseRecord["assistant"]>) {
    const r = await this.pool.query(`UPDATE chat_messages SET
      usage=jsonb_set(usage,'{assistantCase,assistant}',to_jsonb($4::text))
      WHERE id=$1 AND user_id=$2 AND (usage->'assistantCase'->>'generation')::int=$3
      AND usage->'assistantCase'->>'state'='running' RETURNING id`,
    [task.id, task.user, task.generation, assistant]);
    if (!r.rowCount) throw Error("CASE_SUPERSEDED");
    task.assistant = assistant;
  }
  async waitTables(task: CaseRecord, work: TableWork) {
    const r = await this.pool.query(`UPDATE chat_messages SET lease_until=NULL,updated_at=now(),
      usage=jsonb_set(jsonb_set(usage,'{assistantCase,tableWork}',$4::jsonb),'{assistantCase,state}','"waiting_jobs"')
      WHERE id=$1 AND user_id=$2 AND (usage->'assistantCase'->>'generation')::int=$3
      AND usage->'assistantCase'->>'state'='running' RETURNING id`,
    [task.id, task.user, task.generation, JSON.stringify(work)]);
    if (!r.rowCount) throw Error("CASE_SUPERSEDED");
  }
  async resumeTables(task: CaseRecord, result: unknown): Promise<CaseRecord | undefined> {
    const work = task.tableWork;
    if (!work?.pending) return;
    const completed: any = result;
    const exported = completed?.kind === "export" && completed?.status === "complete" && completed?.result?.downloadUrl;
    const exportFile = exported ? [{
      id: String(completed.jobId || completed.id || task.id),
      name: "table-export.xlsx",
      mimeType: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
      size: 0,
      status: "ready",
      downloadUrl: String(exported),
    }] : undefined;
    const next = { ...work, pending: undefined,
      proof: work.proof && exported ? `${work.proof}\n[Скачать XLSX](${exported})` : work.proof,
      input: [...work.input,
      { type: "function_call_output", call_id: work.pending.callId, output: JSON.stringify(result) }] };
    const r = await this.pool.query(`UPDATE chat_messages SET updated_at=now(),
      usage=jsonb_set(jsonb_set(usage,'{assistantCase,tableWork}',$4::jsonb),'{assistantCase,state}','"accepted"')
        || CASE WHEN $5::jsonb IS NULL THEN '{}'::jsonb ELSE jsonb_build_object('exportFiles', $5::jsonb) END
      WHERE id=$1 AND user_id=$2 AND (usage->'assistantCase'->>'generation')::int=$3
      AND usage->'assistantCase'->>'state'='waiting_jobs' RETURNING *`,
    [task.id, task.user, task.generation, JSON.stringify(next), exportFile ? JSON.stringify(exportFile) : null]);
    return r.rows[0] ? decode(r.rows[0]) : undefined;
  }
  async failWaitingTables(task: CaseRecord, code: string) {
    const safe = /^[A-Z_]{1,80}$/.test(code) ? code : "TABLE_JOB_FAILED";
    await this.pool.query(`UPDATE chat_messages SET text=$4,lease_until=NULL,updated_at=now(),
      usage=jsonb_set(jsonb_set(usage,'{assistantCase,state}','"failed"'),'{assistantCase,deliveries}','{}')
      WHERE id=$1 AND user_id=$2 AND (usage->'assistantCase'->>'generation')::int=$3
      AND usage->'assistantCase'->>'state'='waiting_jobs'`,
    [task.id, task.user, task.generation, `Файловое задание не выполнено (${safe}). Автоматического повтора нет.`]);
  }
  private async tx<T>(fn: (db: PoolClient) => Promise<T>) {
    const db = await this.pool.connect();
    try { await db.query("BEGIN"); const r = await fn(db); await db.query("COMMIT"); return r; }
    catch (e) { await db.query("ROLLBACK"); throw e; } finally { db.release(); }
  }
  async accept(user: string, conversation: string, session: string, request: string, text: string,
    sourceSequence?: number, sourceAttachmentIds?: string[], directAssistant?: CaseRecord["assistant"]) {
    stableCaseText(text);
    const attIds = Array.from(new Set((sourceAttachmentIds ?? []).filter(Boolean)));
    return this.tx(async db => {
      const conv = (await db.query("SELECT next_sequence FROM chat_conversations WHERE id=$1 AND user_id=$2 FOR UPDATE",
        [conversation, user])).rows[0];
      if (!conv) throw new ChatError("NOT_FOUND", 404);
      const old = (await db.query(`SELECT * FROM chat_messages WHERE user_id=$1 AND conversation_id=$2
        AND role='assistant' AND (client_request_id=$3 OR usage->'assistantCase'->'requests' ? $4)`,
      [user, conversation, `assistant-case:${request}`, request])).rows[0];
      if (old) {
        return decode(old);
      }
      // Deduplicate: while a background task for the same assistant is already active
      // in this conversation, reuse it instead of spawning duplicate parallel cases.
      if (directAssistant) {
        const sameAssistantActive = (await db.query(`SELECT * FROM chat_messages WHERE user_id=$1 AND conversation_id=$2
          AND usage->'assistantCase'->>'state' IN ('accepted','running','waiting_jobs')
          AND usage->'assistantCase'->>'assistant'=$3
          ORDER BY sequence DESC LIMIT 1`,
        [user, conversation, directAssistant])).rows[0];
        if (sameAssistantActive) return decode(sameAssistantActive);
      }
      // One attachment -> one active case (prevent duplicate parallel cases for the same file).
      if (attIds.length) {
        const activeDup = (await db.query(`SELECT * FROM chat_messages WHERE user_id=$1 AND conversation_id=$2
          AND usage->'assistantCase'->>'state' IN ('accepted','running','waiting_jobs')
          AND COALESCE(usage->'assistantCase'->'sourceAttachmentIds','[]'::jsonb) ?| $3::text[]
          ORDER BY sequence DESC LIMIT 1`,
        [user, conversation, attIds])).rows[0];
        if (activeDup) return decode(activeDup);
      }
      const prior = (await db.query(`SELECT * FROM chat_messages WHERE user_id=$1 AND conversation_id=$2
        AND usage->'assistantCase'->>'state'='needs_input' ORDER BY sequence DESC LIMIT 1 FOR UPDATE`,
      [user, conversation])).rows[0];
      if (prior) {
        const task = decode(prior);
        let compatible = !directAssistant || !task.assistant || task.assistant === directAssistant;
        if (attIds.length && task.assistant) {
          const attRows = (await db.query(`SELECT mime_type, name FROM chat_attachments WHERE user_id=$1 AND id = ANY($2::text[])`,
            [user, attIds])).rows as Array<{ mime_type: string; name: string }>;
          const hasSpreadsheet = attRows.some(a =>
            ["application/vnd.openxmlformats-officedocument.spreadsheetml.sheet", "application/vnd.ms-excel", "text/csv"].includes(a.mime_type)
            || /\.(?:xlsx|xls|csv)$/i.test(a.name || ""));
          const hasNonTable = attRows.some(a =>
            !["application/vnd.openxmlformats-officedocument.spreadsheetml.sheet", "application/vnd.ms-excel", "text/csv"].includes(a.mime_type)
            && !/\.(?:xlsx|xls|csv)$/i.test(a.name || ""));
          // Never mix a newly attached file into an open case of a different type.
          if (task.assistant === "tables" && hasNonTable && !hasSpreadsheet) compatible = false;
          else if (task.assistant === "documents" && hasSpreadsheet && !hasNonTable) compatible = false;
          else if (!["tables", "documents"].includes(task.assistant)) compatible = false;
        }
        if (compatible) {
          if ((task.requests?.length ?? 0) >= 32) throw Error("CASE_TOO_MANY_UPDATES");
          task.requests = [...(task.requests ?? [task.request]), request];
          task.generation++; task.state = "accepted"; task.text = text;
          task.updatedAt = Date.now(); task.deliveries = {}; task.session = session; task.evidence ??= {};
          if (directAssistant) { task.assistant = directAssistant; task.evidence.directDispatch = true; }
          task.sourceSequence = sourceSequence;
          if (attIds.length) task.sourceAttachmentIds = Array.from(new Set([...(task.sourceAttachmentIds ?? []), ...attIds]));
          await db.query(`UPDATE chat_messages SET usage=jsonb_set(usage,'{assistantCase}',$2::jsonb),
            action=NULL,text='Продолжаю подготовку поручения.',updated_at=now() WHERE id=$1`,
          [task.id, JSON.stringify(task)]);
          return task;
        }
      }
      const id = randomUUID(), task: CaseRecord = { id, user, conversation, session, request,
        generation: 1, state: "accepted", text, updatedAt: Date.now(), deliveries: {}, requests: [request],
        ...(directAssistant ? { assistant: directAssistant } : {}),
        evidence: directAssistant ? { directDispatch: true } : {}, sourceSequence,
        ...(attIds.length ? { sourceAttachmentIds: attIds } : {}) };
      await db.query(`INSERT INTO chat_messages
        (id,user_id,conversation_id,sequence,client_request_id,input_hash,role,text,status,attachment_ids,usage)
        VALUES($1,$2,$3,$4,$5,$6,'assistant',$7,'complete','[]',$8)`,
      [id, user, conversation, conv.next_sequence, `assistant-case:${request}`,
        createHash("sha256").update(text).digest("hex"), "Занимаюсь подготовкой поручения.",
        JSON.stringify({ assistantCase: task })]);
      await db.query("UPDATE chat_conversations SET next_sequence=next_sequence+1,updated_at=now() WHERE id=$1 AND user_id=$2", [conversation, user]);
      return task;
    });
  }
  async get(user: string, conversation: string, id?: string): Promise<CaseRecord | undefined> {
    const r = await this.pool.query(`SELECT * FROM chat_messages WHERE user_id=$1 AND conversation_id=$2
      AND usage ? 'assistantCase' AND ($3::text IS NULL OR id=$3) ORDER BY sequence DESC LIMIT 1`, [user, conversation, id ?? null]);
    return r.rows[0] ? decode(r.rows[0]) : undefined;
  }
  async claim(task: CaseRecord) {
    const r = await this.pool.query(`UPDATE chat_messages SET usage=jsonb_set(usage,'{assistantCase,state}','"running"'),
      lease_until=now()+interval '100 seconds',updated_at=now()
      WHERE id=$1 AND user_id=$2 AND usage->'assistantCase'->>'state'='accepted'
      AND (usage->'assistantCase'->>'generation')::int=$3 RETURNING *`, [task.id, task.user, task.generation]);
    return !!r.rowCount;
  }
  async finish(task: CaseRecord, text: string, action?: ChatPlanAction, failed = false, terminal = false, memoryAction?: MemoryAction) {
    if (memoryAction && (task.assistant !== "memory" || action)) throw Error("ASSISTANT_SCOPE_REJECTED");
    if (task.assistant === "tables" && action) throw Error("ASSISTANT_SCOPE_REJECTED");
    const executor = task.assistant === "hint_prep" ? "hint" : "secretary";
    if (action && action.plan.executor !== executor) throw Error("ASSISTANT_SCOPE_REJECTED");
    return this.tx(async db => {
    const current = await db.query(`SELECT id FROM chat_messages WHERE id=$1 AND user_id=$2
      AND (usage->'assistantCase'->>'generation')::int=$3 AND usage->'assistantCase'->>'state'='running' FOR UPDATE`,
    [task.id, task.user, task.generation]);
    if (!current.rowCount) return false;
    if (action?.plan.executor === "hint") {
      if (!action.plan.targetPhone) throw Error("HINT_TARGET_REQUIRED");
      const saved = await new CallPlanStore(this.pool).saveInTransaction(task.user,
        `assistant:${task.id}:${task.generation}`, action.plan, db);
      action = { ...action, result: { id: saved.id, status: saved.status,
        expiresAt: new Date(saved.expiresAt).toISOString() } };
    }
    const r = await db.query(`UPDATE chat_messages SET text=$4,action=$5,lease_until=NULL,updated_at=now(),
      usage=jsonb_set(jsonb_set(jsonb_set(usage,'{assistantCase,state}',to_jsonb($6::text)),
        '{assistantCase,deliveries}','{}'),'{assistantCase,questionsAsked}',
        to_jsonb(COALESCE((usage->'assistantCase'->>'questionsAsked')::int,0)+$7::int))
        || CASE WHEN $8::jsonb IS NULL THEN '{}'::jsonb ELSE jsonb_build_object('memoryAction',$8::jsonb) END
      WHERE id=$1 AND user_id=$2 AND (usage->'assistantCase'->>'generation')::int=$3
      AND usage->'assistantCase'->>'state'='running' RETURNING id`,
    [task.id, task.user, task.generation, text, action ? JSON.stringify(action) : null, failed ? "failed" : action || terminal ? "ready" : "needs_input",
       action || failed ? 0 : Math.min(3, (text.match(/\?/g) ?? []).length), memoryAction ? JSON.stringify(memoryAction) : null]);
    return !!r.rowCount;
    });
  }
  async cancel(task: CaseRecord) {
    await this.tx(async db => {
    const current = (await db.query(`SELECT action FROM chat_messages WHERE id=$1 AND user_id=$2
      AND (usage->'assistantCase'->>'generation')::int=$3 FOR UPDATE`,
    [task.id, task.user, task.generation])).rows[0];
    if (!current) return;
    if (current.action?.plan?.executor === "hint" && current.action.result?.id)
      await db.query(`UPDATE hint_call_plans SET status='superseded'
        WHERE id=$1 AND user_id=$2 AND plan_hash=$3 AND status='pending'`,
      [current.action.result.id, task.user, current.action.planHash]);
    await db.query(`UPDATE chat_messages SET action=NULL,
      text='Подготовка отменена. Уже запущенные звонки не изменены.',lease_until=NULL,updated_at=now(),
      usage=jsonb_set(jsonb_set(jsonb_set(usage,'{assistantCase,state}','"cancelled"'),
        '{assistantCase,generation}',to_jsonb($3::int+1)),'{assistantCase,deliveries}','{}')
      WHERE id=$1 AND user_id=$2 AND (usage->'assistantCase'->>'generation')::int=$3`,
    [task.id, task.user, task.generation]);
    });
  }
  async recover() {
    // Queued work is safe to claim. An expired in-flight model is NOT recharged:
    // receipt/action outcome could be unknown. Surface failure, no blind retry.
    await this.pool.query(`UPDATE chat_messages SET text='Подготовка прервалась. Результат не подтверждён; повтор не запускался.',
      action=NULL,lease_until=NULL,updated_at=now(),
      usage=jsonb_set(usage,'{assistantCase,state}','"failed"')
      WHERE usage->'assistantCase'->>'state'='running' AND lease_until<now()`);
    return (await this.pool.query(`SELECT * FROM chat_messages
      WHERE usage->'assistantCase'->>'state' IN ('accepted','waiting_jobs') ORDER BY created_at LIMIT 10`)).rows.map(decode);
  }
  async delivery(user: string, conversation: string, session: string) {
    // Claim before send: an ambiguous voice delivery is never replayed blindly.
    return this.tx(async db => {
      const row = (await db.query(`SELECT * FROM chat_messages WHERE user_id=$1 AND conversation_id=$2
        AND usage->'assistantCase'->>'state' IN ('ready','needs_input','failed','cancelled')
        AND COALESCE(usage->'assistantCase'->'deliveries','{}')='{}'::jsonb
        ORDER BY sequence LIMIT 1 FOR UPDATE SKIP LOCKED`, [user, conversation])).rows[0];
      if (!row) return;
      await db.query(`UPDATE chat_messages SET usage=jsonb_set(usage,ARRAY['assistantCase','deliveries',$2],'"attempted"')
        WHERE id=$1`, [row.id, session]);
      return { task: decode(row), text: row.text as string, action: row.action as ChatPlanAction | undefined };
    });
  }
  async delivered(task: CaseRecord, session: string) {
    await this.pool.query(`UPDATE chat_messages SET usage=jsonb_set(usage,ARRAY['assistantCase','deliveries',$2],'"context_acked"')
      WHERE id=$1 AND user_id=$3`, [task.id, session, task.user]);
  }
  async sentUnverified(task: CaseRecord, session: string) {
    await this.pool.query(`UPDATE chat_messages SET usage=jsonb_set(usage,ARRAY['assistantCase','deliveries',$2],'"sent_unverified"')
      WHERE id=$1 AND user_id=$3 AND conversation_id=$4
        AND usage->'assistantCase'->'deliveries'->>$2='attempted'`,
      [task.id, session, task.user, task.conversation]);
  }
  async extendTableLease(task: CaseRecord) {
    await this.pool.query(`UPDATE chat_messages SET lease_until=now()+interval '240 seconds' WHERE id=$1 AND user_id=$2
      AND (usage->'assistantCase'->>'generation')::int=$3 AND usage->'assistantCase'->>'state'='running'`,
    [task.id, task.user, task.generation]);
  }
  async attachTableFiles(task: CaseRecord, ids: string[]) {
    const r = await this.pool.query(`UPDATE chat_messages SET attachment_ids=$4::jsonb,updated_at=now()
      WHERE id=$1 AND user_id=$2 AND (usage->'assistantCase'->>'generation')::int=$3
      AND usage->'assistantCase'->>'state'='running' RETURNING id`, [task.id, task.user, task.generation, JSON.stringify(ids)]);
    if (!r.rowCount) throw Error("CASE_SUPERSEDED");
  }
  async containerCharge(task: CaseRecord, state: "attempt" | "created" | "rejected" | "unknown", containerId?: string) {
    const key = `${task.id}:${task.generation}`;
    const r = await this.charge(task, "tableContainers", key, { state, containerId,
      microUsd: state === "rejected" ? 0 : 30000, tariff: "OpenAI1GiB/20minUSD0.03", estimated: true }, state === "attempt");
    if (!r.rowCount) throw Error("PYTHON_LEDGER_OR_REPEAT_REJECTED");
  }
  async mapsCharge(task: CaseRecord, key: string, microUsd: number, state: "attempt" | "reported" | "unknown") {
    if (![5000, 35000].includes(microUsd) || !key.startsWith(`${task.id}:${task.generation}:`)) throw Error("MAPS_UNPRICED_REQUEST");
    const r = await this.charge(task, "mapRequests", key, { state, microUsd, estimated: true,
      tariff: "Google public list2026-12-07 Routes EssentialsUSD5/1000; TextSearch EnterpriseUSD35/1000; not invoice" }, state === "attempt");
    if (!r.rowCount) throw Error("MAPS_LEDGER_OR_REPEAT_REJECTED");
  }
  async pythonFailure(task: CaseRecord, details: { status?: number; code?: string; param?: string; requestId?: string; errorClass?: string; stage?: string; reason?: string }) {
    await this.pool.query(`UPDATE chat_messages SET usage=jsonb_set(usage,'{assistantCase,pythonFailure}',$4::jsonb)
      WHERE id=$1 AND user_id=$2 AND (usage->'assistantCase'->>'generation')::int=$3`,
    [task.id, task.user, task.generation, JSON.stringify(details)]);
  }
  async webCharge(task: CaseRecord, state: "attempt" | "reported" | "unknown", calls?: number) {
    if (state === "reported" && (!Number.isInteger(calls) || calls! < 0 || calls! > 100)) throw Error("WEB_UNPRICED_CALLS");
    const key = `${task.id}:${task.generation}`;
    const r = await this.charge(task, "webRequests", key, { state, calls: state === "reported" ? calls : null,
        microUsd: state === "reported" ? calls! * 10000 : 40000,
        ...(state === "reported" && calls! > 4 ? { exceededMaxCalls: true } : {}),
        tariff: "OpenAI web_search USD10/1000 calls; content tokens in model usage; checked2026-12-07",
        estimated: true, maxCalls: 4 }, state === "attempt");
    if (!r.rowCount) throw Error("WEB_LEDGER_OR_REPEAT_REJECTED");
  }
  /** Text expenses stay in the real case row, never a fictional voice session.
   * Both real voice fronts retain their existing session/voiceMonthly ledger. */
  private ledger(task: CaseRecord) {
    const text = task.session === `chat:${task.conversation}`;
    return {
      table: text ? "chat_messages" : "chat_agata_sessions", id: text ? task.id : task.session,
      base: text ? "COALESCE(usage#>'{assistantCase,evidence}','{}'::jsonb)" : "COALESCE(evidence,'{}'::jsonb)",
      set: (value: string) => text ? `usage=jsonb_set(usage,'{assistantCase,evidence}',${value})` : `evidence=${value}`,
    };
  }
  private charge(task: CaseRecord, field: "tableContainers" | "mapRequests" | "webRequests",
    key: string, value: unknown, first: boolean) {
    const l = this.ledger(task), entries = `COALESCE((${l.base})->'${field}','{}')`;
    return this.pool.query(`UPDATE ${l.table} SET ${l.set(`jsonb_set(${l.base},'{${field}}',
      ${entries}||jsonb_build_object($3::text,$4::jsonb))`)}
      WHERE id=$1 AND user_id=$2 AND conversation_id=$5
      ${first ? "AND NOT" : "AND"} (${entries} ? $3) RETURNING id`,
    [l.id, task.user, key, JSON.stringify(value), task.conversation]);
  }
  meter(task: CaseRecord): ChatRoundMeter {
    return {
      reserve: async quote => {
        if (!validRoundQuote(quote)) throw Error("ASSISTANT_UNPRICED_ROUND");
        const id = randomUUID();
        const l = this.ledger(task);
        const r = await this.pool.query(`UPDATE ${l.table} SET ${l.set(`jsonb_set(${l.base},'{modelRounds}',
          COALESCE((${l.base})->'modelRounds','{}')||jsonb_build_object($3::text,$4::jsonb))`)}
          WHERE id=$1 AND user_id=$2 AND conversation_id=$5 RETURNING id`,
        [l.id, task.user, id, JSON.stringify({ ...quote, state: "pending", caseId: task.id }), task.conversation]);
        if (!r.rowCount) throw Error("ASSISTANT_LEDGER_UNAVAILABLE");
        return id;
      },
      settle: async (id, receipt) => {
        await this.tx(async db => {
          const l = this.ledger(task);
          const row = (await db.query(`SELECT ${l.base} AS evidence FROM ${l.table}
            WHERE id=$1 AND user_id=$2 AND conversation_id=$3 FOR UPDATE`,
            [l.id, task.user, task.conversation])).rows[0];
          const old = row?.evidence?.modelRounds?.[id];
          if (!old) throw Error("ASSISTANT_LEDGER_UNAVAILABLE");
          if (old.state === "reported") return;
          const micro = meteredUsageMicro(receipt?.usage);
          await db.query(`UPDATE ${l.table} SET ${l.set(`jsonb_set(${l.base},ARRAY['modelRounds',$2],$3::jsonb)`)}
            WHERE id=$1`, [l.id, id, JSON.stringify({ ...old, state: micro === null ? "usage_unavailable" : "reported",
              committedMicro: micro ?? modelEstimate(old), usage: receipt?.usage,
              requestId: /^req_[A-Za-z0-9_-]{1,160}$/.test(receipt?.requestId ?? "") ? receipt!.requestId : undefined,
              responseState: ["completed", "failed", "incomplete", "unknown", "cancelled"].includes(receipt?.responseState ?? "")
                ? receipt!.responseState : undefined,
              failure: safeModelFailure(receipt?.failure) })]);
        });
      },
    };
  }
}
