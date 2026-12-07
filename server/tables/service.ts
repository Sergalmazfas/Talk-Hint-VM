import { randomUUID } from "node:crypto";
import { z } from "zod";
import type { Pool } from "pg";
import { Client } from "@replit/object-storage";
import { ChatError } from "../chat/contracts";
import { TableStore, digest, type Source } from "./store";
import { id, importSchema, changeSchema, querySchema, tableError, XLSX_MIME, TABLE_MIMES, type StoredBook } from "./contracts";
import { queryBook } from "./calculator";
import { fileProcess } from "./fileProcess";
import { TABLE_TOOL_NAMES, TABLE_WRITE_NAMES } from "./tools";
import { tablesEnabled } from "./limits";

type Objects = Pick<Client, "downloadAsBytes" | "uploadFromBytes" | "delete">;
export type TableContext = Source & { userId: string };
const toolId = (context: TableContext, name: string, args: unknown): string => {
  const h = digest({ source: context, name, args });
  return `${h.slice(0, 8)}-${h.slice(8, 12)}-4${h.slice(13, 16)}-8${h.slice(17, 20)}-${h.slice(20, 32)}`;
};
function bookOnly(b: StoredBook) {
  const { id: _id, revision: _rev, hidden: _hidden, purged: _purged, ...book } = b; return book;
}
export class Tables {
  store: TableStore;
  private working = false;
  constructor(readonly pool: Pool, private objects: Objects = new Client(),
    private processFile = fileProcess) { this.store = new TableStore(pool); }
  async available() {
    if (!tablesEnabled()) return false;
    const r = await this.pool.query(`SELECT count(*)::int AS n FROM information_schema.tables
      WHERE table_schema='public' AND table_name=ANY($1)`,
    [["user_workbooks", "user_workbook_sheets", "user_workbook_columns", "user_workbook_rows",
      "user_workbook_rules", "user_workbook_changes", "user_workbook_jobs", "workbook_templates"]]);
    return r.rows[0]?.n === 8;
  }
  async tool(ctx: TableContext, name: string, args: any, signal: AbortSignal) {
    if (!tablesEnabled()) tableError("TABLES_DISABLED", 503);
    const result = await this.execute(ctx, name, args, signal);
    if (JSON.stringify(result).length > 24000) return { error: "TABLE_RESULT_TOO_LARGE",
      note: "No values were truncated and no calculation is claimed here. Narrow sheet/columns/filters/limit; use columns:[] for aggregates. Export XLSX for the full table." };
    return result;
  }
  private async execute(ctx: TableContext, name: string, args: any, signal: AbortSignal) {
    if (!TABLE_TOOL_NAMES.has(name)) tableError("TABLE_UNKNOWN_TOOL");
    signal.throwIfAborted();
    await this.store.ownConversation(this.pool, ctx.userId, ctx.conversationId);
    const quote = z.string().trim().min(1).max(1000);
    if (TABLE_WRITE_NAMES.has(name)) {
      const source = (await this.pool.query("SELECT text FROM chat_messages WHERE id=$1 AND user_id=$2 AND conversation_id=$3 AND role='user'",
        [ctx.messageId, ctx.userId, ctx.conversationId])).rows[0];
      if (!source?.text.includes(quote.parse(args?.instructionQuote))) tableError("TABLE_USER_INSTRUCTION_REQUIRED", 403);
    }
    const user = ctx.userId, source: Source = { conversationId: ctx.conversationId, messageId: ctx.messageId, mode: ctx.mode };
    const request = toolId(ctx, name, args);
    if (name === "list_user_tables") {
      const p = z.object({ search: z.string().max(160).default(""), offset: z.number().int().min(0).default(0), hidden: z.boolean().default(false) }).strict().parse(args);
      return this.store.list(user, p.search, p.offset, p.hidden);
    }
    if (name === "create_user_table") {
      const p = z.object({ workbook: z.unknown(), instructionQuote: quote }).strict().parse(args);
      return this.store.create(user, request, p.workbook, source);
    }
    if (name === "edit_user_table") {
      const p = z.object({ bookId: id, revision: z.number().int().positive(), change: changeSchema, instructionQuote: quote }).strict().parse(args);
      if (p.change.op === "purge" && !/окончательн|навсегда|permanent|irreversib|definitiv|para siempre/i.test(p.instructionQuote))
        tableError("TABLE_FINAL_ERASURE_INSTRUCTION_REQUIRED", 403);
      return this.store.mutate(user, p.bookId, request, p.revision, p.change, source);
    }
    if (name === "query_user_table") {
      const p = z.object({ bookId: id, query: querySchema }).strict().parse(args);
      const b = await this.store.get(user, p.bookId);
      if (b.hidden) tableError("TABLE_HIDDEN", 409);
      return { bookId: b.id, revision: b.revision, ...queryBook(b, p.query) };
    }
    if (name === "table_history") {
      const p = z.object({ bookId: id, offset: z.number().int().min(0).default(0) }).strict().parse(args);
      return { changes: await this.store.history(user, p.bookId, p.offset) };
    }
    if (name === "read_user_table") {
      const p = z.object({ bookId: id, sheetId: id.optional() }).strict().parse(args), b = await this.store.get(user, p.bookId);
      if (p.sheetId && !b.sheets.some(s => s.id === p.sheetId)) tableError("TABLE_SHEET_NOT_FOUND", 404);
      return { ...b, sheets: b.sheets.filter(s => !p.sheetId || s.id === p.sheetId).map(s => ({
        id: s.id, name: s.name, rowCount: s.rows.length, columnCount: s.columns.length,
        ...(p.sheetId ? { columns: s.columns } : {}) })) };
    }
    if (name === "read_table_job") {
      const p = z.object({ jobId: z.string().uuid(), sheetId: id.optional() }).strict().parse(args);
      const j = await this.job(user, p.jobId);
      if (j.kind === "preview" && j.result?.sheets) {
        j.result = { ...j.result, sheets: j.result.sheets.filter((s: any) => !p.sheetId || s.id === p.sheetId).map((s: any) =>
          p.sheetId ? s : { id: s.id, name: s.name, rowCount: s.rowCount, columnCount: s.columns.length, formulaCount: s.formulaCount }) };
      }
      return j;
    }
    if (name === "list_table_templates") {
      z.object({}).strict().parse(args);
      return { templates: (await this.pool.query("SELECT id,profession_id,name,version,definition FROM workbook_templates ORDER BY name LIMIT 50")).rows };
    }
    if (name === "preview_table_import") {
      const p = z.object({ attachmentId: z.string().uuid() }).strict().parse(args);
      await this.attachment(user, p.attachmentId);
      return this.enqueue(user, request, "preview", { ...p, source });
    }
    if (name === "import_user_table") {
      const p = z.object({ import: importSchema, instructionQuote: quote }).strict().parse(args);
      await this.attachment(user, p.import.attachmentId);
      return this.enqueue(user, request, "import", { ...p.import, source });
    }
    if (name === "export_user_table") {
      const p = z.object({ bookId: id, revision: z.number().int().positive() }).strict().parse(args);
      return this.export(user, p.bookId, p.revision, request, source);
    }
    return tableError("TABLE_UNKNOWN_TOOL");
  }
  private async attachment(user: string, id: string) {
    const r = (await this.pool.query("SELECT storage_key,mime_type,status FROM chat_attachments WHERE user_id=$1 AND id=$2", [user, id])).rows[0];
    if (!r || r.status !== "ready") tableError("NOT_FOUND", 404);
    if (!TABLE_MIMES.includes(r.mime_type)) tableError("TABLE_FILE_TYPE");
    return r;
  }
  async export(user: string, id: string, revision: number, request: string, source: Source) {
    const b = await this.store.get(user, id);
    if (b.revision !== revision) tableError("TABLE_STALE_READ_AGAIN", 409);
    if (b.hidden) tableError("TABLE_HIDDEN", 409);
    return this.enqueue(user, request, "export", { bookId: id, revision, book: bookOnly(b), source });
  }
  async enqueue(user: string, request: string, kind: string, input: unknown) {
    const hash = digest({ kind, input });
    const r = await this.pool.query(`INSERT INTO user_workbook_jobs(id,user_id,request_id,input_hash,kind,status,input)
      VALUES($1,$2,$3,$4,$5,'queued',$6) ON CONFLICT(user_id,request_id) DO UPDATE SET request_id=excluded.request_id
      RETURNING id,input_hash,status`, [randomUUID(), user, request, hash, kind, JSON.stringify(input)]);
    if (r.rows[0].input_hash !== hash) tableError("TABLE_REQUEST_CONFLICT", 409);
    void this.work().catch(() => {}); // Failure is persisted by work, never represented as a successful import.
    return { jobId: r.rows[0].id, status: r.rows[0].status, saved: false };
  }
  async job(user: string, id: string) {
    const r = (await this.pool.query(`SELECT id,kind,status,result,error_code,created_at,updated_at
      FROM user_workbook_jobs WHERE user_id=$1 AND id=$2`, [user, id])).rows[0];
    if (!r) tableError("NOT_FOUND", 404);
    if (r.result?.storageKey) { r.result = { ...r.result }; delete r.result.storageKey; }
    return r;
  }
  async download(user: string, jobId: string) {
    const row = (await this.pool.query("SELECT * FROM user_workbook_jobs WHERE id=$1 AND user_id=$2", [jobId, user])).rows[0];
    if (!row || row.kind !== "export" || row.status !== "complete") tableError("TABLE_EXPORT_NOT_READY", 409);
    const book = await this.store.get(user, row.input.bookId);
    if (book.hidden) tableError("TABLE_HIDDEN", 409);
    if (!row.result?.storageKey) tableError("TABLE_EXPORT_EXPIRED", 410);
    const r = await this.objects.downloadAsBytes(row.result.storageKey);
    if (!r.ok) tableError("TABLE_FILE_UNAVAILABLE", 503);
    return { bytes: Buffer.from(r.value[0]), name: row.input.book.name, revision: row.input.revision };
  }
  async work() {
    if (!tablesEnabled()) return;
    if (this.working) return;
    this.working = true;
    try {
      // Temporary generated exports, not user tables/history. Final erase also clears these files.
      const expired = (await this.pool.query(`SELECT id,result->>'storageKey' AS key FROM user_workbook_jobs
        WHERE result->>'storageKey' IS NOT NULL AND (status='purged' OR created_at<now()-interval '24 hours') LIMIT 10`)).rows;
      for (const row of expired) {
        const deleted = await this.objects.delete(row.key);
        if (deleted.ok) await this.pool.query(`UPDATE user_workbook_jobs SET result=result-'storageKey' WHERE id=$1`, [row.id]);
      }
      for (let i = 0; i < 4; i++) {
        // A crashed process is never left "running" forever; retry is idempotent and non-paid.
        const job = (await this.pool.query(`UPDATE user_workbook_jobs SET status='running',lease_until=now()+interval '90 seconds',updated_at=now()
          WHERE id=(SELECT id FROM user_workbook_jobs WHERE status='queued' OR (status='running' AND lease_until<now())
            ORDER BY created_at FOR UPDATE SKIP LOCKED LIMIT 1) RETURNING *`)).rows[0];
        if (!job) break;
        let result: any, failure: string | undefined;
        try {
          const p = job.input, user = job.user_id;
          if (job.kind === "export") {
            const b = await this.store.get(user, p.bookId);
            if (b.hidden) tableError("TABLE_HIDDEN", 409);
            const out = await this.processFile({ op: "export", book: p.book });
            await this.store.get(user, p.bookId); // An explicit erase during calculation must stop this export.
            const key = `talkhint-tables/${digest(user)}/${job.id}.xlsx`;
            const upload = await this.objects.uploadFromBytes(key, Buffer.from(out.base64, "base64"));
            if (!upload.ok) tableError("TABLE_FILE_UNAVAILABLE", 503);
            result = { storageKey: key, revision: p.revision, downloadUrl: `/api/chat-v1/tables/exports/${job.id}/download` };
          } else {
            const a = await this.attachment(user, p.attachmentId);
            const r = await this.objects.downloadAsBytes(a.storage_key);
            if (!r.ok) tableError("TABLE_FILE_UNAVAILABLE", 503);
            const b = await this.processFile({ op: job.kind, base64: Buffer.from(r.value[0]).toString("base64"),
              mime: a.mime_type, name: p.name ?? "Импорт", headers: p.headers ?? {}, columns: p.columns ?? {} });
            result = job.kind === "preview" ? b : await this.store.create(user, job.id, { ...b, scope: p.scope }, p.source);
          }
        } catch (e: any) {
          // Database/commit uncertainty is recovered with the SAME job/create request ID
          // after its lease, never turned into "not saved" followed by a duplicate import.
          if (!(e instanceof ChatError) && typeof e?.code === "string" &&
            /^(?:[0-9A-Z]{5}|ECONNRESET|ECONNREFUSED|ETIMEDOUT|EPIPE)$/.test(e.code)) throw e;
          failure = typeof e?.code === "string" && /^(TABLE_|NOT_FOUND)/.test(e.code) ? e.code
            : e?.name === "ZodError" ? "TABLE_IMPORT_SCHEMA_INVALID" : "TABLE_JOB_FAILED";
        }
        // If this commit fails, leave the lease for safe replay; do not mask the outcome.
        await this.finish(job, result, failure);
      }
    } finally { this.working = false; }
  }
  private async finish(job: any, result?: any, error?: string) {
    const db = await this.pool.connect();
    try {
      await db.query("BEGIN");
      const current = (await db.query("SELECT status FROM user_workbook_jobs WHERE id=$1 FOR UPDATE", [job.id])).rows[0];
      if (current?.status === "purged") {
        // Erase raced an in-flight upload. Keep ONLY its key for the deletion sweep.
        if (result?.storageKey) await db.query(`UPDATE user_workbook_jobs SET result=jsonb_build_object('storageKey',$2::text) WHERE id=$1`,
          [job.id, result.storageKey]);
        await db.query("COMMIT"); return;
      }
      if (job.kind !== "preview") {
        const owner = job.user_id, conversation = job.input.source.conversationId;
        const conv = (await db.query("SELECT next_sequence FROM chat_conversations WHERE id=$1 AND user_id=$2 FOR UPDATE",
          [conversation, owner])).rows[0];
        const existing = (await db.query("SELECT id FROM chat_messages WHERE user_id=$1 AND conversation_id=$2 AND client_request_id=$3",
          [owner, conversation, job.id])).rows[0];
        if (conv && !existing) {
          const text = error ? `Таблица: операция не выполнена (${error}).`
            : job.kind === "import" ? `Записал: таблица «${job.input.name}» импортирована. ID: ${result.id}.`
            : `Таблица готова. [Скачать XLSX](${result.downloadUrl})`;
          const usage = !error && job.kind === "export" && result?.downloadUrl
            ? { exportFiles: [{ id: job.id, name: "table-export.xlsx", mimeType: XLSX_MIME, size: 0, status: "ready", downloadUrl: result.downloadUrl }] }
            : {};
          await db.query(`INSERT INTO chat_messages
            (id,user_id,conversation_id,sequence,client_request_id,input_hash,role,text,status,attachment_ids,usage)
            VALUES($1,$2,$3,$4,$5,$6,'assistant',$7,'complete','[]',$8::jsonb)`,
          [randomUUID(), owner, conversation, conv.next_sequence, job.id, digest(text), text, JSON.stringify(usage)]);
          await db.query("UPDATE chat_conversations SET next_sequence=next_sequence+1,updated_at=now() WHERE id=$1 AND user_id=$2",
            [conversation, owner]);
        }
      }
      await db.query(`UPDATE user_workbook_jobs SET status=$2,result=$3,error_code=$4,lease_until=NULL,updated_at=now() WHERE id=$1`,
        [job.id, error ? "failed" : "complete", result ? JSON.stringify(result) : null, error ?? null]);
      await db.query("COMMIT");
    } catch (e) { await db.query("ROLLBACK").catch(() => {}); throw e; }
    finally { db.release(); }
  }
}
const runtimes = new WeakMap<Pool, Tables>();
export function tableRuntime(pool: Pool) {
  let r = runtimes.get(pool);
  if (!r) {
    r = new Tables(pool); runtimes.set(pool, r);
    const timer = setInterval(() => void r!.work().catch(() => {}), 10_000); timer.unref();
  }
  return r;
}
