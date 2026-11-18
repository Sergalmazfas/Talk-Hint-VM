import ExcelJS from "exceljs";
import { unzipSync } from "fflate";
import { parse } from "csv-parse/sync";
import { Calculator } from "./calculator";
import { parseFormula } from "./formula";
import { TABLE_LIMITS, XLSX_MIME, validateBook, tableError, columnMapping, type Scalar, type Workbook, type Row, type ImportMapping } from "./contracts";
import { normalizeOoxml } from "./ooxml";
import Decimal from "decimal.js";
import { convertImported } from "./importMapping";

export const excelColumn = (n: number): string => n <= 26 ? String.fromCharCode(64 + n) :
  excelColumn(Math.floor((n - 1) / 26)) + String.fromCharCode(65 + (n - 1) % 26);

export function preflightXlsx(bytes: Buffer) {
  if (bytes.length > TABLE_LIMITS.bytes || bytes[0] !== 0x50 || bytes[1] !== 0x4b) tableError("TABLE_INVALID_XLSX");
  let total = 0, entries = 0;
  const files = unzipSync(bytes, { filter: f => {
    total += f.originalSize; entries++;
    if (total > 100 * 1024 * 1024 || entries > 1500 || f.originalSize > 50 * 1024 * 1024) tableError("TABLE_ARCHIVE_LIMIT");
    if (/(?:^|\/)\.\.(?:\/|$)|\\|vbaProject|externalLinks|embeddings|\.bin$/i.test(f.name)) tableError("TABLE_UNSAFE_XLSX");
    return /\.(xml|rels)$/i.test(f.name);
  } });
  if (!files["xl/workbook.xml"] || !files["[Content_Types].xml"]) tableError("TABLE_INVALID_XLSX");
  for (const [name, content] of Object.entries(files)) {
    const xml = Buffer.from(content).toString("utf8");
    if (/<!DOCTYPE|<!ENTITY/i.test(xml) || /TargetMode\s*=\s*["']External/i.test(xml))
      tableError("TABLE_EXTERNAL_CONTENT");
    if (/xl\/worksheets\/sheet\d+\.xml$/.test(name)) {
      // Check coordinates BEFORE a general-purpose XLSX reader can allocate sparse giant arrays.
      for (const m of Array.from(xml.matchAll(/<(?:[\w]+:)?c\b[^>]*\br=["']([A-Z]+)(\d+)["']/g))) {
        const col = Array.from(m[1]).reduce((n, c) => n * 26 + c.charCodeAt(0) - 64, 0);
        if (col > TABLE_LIMITS.columns || Number(m[2]) > TABLE_LIMITS.rows + 1) tableError("TABLE_DIMENSION_LIMIT");
      }
      for (const m of Array.from(xml.matchAll(/<(?:[\w]+:)?row\b[^>]*\br=["'](\d+)["']/g)))
        if (Number(m[1]) > TABLE_LIMITS.rows + 1) tableError("TABLE_DIMENSION_LIMIT");
    }
  }
}
function asScalar(value: ExcelJS.CellValue): Scalar {
  if (value === null || value === undefined) return null;
  if (value instanceof Date) return value.toISOString().slice(0, 10);
  if (typeof value === "number" || typeof value === "boolean" || typeof value === "string") return value;
  if ("richText" in value) return value.richText.map(t => t.text).join("");
  if ("hyperlink" in value) return value.text;
  if ("error" in value) return null;
  return null;
}
export async function importFile(bytes: Buffer, mime: string, name: string, headers: Record<string, number> = {},
  mapping: ImportMapping = {}): Promise<Workbook> {
  if (!bytes.length || bytes.length > TABLE_LIMITS.bytes) tableError("TABLE_IMPORT_SIZE", 413);
  const excel = new ExcelJS.Workbook();
  if (mime === XLSX_MIME) {
    preflightXlsx(bytes);
    await excel.xlsx.load(normalizeOoxml(bytes) as any);
  } else if (mime === "text/csv") {
    let text: string;
    try { text = new TextDecoder("utf-8", { fatal: true }).decode(bytes); } catch { return tableError("TABLE_CSV_UTF8_REQUIRED"); }
    if (text.includes("\0")) tableError("TABLE_INVALID_CSV");
    const rows: string[][] = parse(text, { bom: true, skip_empty_lines: false, relax_column_count: true,
      max_record_size: 1024 * 1024 });
    if (rows.length > TABLE_LIMITS.rows + 1) tableError("TABLE_ROW_LIMIT");
    const ws = excel.addWorksheet("Sheet1");
    for (const row of rows) {
      if (row.length > TABLE_LIMITS.columns) tableError("TABLE_COLUMN_LIMIT");
      // CSV remains text, including phone numbers/leading zeroes. User may change types explicitly.
      ws.addRow(row);
    }
  } else return tableError("TABLE_FILE_TYPE");
  if (!excel.worksheets.length || excel.worksheets.length > TABLE_LIMITS.sheets) tableError("TABLE_SHEET_LIMIT");
  mapping = columnMapping.parse(mapping);
  const sheetIds = Object.fromEntries(excel.worksheets.map((s, i) => [s.name, `s${i + 1}`]));
  if ([...Object.keys(headers), ...Object.keys(mapping)].some(name => !sheetIds[name])) tableError("TABLE_MAPPING_SHEET_NOT_FOUND");
  const warnings = new Set<string>();
  const sheets: Workbook["sheets"] = excel.worksheets.map(ws => {
    if (ws.columnCount > TABLE_LIMITS.columns || ws.rowCount > TABLE_LIMITS.rows + 1) tableError("TABLE_DIMENSION_LIMIT");
    const header = headers[ws.name] ?? 0;
    if (header > ws.rowCount) tableError("TABLE_HEADER_OUT_OF_RANGE");
    const count = Math.max(1, ws.columnCount);
    const available = new Set(Array.from({ length: count }, (_, i) => excelColumn(i + 1)));
    if (Object.keys(mapping[ws.name] ?? {}).some(c => !available.has(c))) tableError("TABLE_MAPPING_COLUMN_NOT_FOUND");
    const names = new Set<string>();
    const columns = Array.from({ length: count }, (_, i) => {
      const id = excelColumn(i + 1), raw = header ? asScalar(ws.getCell(header, i + 1).value) : null;
      const desired = mapping[ws.name]?.[id];
      let label = desired?.name ?? (raw === null || raw === "" ? id : String(raw).slice(0, 145));
      if (names.has(label.toLowerCase())) label += ` (${id})`;
      names.add(label.toLowerCase());
      return { id, name: label, type: desired?.type ?? "text" as const };
    });
    const rows: Row[] = [];
    ws.eachRow({ includeEmpty: false }, (r, n) => {
      if (n === header) return;
      const row: Row = { id: `r${n}`, values: {}, formulas: {}, unsupported: {} };
      r.eachCell({ includeEmpty: false }, (cell, c) => {
        const column = excelColumn(c), value = cell.value;
        if (cell.type === ExcelJS.ValueType.Formula) {
          const formula = cell.formula ?? "";
          try { row.formulas![column] = parseFormula(formula, sheetIds[ws.name], sheetIds); }
          catch {
            if (formula.length > 8192) tableError("TABLE_FORMULA_TOO_LONG");
            row.unsupported![column] = formula || "[unknown formula]";
            warnings.add("Есть неподдержанные формулы: сохранены как данные, результаты не считаются и не взяты из кэша Excel.");
          }
          row.values[column] = null;
        } else {
          row.values[column] = convertImported(asScalar(value), mapping[ws.name]?.[column] ?? {});
          if (value && typeof value === "object" && "error" in value)
            warnings.add("В исходном файле есть ячейки с ошибкой Excel; их значения неизвестны.");
        }
      });
      rows.push(row);
    });
    return { id: sheetIds[ws.name], name: ws.name, columns, rows, imported: true };
  });
  warnings.add("Оформление, диаграммы и макросы не импортируются. Экспорт содержит пересчитанные значения, не копию оформления Excel.");
  return validateBook({ name, scope: "personal", sheets,
    rules: { timezone: "UTC", weekStartsOn: 1, decimals: 4, values: {} }, warnings: Array.from(warnings) });
}
export function previewBook(book: Workbook) {
  return { sheets: book.sheets.map(s => ({ id: s.id, name: s.name, columns: s.columns,
    rowCount: s.rows.length, sample: s.rows.slice(0, 5).map(r => ({ id: r.id, values: r.values })),
    formulaCount: s.rows.reduce((n, r) => n + Object.keys(r.formulas ?? {}).length, 0) })), warnings: book.warnings };
}
export async function exportFile(book: Workbook) {
  const out = new ExcelJS.Workbook();
  out.creator = "TalkHint";
  const calc = new Calculator(book, 8_000_000);
  for (const s of book.sheets) {
    // Excel sheet names have their own restrictions, independent of human labels.
    let name = s.name.replace(/[\\/*?:[\]]/g, "_").slice(0, 25) || "Sheet";
    if (out.getWorksheet(name)) name += `_${out.worksheets.length + 1}`;
    const ws = out.addWorksheet(name);
    ws.addRow(s.columns.map(c => c.name));
    for (const r of s.rows) {
      ws.addRow(s.columns.map(c => {
        const result = calc.value(s.id, r.id, c.id);
        if (result.error) return `[${result.error}]`;
        if (typeof result.value === "string" && (c.type === "number" || c.formula || r.formulas?.[c.id]) &&
          /^-?\d+(\.\d+)?$/.test(result.value)) {
          const n = Number(result.value);
          if (Number.isFinite(n) && new Decimal(n.toString()).eq(result.value)) return n;
        }
        // String assignment creates an inline string, NEVER an Excel formula.
        return result.value;
      }));
    }
    ws.getRow(1).font = { bold: true };
    ws.views = [{ state: "frozen", ySplit: 1 }];
  }
  return Buffer.from(await out.xlsx.writeBuffer());
}
