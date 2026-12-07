import { randomUUID, createHash } from "node:crypto";
import type { Pool, PoolClient } from "pg";
import { validateBook, tableError, type Workbook, type StoredBook, type Change } from "./contracts";
import { applyChange } from "./mutations";

export type Source = { conversationId: string; messageId: string; mode: "chat" | "agata" | "api" };
export function digest(value: unknown): string {
  const canonical = (v: any): any => Array.isArray(v) ? v.map(canonical) : v && typeof v === "object"
    ? Object.fromEntries(Object.keys(v).sort().map(k => [k, canonical(v[k])])) : v;
  return createHash("sha256").update(JSON.stringify(canonical(value))).digest("hex");
}
export class TableStore {
  constructor(public pool: Pool) {}
  async ownConversation(db: Pool | PoolClient, user: string, conversation: string) {
    if (!(await db.query("SELECT id FROM chat_conversations WHERE id=$1 AND user_id=$2", [conversation, user])).rowCount)
      tableError("NOT_FOUND", 404);
  }
  async get(user: string, id: string, db?: Pool | PoolClient, lock = false): Promise<StoredBook> {
    if (!db) {
      const client = await this.pool.connect();
      try {
        await client.query("BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY");
        const b = await this.get(user, id, client);
        await client.query("COMMIT"); return b;
      } catch (e) { await client.query("ROLLBACK").catch(() => {}); throw e; }
      finally { client.release(); }
    }
    const r = (await db.query(`SELECT * FROM user_workbooks WHERE id=$1 AND user_id=$2${lock ? " FOR UPDATE" : ""}`, [id, user])).rows[0];
    if (!r) tableError("NOT_FOUND", 404);
    if (r.purged) tableError("TABLE_PURGED", 410);
    const sheets = (await db.query("SELECT * FROM user_workbook_sheets WHERE workbook_id=$1 AND user_id=$2 ORDER BY position", [id, user])).rows;
    const cols = (await db.query("SELECT * FROM user_workbook_columns WHERE workbook_id=$1 AND user_id=$2 ORDER BY position", [id, user])).rows;
    const rows = (await db.query("SELECT * FROM user_workbook_rows WHERE workbook_id=$1 AND user_id=$2 ORDER BY position", [id, user])).rows;
    const rules = (await db.query("SELECT definition FROM user_workbook_rules WHERE workbook_id=$1 AND user_id=$2", [id, user])).rows[0]?.definition;
    return { id, revision: r.revision, name: r.name, scope: r.scope, hidden: r.hidden, purged: r.purged,
      warnings: r.warnings, rules, sheets: sheets.map(s => ({ id: s.id, name: s.name, imported: s.imported,
        columns: cols.filter(c => c.sheet_id === s.id).map(c => c.definition),
        rows: rows.filter(row => row.sheet_id === s.id).map(row => row.data) })) };
  }
  async list(user: string, search = "", offset = 0, hidden = false) {
    if (search.length > 160 || !Number.isSafeInteger(offset) || offset < 0) tableError("TABLE_INVALID_QUERY");
    const r = await this.pool.query(`SELECT id,name,scope,revision,hidden,created_at,updated_at FROM user_workbooks
      WHERE user_id=$1 AND hidden=$2 AND purged=false AND position(lower($3) in lower(name))>0
      ORDER BY updated_at DESC,id LIMIT 31 OFFSET $4`, [user, hidden, search, offset]);
    return { books: r.rows.slice(0, 30).map(b => ({ ...b, downloadUrl: `/api/chat-v1/tables/${b.id}/export` })),
      more: r.rows.length > 30, nextOffset: r.rows.length > 30 ? offset + 30 : null };
  }
  async history(user: string, id: string, offset = 0) {
    await this.get(user, id);
    return (await this.pool.query(`SELECT id,revision,source,undone_by,created_at FROM user_workbook_changes
      WHERE workbook_id=$1 AND user_id=$2 ORDER BY revision DESC LIMIT 30 OFFSET $3`, [id, user, offset])).rows;
  }
  private async persist(db: PoolClient, user: string, id: string, b: Workbook & { hidden: boolean; purged: boolean }, replace = true) {
    await db.query(`UPDATE user_workbooks SET name=$3,scope=$4,hidden=$5,purged=$6,warnings=$7,updated_at=now()
      WHERE id=$1 AND user_id=$2`, [id, user, b.name, b.scope, b.hidden, b.purged, JSON.stringify(b.warnings)]);
    // Only materialized current state is replaced. The immutable audit snapshots are retained.
    if (replace) for (const table of ["user_workbook_rows", "user_workbook_columns", "user_workbook_sheets", "user_workbook_rules"])
      await db.query(`DELETE FROM ${table} WHERE workbook_id=$1 AND user_id=$2`, [id, user]);
    if (b.purged) return;
    await db.query(`INSERT INTO user_workbook_rules(workbook_id,user_id,definition) VALUES($1,$2,$3)`,
      [id, user, JSON.stringify(b.rules)]);
    await db.query(`INSERT INTO user_workbook_sheets(workbook_id,user_id,id,position,name,imported)
      SELECT $1,$2,x.id,x.position,x.name,x.imported FROM jsonb_to_recordset($3::jsonb)
      AS x(id text,position int,name text,imported boolean)`, [id, user, JSON.stringify(b.sheets.map((s, i) =>
      ({ id: s.id, position: i, name: s.name, imported: s.imported ?? false })))]);
    await db.query(`INSERT INTO user_workbook_columns(workbook_id,user_id,sheet_id,id,position,definition)
      SELECT $1,$2,x.sheet_id,x.id,x.position,x.definition FROM jsonb_to_recordset($3::jsonb)
      AS x(sheet_id text,id text,position int,definition jsonb)`, [id, user, JSON.stringify(b.sheets.flatMap(s =>
      s.columns.map((c, i) => ({ sheet_id: s.id, id: c.id, position: i, definition: c }))))]);
    // Bounded batches avoid a huge parameter packet for the maximum 50k rows.
    for (const s of b.sheets) for (let start = 0; start < s.rows.length; start += 1000) {
      await db.query(`INSERT INTO user_workbook_rows(workbook_id,user_id,sheet_id,id,position,data)
        SELECT $1,$2,$3,x.id,x.position,x.data FROM jsonb_to_recordset($4::jsonb) AS x(id text,position int,data jsonb)`,
      [id, user, s.id, JSON.stringify(s.rows.slice(start, start + 1000).map((r, i) => ({ id: r.id, position: start + i, data: r })))]);
    }
  }
  private async transaction<T>(fn: (db: PoolClient) => Promise<T>): Promise<T> {
    const db = await this.pool.connect();
    try {
      await db.query("BEGIN");
      await db.query("SET LOCAL statement_timeout = '30000ms'");
      const r = await fn(db); await db.query("COMMIT"); return r;
    } catch (e) { await db.query("ROLLBACK").catch(() => {}); throw e; }
    finally { db.release(); }
  }
  private async replay(db: PoolClient, user: string, request: string, hash: string) {
    // Cross-book idempotency is scoped to the user and serialized before checking.
    await db.query("SELECT pg_advisory_xact_lock(hashtextextended($1,0))", [`table:${user}:${request}`]);
    const prior = (await db.query(`SELECT workbook_id,input_hash,revision FROM user_workbook_changes WHERE user_id=$1 AND request_id=$2`,
      [user, request])).rows[0];
    if (prior && prior.input_hash !== hash) tableError("TABLE_REQUEST_CONFLICT", 409);
    return prior ? { id: prior.workbook_id, revision: prior.revision, saved: true, replayed: true } : null;
  }
  async create(user: string, request: string, input: unknown, source: Source) {
    const b = validateBook(input), hash = digest({ create: b, source });
    return this.transaction(async db => {
      await this.ownConversation(db, user, source.conversationId);
      const replay = await this.replay(db, user, request, hash);
      if (replay) return replay;
      const id = randomUUID();
      await db.query("INSERT INTO user_workbooks(id,user_id,name,scope,revision) VALUES($1,$2,$3,$4,1)", [id, user, b.name, b.scope]);
      const after = { ...b, hidden: false, purged: false };
      await this.persist(db, user, id, after, false);
      await db.query(`INSERT INTO user_workbook_changes(id,workbook_id,user_id,request_id,input_hash,revision,source,after)
        VALUES($1,$2,$3,$4,$5,1,$6,$7)`, [randomUUID(), id, user, request, hash,
        JSON.stringify({ ...source, operation: "create" }), JSON.stringify(after)]);
      return { id, revision: 1, saved: true, replayed: false };
    });
  }
  async mutate(user: string, id: string, request: string, revision: number, change: Change, source: Source) {
    const hash = digest({ id, revision, change, source });
    return this.transaction(async db => {
      await this.ownConversation(db, user, source.conversationId);
      const replay = await this.replay(db, user, request, hash);
      if (replay) return replay;
      const before = await this.get(user, id, db, true);
      if (before.revision !== revision) tableError("TABLE_STALE_READ_AGAIN", 409);
      if (change.op === "purge") {
        const last = (await db.query(`SELECT source FROM user_workbook_changes WHERE workbook_id=$1 AND user_id=$2
          ORDER BY revision DESC LIMIT 1`, [id, user])).rows[0];
        if (last?.source?.messageId === source.messageId) tableError("TABLE_FINAL_ERASURE_SEPARATE_MESSAGE_REQUIRED", 403);
      }
      let after: ReturnType<typeof applyChange>;
      let undoTarget: string | null = null;
      if (change.op === "restore_version") {
        const target = (await db.query(`SELECT after FROM user_workbook_changes WHERE id=$1 AND workbook_id=$2 AND user_id=$3`,
          [change.changeId, id, user])).rows[0];
        if (!target?.after) tableError("TABLE_VERSION_NOT_AVAILABLE", 404);
        const { hidden, purged, id: _id, revision: _revision, ...raw } = target.after;
        after = { ...validateBook(raw), hidden, purged };
      } else if (change.op === "undo") {
        // Undo only the latest not-undone change; arbitrary old snapshots would erase later edits.
        const target = (await db.query(`SELECT * FROM user_workbook_changes WHERE workbook_id=$1 AND user_id=$2 AND undone_by IS NULL
          AND source->>'operation' IS DISTINCT FROM 'undo'
          ORDER BY revision DESC LIMIT 1`, [id, user])).rows[0];
        if (!target || change.changeId && change.changeId !== target.id) tableError("TABLE_UNDO_NOT_LATEST", 409);
        if (!target.before) after = { ...before, hidden: true };
        else {
          const { hidden, purged, id: _id, revision: _revision, ...raw } = target.before;
          after = { ...validateBook(raw), hidden, purged };
        }
        undoTarget = target.id;
      } else after = applyChange(before, change);
      const next = revision + 1, changeId = randomUUID();
      await this.persist(db, user, id, after);
      await db.query("UPDATE user_workbooks SET revision=$3 WHERE id=$1 AND user_id=$2", [id, user, next]);
      await db.query(`INSERT INTO user_workbook_changes(id,workbook_id,user_id,request_id,input_hash,revision,source,before,after)
        VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9)`, [changeId, id, user, request, hash, next,
        JSON.stringify({ ...source, operation: change.op }), JSON.stringify(before), JSON.stringify(after)]);
      if (undoTarget) await db.query("UPDATE user_workbook_changes SET undone_by=$3 WHERE id=$1 AND user_id=$2", [undoTarget, user, changeId]);
      if (change.op === "purge") {
        // Explicit final erasure only. Keep metadata, not historical content or queued exports.
        await db.query("UPDATE user_workbook_changes SET before=NULL,after=NULL WHERE workbook_id=$1 AND user_id=$2", [id, user]);
        await db.query(`UPDATE user_workbook_jobs SET status='purged',input=jsonb_build_object('bookId',$1::text),
          result=CASE WHEN result->>'storageKey' IS NOT NULL THEN jsonb_build_object('storageKey',result->>'storageKey') ELSE NULL END
          WHERE user_id=$2 AND (input->>'bookId'=$1 OR result->>'id'=$1)`, [id, user]);
      }
      return { id, revision: next, saved: true, replayed: false, hidden: after.hidden, purged: after.purged };
    });
  }
}
