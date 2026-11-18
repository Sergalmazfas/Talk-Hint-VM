import { randomUUID } from "node:crypto";
import { validateBook, tableError, type Workbook, type Change, type StoredBook } from "./contracts";

export function applyChange(book: StoredBook, change: Change): Workbook & { hidden: boolean; purged: boolean } {
  if (book.purged) tableError("TABLE_PURGED", 410);
  const b = structuredClone(book);
  if (change.op === "hide") b.hidden = true;
  else if (change.op === "restore") b.hidden = false;
  else if (change.op === "purge") {
    if (!b.hidden) tableError("TABLE_HIDE_BEFORE_PURGE");
    b.purged = true;
  } else if (b.hidden) tableError("TABLE_HIDDEN", 409);
  else if (change.op === "rename") b.name = change.name;
  else if (change.op === "rules") b.rules = change.rules;
  else if (change.op === "add_sheet") {
    if (b.sheets.some(s => s.id === change.sheet.id)) tableError("TABLE_DUPLICATE_ID");
    b.sheets.push(change.sheet);
  } else if (change.op !== "undo" && change.op !== "restore_version") {
    const s = b.sheets.find(s => s.id === change.sheetId);
    if (!s) tableError("TABLE_SHEET_NOT_FOUND", 404);
    if (change.op === "remove_sheet") b.sheets = b.sheets.filter(x => x.id !== s.id);
    if (change.op === "rename_sheet") s.name = change.name;
    if (change.op === "add_column") {
      if (s.columns.some(c => c.id === change.column.id)) tableError("TABLE_DUPLICATE_ID");
      s.columns.push(change.column);
    }
    if (change.op === "update_column") {
      const i = s.columns.findIndex(c => c.id === change.column.id);
      if (i < 0) tableError("TABLE_COLUMN_NOT_FOUND", 404);
      s.columns[i] = change.column;
    }
    if (change.op === "remove_column") {
      if (!s.columns.some(c => c.id === change.columnId)) tableError("TABLE_COLUMN_NOT_FOUND", 404);
      s.columns = s.columns.filter(c => c.id !== change.columnId);
      for (const r of s.rows) {
        delete r.values[change.columnId]; delete r.formulas?.[change.columnId]; delete r.unsupported?.[change.columnId];
      }
    }
    if (change.op === "put_row") {
      const i = s.rows.findIndex(r => r.id === change.row.id);
      if (i < 0) s.rows.push(change.row); else s.rows[i] = change.row;
    }
    if (change.op === "put_rows") {
      if (new Set(change.rows.map(r => r.id)).size !== change.rows.length) tableError("TABLE_DUPLICATE_ID");
      const indexes = new Map(s.rows.map((r, i) => [r.id, i]));
      for (const row of change.rows) {
        const i = indexes.get(row.id);
        if (i === undefined) s.rows.push(row); else s.rows[i] = row;
      }
    }
    if (change.op === "patch_row") {
      const r = s.rows.find(r => r.id === change.rowId);
      if (!r) tableError("TABLE_ROW_NOT_FOUND", 404);
      Object.assign(r.values, change.values);
      for (const key of Object.keys(change.values)) {
        delete r.formulas?.[key]; delete r.unsupported?.[key];
        if (s.columns.find(c => c.id === key)?.formula) {
          r.formulas ??= {};
          r.formulas[key] = { op: "value", value: change.values[key] };
        }
      }
    }
    if (change.op === "remove_row") {
      if (!s.rows.some(r => r.id === change.rowId)) tableError("TABLE_ROW_NOT_FOUND", 404);
      s.rows = s.rows.filter(r => r.id !== change.rowId);
    }
  } else tableError("TABLE_UNDO_NEEDS_HISTORY");
  const { id: _id, revision: _revision, hidden, purged, ...raw } = b;
  return { ...validateBook(raw), hidden, purged };
}
export function newRowId() { return randomUUID(); }
