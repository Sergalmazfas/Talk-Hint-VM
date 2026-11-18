import { z } from "zod";
import { randomUUID } from "node:crypto";
import type { Request, Response, RequestHandler } from "express";
import { ChatError } from "../chat/contracts";
import type { ChatService } from "../chat/service";
import { id, XLSX_MIME } from "./contracts";
import { queryBook } from "./calculator";
import { tablesEnabled } from "./limits";

type Handler = (fn: (req: Request, svc: ChatService, user: string, res: Response) => Promise<any>) => RequestHandler;
export function mountTableRoutes(r: import("express").Router, handle: Handler) {
  const tables = (s: ChatService) => {
    if (!tablesEnabled()) throw new ChatError("TABLES_DISABLED", 503);
    if (!s.tables) throw new ChatError("TABLE_UNAVAILABLE", 503); return s.tables;
  };
  // Mounted INSIDE the chat's authentication + same-origin middleware.
  r.get("/tables", handle(async (req, s, user, res) => {
    const p = z.object({ search: z.string().max(160).default(""), offset: z.coerce.number().int().min(0).default(0),
      hidden: z.enum(["0", "1"]).default("0") }).strict().parse(req.query);
    return res.json(await tables(s).store.list(user, p.search, p.offset, p.hidden === "1"));
  }));
  r.get("/tables/jobs/:jobId", handle(async (req, s, user, res) => {
    const result = await tables(s).job(user, z.string().uuid().parse(req.params.jobId));
    // Never expose private storage keys to clients, even to the owner.
    if (result.result?.storageKey) { result.result = { ...result.result }; delete result.result.storageKey; }
    return res.json(result);
  }));
  r.get("/tables/exports/:jobId/download", handle(async (req, s, user, res) => {
    const result = await tables(s).download(user, z.string().uuid().parse(req.params.jobId));
    res.type(XLSX_MIME);
    res.setHeader("Content-Disposition", `attachment; filename="TalkHint.xlsx"; filename*=UTF-8''${encodeURIComponent(result.name + ".xlsx").replace(/'/g, "%27")}`);
    res.setHeader("X-TalkHint-Table-Revision", String(result.revision));
    return res.send(result.bytes);
  }));
  r.get("/tables/:bookId", handle(async (req, s, user, res) => {
    const b = await tables(s).store.get(user, id.parse(req.params.bookId));
    return res.json({ ...b, sheets: b.sheets.map(sheet => ({ ...sheet, rows: undefined, rowCount: sheet.rows.length })) });
  }));
  r.get("/tables/:bookId/history", handle(async (req, s, user, res) =>
    res.json({ changes: await tables(s).store.history(user, id.parse(req.params.bookId),
      z.coerce.number().int().min(0).default(0).parse(req.query.offset)) })));
  r.post("/tables/:bookId/query", handle(async (req, s, user, res) => {
    const b = await tables(s).store.get(user, id.parse(req.params.bookId));
    if (b.hidden) throw new ChatError("TABLE_HIDDEN", 409);
    return res.json({ revision: b.revision, ...queryBook(b, req.body) });
  }));
  r.post("/conversations/:id/tables/tool", handle(async (req, s, user, res) => {
    const p = z.object({ sourceMessageId: z.string().uuid(), name: z.string().max(80), arguments: z.unknown() }).strict().parse(req.body);
    return res.json(await tables(s).tool({ userId: user, conversationId: z.string().uuid().parse(req.params.id),
      messageId: p.sourceMessageId, mode: "api" }, p.name, p.arguments, new AbortController().signal));
  }));
  // A download click starts an async export, it never edits the table.
  r.post("/tables/:bookId/export", handle(async (req, s, user, res) => {
    const p = z.object({ conversationId: z.string().uuid(), revision: z.number().int().positive(),
      requestId: z.string().uuid().default(() => randomUUID()) }).strict().parse(req.body);
    await tables(s).store.ownConversation(tables(s).pool, user, p.conversationId);
    return res.status(202).json(await tables(s).export(user, id.parse(req.params.bookId), p.revision, p.requestId,
      { conversationId: p.conversationId, messageId: p.requestId, mode: "api" }));
  }));
  // URL exposed by list_user_tables: GET has no write side effects. Returns latest completed
  // export of current revision, or explains how the app creates one via POST.
  r.get("/tables/:bookId/export", handle(async (req, s, user, res) => {
    const b = await tables(s).store.get(user, id.parse(req.params.bookId));
    if (b.hidden) throw new ChatError("TABLE_HIDDEN", 409);
    const row = (await tables(s).pool.query(`SELECT id FROM user_workbook_jobs WHERE user_id=$1 AND kind='export' AND status='complete'
      AND input->>'bookId'=$2 AND input->>'revision'=$3 ORDER BY created_at DESC LIMIT 1`, [user, b.id, String(b.revision)])).rows[0];
    if (!row) return res.status(409).json({ error: "TABLE_EXPORT_REQUIRED", bookId: b.id, revision: b.revision,
      createExportUrl: `/api/chat-v1/tables/${b.id}/export` });
    return res.redirect(303, `/api/chat-v1/tables/exports/${row.id}/download`);
  }));
}
