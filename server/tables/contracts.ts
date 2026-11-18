import { z } from "zod";
import { ChatError } from "../chat/contracts";

import { TABLE_LIMITS } from "./limits";
export { TABLE_LIMITS, XLSX_MIME, TABLE_MIMES } from "./limits";
export const id = z.string().regex(/^[a-zA-Z0-9_-]{1,80}$/);
export const label = z.string().trim().min(1).max(160);
export const scalar = z.union([z.string().max(32767), z.number().finite(), z.boolean(), z.null()]);
export type Scalar = z.infer<typeof scalar>;
export type Expr = { op: string; value?: Scalar; column?: string; rule?: string; sheet?: string; row?: string;
  from?: string; to?: string; args?: Expr[] };
export const expr: z.ZodType<Expr> = z.lazy(() => z.object({
  op: z.enum(["value", "column", "rule", "cell", "range", "add", "sub", "mul", "div", "percent",
    "eq", "ne", "gt", "ge", "lt", "le", "and", "or", "if", "iferror", "sum", "sumif", "sumifs",
    "count", "countifs", "sumproduct", "round", "abs", "n", "date", "year", "month", "week"]),
  value: scalar.optional(), column: id.optional(), rule: id.optional(), sheet: id.optional(), row: id.optional(),
  from: id.optional(), to: id.optional(), args: z.array(expr).max(100).optional(),
}).strict());
export const columnSchema = z.object({ id, name: label,
  type: z.enum(["text", "number", "date", "boolean"]), formula: expr.optional() }).strict();
export const rowSchema = z.object({ id, values: z.record(id, scalar),
  formulas: z.record(id, expr).optional(), unsupported: z.record(id, z.string().max(8192)).optional() }).strict();
export const sheetSchema = z.object({ id, name: label, columns: z.array(columnSchema).min(1).max(TABLE_LIMITS.columns),
  rows: z.array(rowSchema).max(TABLE_LIMITS.rows).default([]),
  // Original Excel coordinates remain stable when columns/rows are renamed/reordered.
  imported: z.boolean().optional() }).strict();
