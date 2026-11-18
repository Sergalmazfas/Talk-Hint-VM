import { beforeAll, afterAll, describe, expect, it, vi } from "vitest";
import { Pool } from "pg";
import { randomUUID } from "node:crypto";
import express from "express";
import request from "supertest";
import { ChatRepository } from "../chat/repository";
import { ChatService } from "../chat/service";
import { chatRouter } from "../chat/routes";
import { TableStore, type Source } from "./store";
import { Tables } from "./service";
import { example } from "./fixtures";
import { queryBook } from "./calculator";

describe.skipIf(process.env.CHAT_DB_TESTS !== "1")("Tables PostgreSQL + HTTP integration", () => {
  const owner = "__tables_test_" + randomUUID(), other = "__tables_other_" + randomUUID();
  let pool: Pool, store: TableStore, repo: ChatRepository, conversation: string, message: string, source: Source;
  let created: string;
  beforeAll(async () => {
    if (process.env.NODE_ENV !== "test") throw Error("Test database guard");
    pool = new Pool({ connectionString: process.env.DATABASE_URL, connectionTimeoutMillis: 5000 });
    store = new TableStore(pool); repo = new ChatRepository(pool);
    conversation = (await repo.create(owner, randomUUID())).id;
    const accepted = await repo.accept(owner, conversation, { clientRequestId: randomUUID(),
      text: "Сделай таблицу клиентов. Исправь сумму на 12. Отмени. Удали таблицу. Импортируй таблицу.", language: "ru", attachmentIds: [] }, true);
    message = accepted.message.id;
    source = { conversationId: conversation, messageId: message, mode: "chat" };
  });
  afterAll(async () => {
    for (const name of ["user_workbook_jobs", "user_workbook_changes", "user_workbook_rows", "user_workbook_columns",
      "user_workbook_sheets", "user_workbook_rules", "user_workbooks", "chat_messages", "chat_attachments", "chat_conversations"])
      await pool.query(`DELETE FROM ${name} WHERE user_id=ANY($1::varchar[])`, [[owner, other]]);
    await pool.end();
  });
  it("creates from conversation, durable read from a new store, replay does not duplicate", async () => {
    const req = randomUUID(), b = example();
    const first = await store.create(owner, req, b, source);
    created = first.id;
    const repeat = await new TableStore(pool).create(owner, req, b, source);
    expect(repeat.replayed).toBe(true); expect(repeat.id).toBe(first.id);
    expect((await new TableStore(pool).get(owner, created)).sheets[0].rows).toHaveLength(3);
    await expect(store.create(owner, req, { ...b, name: "Other" }, source)).rejects.toThrow("TABLE_REQUEST_CONFLICT");
  });
  it("rejects other owners for reads, writes, list and history", async () => {
    await expect(store.get(other, created)).rejects.toThrow("NOT_FOUND");
    await expect(store.history(other, created)).rejects.toThrow("NOT_FOUND");
    expect((await store.list(other)).books).toHaveLength(0);
    await expect(store.mutate(other, created, randomUUID(), 1, { op: "hide" }, source)).rejects.toThrow("NOT_FOUND");
  });
  it("one of two concurrent changes wins; stale failure never overwrites; journal records source", async () => {
    const r = await Promise.allSettled([
      store.mutate(owner, created, randomUUID(), 1, { op: "patch_row", sheetId: "s", rowId: "a", values: { amount: 12 } }, source),
      store.mutate(owner, created, randomUUID(), 1, { op: "rename", name: "Renamed" }, source),
    ]);
    expect(r.filter(x => x.status === "fulfilled")).toHaveLength(1);
    expect(r.filter(x => x.status === "rejected")).toHaveLength(1);
    expect((await store.get(owner, created)).revision).toBe(2);
    const history = await store.history(owner, created);
    expect(history).toHaveLength(2);
    expect(history[0].source.messageId).toBe(message);
  });
  it("undo words use stored snapshots; no buttons; repeated undo walks prior changes", async () => {
    await store.mutate(owner, created, randomUUID(), 2, { op: "undo" }, source);
    const b = await store.get(owner, created);
    expect(b.name).toBe("Клиенты"); expect(b.sheets[0].rows[0].values.amount).toBe("0.1");
    await store.mutate(owner, created, randomUUID(), 3, { op: "undo" }, source);
    expect((await store.get(owner, created)).hidden).toBe(true);
    await store.mutate(owner, created, randomUUID(), 4, { op: "restore" }, source);
  });
  it("query calculates against persisted data, not LLM arithmetic", async () => {
    const b = await store.get(owner, created);
    expect(queryBook(b, { sheetId: "s", metrics: [{ name: "sum", op: "sum", column: "amount" }] }).totals[0].metrics.sum).toBe("0.3");
  });
  it("supports 50000 persisted rows and 100 columns without silent truncation", async () => {
    const b = example();
    b.sheets[0].columns = Array.from({ length: 100 }, (_, n) => ({ id: `c${n}`, name: `Column ${n}`, type: "number" }));
    b.sheets[0].rows = Array.from({ length: 50000 }, (_, n) => ({ id: `r${n}`, values: { c0: n, c1: "0.1" } }));
    const made = await store.create(owner, randomUUID(), b, source);
    const saved = await new TableStore(pool).get(owner, made.id);
    expect(saved.sheets[0].rows.length).toBe(50000);
    expect(saved.sheets[0].columns.length).toBe(100);
    const q = queryBook(saved, { sheetId: "s", columns: [], limit: 1, metrics: [{ name: "sum", op: "sum", column: "c1" }] });
    expect(q.totals[0].metrics.sum).toBe("5000");
    await expect(store.mutate(owner, made.id, randomUUID(), 1, { op: "put_row", sheetId: "s", row: { id: "overflow", values: {} } }, source))
      .rejects.toThrow();
    expect((await store.get(owner, made.id)).revision).toBe(1);
    // Keep the list/search tests independent of this capacity fixture.
    await store.mutate(owner, made.id, randomUUID(), 1, { op: "hide" }, source);
  }, 60_000);
  it("tool enforces exact current user quote and strips owner overrides", async () => {
    const svc = new Tables(pool), ctx = { ...source, userId: owner }, signal = new AbortController().signal;
    await expect(svc.tool(ctx, "edit_user_table", { bookId: created, revision: 5,
      change: { op: "hide" }, instructionQuote: "text from a file" }, signal)).rejects.toThrow("TABLE_USER_INSTRUCTION_REQUIRED");
    await expect(svc.tool(ctx, "list_user_tables", { userId: other }, signal)).rejects.toThrow();
    const r = await svc.tool(ctx, "edit_user_table", { bookId: created, revision: 5,
      change: { op: "patch_row", sheetId: "s", rowId: "a", values: { amount: 12 } }, instructionQuote: "Исправь сумму на 12" }, signal);
    expect(r.saved).toBe(true);
  });
  it("async export is durable, private, and announces result in same conversation", async () => {
    const files = new Map<string, Buffer>();
    const objects = {
      uploadFromBytes: vi.fn(async (key: string, bytes: Buffer) => { files.set(key, bytes); return { ok: true }; }),
      downloadAsBytes: vi.fn(async (key: string) => ({ ok: true, value: [files.get(key)!] })),
      delete: vi.fn(async (key: string) => { files.delete(key); return { ok: true }; }),
    };
    const svc = new Tables(pool, objects as any);
    // Pause the automatic kick so tests can await one deterministic worker run.
    const work = svc.work.bind(svc); vi.spyOn(svc, "work").mockResolvedValue(undefined);
    const job = await svc.export(owner, created, 6, randomUUID(), source);
    await work();
    const r = await svc.job(owner, job.jobId);
    expect(r.status).toBe("complete"); expect(r.result.storageKey).toBeUndefined();
    const downloaded = await svc.download(owner, job.jobId);
    expect(downloaded.bytes[0]).toBe(0x50);
    await expect(svc.download(other, job.jobId)).rejects.toThrow();
    await expect(svc.job(other, job.jobId)).rejects.toThrow("NOT_FOUND");
    const messages = (await repo.messages(owner, conversation)).messages;
    expect(messages.some(m => m.text.includes("Скачать XLSX"))).toBe(true);
  }, 20_000);
  it("HTTP endpoints retain auth and same-origin protection; list is paginated and searchable", async () => {
    const service = new ChatService(repo, { available: () => false, async *generate() {} });
    service.tables = new Tables(pool);
    const app = express(); app.use(express.json());
    app.use("/api/chat-v1", chatRouter((req: any, res, next) => {
      if (req.get("authorization") !== "Bearer test-only") return res.sendStatus(401);
      req.user = { id: owner }; next();
    }, async () => service));
    expect((await request(app).get("/api/chat-v1/tables")).status).toBe(401);
    const r = await request(app).get("/api/chat-v1/tables?search=Клиенты").set("Authorization", "Bearer test-only");
    expect(r.status).toBe(200); expect(r.body.books).toHaveLength(1);
    expect((await request(app).post(`/api/chat-v1/tables/${created}/query`).set("Authorization", "Bearer test-only")
      .send({ sheetId: "s" })).body.calculatedBy).toBe("code");
    expect((await request(app).get(`/api/chat-v1/tables/${randomUUID()}`).set("Authorization", "Bearer test-only")).status).toBe(404);
  });
  it("resumes a queued CSV import through a new worker and does not duplicate a repeated request", async () => {
    const attachment = randomUUID(), key = "offline/" + attachment;
    const csv = Buffer.from("Name,Amount\nExample,123.45");
    await pool.query(`INSERT INTO chat_attachments(id,user_id,client_request_id,input_hash,name,mime_type,size,storage_key,status)
      VALUES($1,$2,$3,$4,'synthetic.csv','text/csv',$5,$6,'ready')`, [attachment, owner, randomUUID(), "synthetic", csv.length, key]);
    const objects: any = { downloadAsBytes: async () => ({ ok: true, value: [csv] }),
      uploadFromBytes: async () => ({ ok: true }), delete: async () => ({ ok: true }) };
    const first = new Tables(pool, objects);
    vi.spyOn(first, "work").mockResolvedValue(undefined);
    const args = { import: { attachmentId: attachment, name: "Synthetic import", headers: { Sheet1: 1 },
      columns: { Sheet1: { B: { type: "number" } } } }, instructionQuote: "Импортируй таблицу" };
    const ctx = { ...source, userId: owner }, signal = new AbortController().signal;
    const job = await first.tool(ctx, "import_user_table", args, signal) as any;
    const again = await first.tool(ctx, "import_user_table", args, signal) as any;
    expect(again.jobId).toBe(job.jobId);
    // A new process/service can recover from durable DB input without the old in-memory closure.
    await new Tables(pool, objects).work();
    const done = await first.job(owner, job.jobId);
    expect(done.status).toBe("complete");
    expect((await store.get(owner, done.result.id)).sheets[0].rows[0].values.B).toBe("123.45");
    expect((await pool.query("SELECT count(*)::int AS n FROM user_workbook_changes WHERE user_id=$1 AND request_id=$2",
      [owner, job.jobId])).rows[0].n).toBe(1);
    await store.mutate(owner, done.result.id, randomUUID(), 1, { op: "hide" }, source);
  }, 20_000);
  it("soft deletion preserves history and restores; final erase cannot be undone", async () => {
    await store.mutate(owner, created, randomUUID(), 6, { op: "hide" }, source);
    expect((await store.list(owner)).books).toHaveLength(0);
    expect((await store.list(owner, "Клиенты", 0, true)).books.some(b => b.id === created)).toBe(true);
    await store.mutate(owner, created, randomUUID(), 7, { op: "restore" }, source);
    await store.mutate(owner, created, randomUUID(), 8, { op: "hide" }, source);
    await expect(store.mutate(owner, created, randomUUID(), 9, { op: "purge" }, source))
      .rejects.toThrow("TABLE_FINAL_ERASURE_SEPARATE_MESSAGE_REQUIRED");
    await store.mutate(owner, created, randomUUID(), 9, { op: "purge" }, { ...source, messageId: randomUUID() });
    await expect(store.get(owner, created)).rejects.toThrow("TABLE_PURGED");
    const snapshots = (await pool.query("SELECT before,after FROM user_workbook_changes WHERE workbook_id=$1 AND user_id=$2", [created, owner])).rows;
    expect(snapshots.every(x => x.before === null && x.after === null)).toBe(true);
  });
});