export const rulesSchema = z.object({
  timezone: z.string().min(1).max(80).default("UTC"), weekStartsOn: z.number().int().min(0).max(6).default(1),
  decimals: z.number().int().min(0).max(8).default(4),
  values: z.record(id, scalar).default({}),
}).strict();
export const workbookSchema = z.object({
  name: label, scope: z.enum(["personal", "work", "shared"]).default("personal"),
  sheets: z.array(sheetSchema).min(1).max(TABLE_LIMITS.sheets), rules: rulesSchema,
  warnings: z.array(z.string().max(500)).max(200).default([]),
}).strict();
export type Workbook = z.infer<typeof workbookSchema>;
export type Sheet = Workbook["sheets"][number];
export type Row = Sheet["rows"][number];
export type StoredBook = Workbook & { id: string; revision: number; hidden: boolean; purged: boolean };
export const changeSchema = z.discriminatedUnion("op", [
  z.object({ op: z.literal("rename"), name: label }).strict(),
  z.object({ op: z.literal("rules"), rules: rulesSchema }).strict(),
  z.object({ op: z.literal("add_sheet"), sheet: sheetSchema }).strict(),
  z.object({ op: z.literal("rename_sheet"), sheetId: id, name: label }).strict(),
  z.object({ op: z.literal("remove_sheet"), sheetId: id }).strict(),
  z.object({ op: z.literal("add_column"), sheetId: id, column: columnSchema }).strict(),
  z.object({ op: z.literal("update_column"), sheetId: id, column: columnSchema }).strict(),
  z.object({ op: z.literal("remove_column"), sheetId: id, columnId: id }).strict(),
  z.object({ op: z.literal("put_row"), sheetId: id, row: rowSchema }).strict(),
  z.object({ op: z.literal("put_rows"), sheetId: id, rows: z.array(rowSchema).min(1).max(1000) }).strict(),
  z.object({ op: z.literal("patch_row"), sheetId: id, rowId: id, values: z.record(id, scalar) }).strict(),
  z.object({ op: z.literal("remove_row"), sheetId: id, rowId: id }).strict(),
  z.object({ op: z.literal("hide") }).strict(),
  z.object({ op: z.literal("restore") }).strict(),
  z.object({ op: z.literal("purge") }).strict(),
  z.object({ op: z.literal("undo"), changeId: z.string().uuid().optional() }).strict(),
  z.object({ op: z.literal("restore_version"), changeId: z.string().uuid() }).strict(),
]);
export type Change = z.infer<typeof changeSchema>;
export const mutationSchema = z.object({
  requestId: z.string().uuid(), revision: z.number().int().positive(), change: changeSchema,
}).strict();
export const columnMapping = z.record(z.string().max(160), z.record(id, z.object({
  name: label.optional(), type: z.enum(["text", "number", "date", "boolean"]).optional(),
  numberFormat: z.enum(["decimal_dot", "decimal_comma"]).optional(),
  dateFormat: z.enum(["iso", "mdy", "dmy"]).optional(),
}).strict()));
export type ImportMapping = z.infer<typeof columnMapping>;
export const importSchema = z.object({
  attachmentId: z.string().uuid(), name: label,
  scope: z.enum(["personal", "work", "shared"]).default("personal"),
  // Zero means no header; preserve all original rows. One-based otherwise.
  headers: z.record(z.string().max(160), z.number().int().min(0).max(50)).default({}),
  columns: columnMapping.default({}),
}).strict();
export const querySchema = z.object({
  sheetId: id, offset: z.number().int().min(0).default(0), limit: z.number().int().min(1).max(100).default(30),
  columns: z.array(id).max(100).optional(),
  filters: z.array(z.object({ column: id, op: z.enum(["eq", "contains", "lt", "gt"]), value: scalar }).strict()).max(8).default([]),
  sort: z.object({ column: id, descending: z.boolean().default(false) }).strict().optional(),
  groupBy: z.object({ column: id, period: z.enum(["value", "week", "month"]).default("value") }).strict().optional(),
  metrics: z.array(z.object({ name: label, op: z.enum(["sum", "mean", "count", "ratio"]),
    column: id, denominator: id.optional() }).strict()).max(8).default([]),
}).strict();
export function tableError(code: string, status = 422): never { throw new ChatError(code, status); }
export function validDate(v: unknown): boolean {
  return typeof v === "string" && /^\d{4}-\d{2}-\d{2}$/.test(v) && Number.isFinite(Date.parse(v)) &&
    new Date(v).toISOString().slice(0, 10) === v;
}
export function validateBook(input: unknown): Workbook {
  const stack: Array<{ value: unknown; depth: number }> = [{ value: input, depth: 0 }];
  while (stack.length) {
    const { value, depth } = stack.pop()!;
    if (depth > 75) tableError("TABLE_FORMULA_DEPTH_LIMIT");
    if (value && typeof value === "object") for (const v of Object.values(value))
      if (v && typeof v === "object") stack.push({ value: v, depth: depth + 1 });
  }
  const b = workbookSchema.parse(input);
  const unique = (ids: string[]) => new Set(ids).size === ids.length;
  if (!unique(b.sheets.map(s => s.id)) || !unique(b.sheets.map(s => s.name.toLocaleLowerCase()))) tableError("TABLE_DUPLICATE_SHEET");
  if (b.sheets.reduce((n, s) => n + s.rows.length, 0) > TABLE_LIMITS.rows) tableError("TABLE_ROW_LIMIT");
  try { new Intl.DateTimeFormat("en", { timeZone: b.rules.timezone }); } catch { tableError("TABLE_INVALID_TIMEZONE"); }
  for (const s of b.sheets) {
    if (!unique(s.columns.map(c => c.id)) || !unique(s.columns.map(c => c.name.toLocaleLowerCase())) ||
      !unique(s.rows.map(r => r.id))) tableError("TABLE_DUPLICATE_ID");
    const columns = new Set(s.columns.map(c => c.id));
    for (const r of s.rows) {
      for (const key of [...Object.keys(r.values), ...Object.keys(r.formulas ?? {}), ...Object.keys(r.unsupported ?? {})])
        if (!columns.has(key)) tableError("TABLE_UNKNOWN_COLUMN");
      for (const c of s.columns) {
        const v = r.values[c.id];
        if (v === null || v === undefined || r.formulas?.[c.id] || r.unsupported?.[c.id] || c.formula) continue;
        if (c.type === "number" && !(typeof v === "number" || typeof v === "string" && /^-?\d+(\.\d+)?$/.test(v)) ||
          c.type === "boolean" && typeof v !== "boolean" ||
          c.type === "date" && !validDate(v))
          tableError("TABLE_VALUE_TYPE");
      }
    }
  }
  return b;
}

/** Future boundary ONLY. No handler invokes this, no cargo document listener is registered. */
export const cargoRowContract = z.object({
  version: z.literal(1), userId: id, documentId: id, workbookId: id, sheetId: id,
  sourceRevision: id, idempotencyKey: z.string().min(1).max(200),
  fields: z.record(id, z.object({ value: scalar, confidence: z.number().min(0).max(1), review: z.boolean() }).strict()),
}).strict();
