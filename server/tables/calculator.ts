import DecimalJS from "decimal.js";
import { type Workbook, type Expr, type Scalar, querySchema, tableError } from "./contracts";

type Value = Scalar | Value[];
type Decimal = DecimalJS;
const Decimal = DecimalJS.clone({ precision: 40 });
export class CalcError extends Error {}
const fail = (code: string): never => { throw new CalcError(code); };
const dec = (v: Value): Decimal => {
  if (typeof v === "number" || typeof v === "string" && /^-?\d+(\.\d+)?$/.test(v))
    return new Decimal(v);
  return fail(v === null ? "NOT_MEASURED" : "NOT_A_NUMBER");
};
const flat = (v: Value): Scalar[] => Array.isArray(v) ? v.flatMap(flat) : [v];
const numeric = (v: Scalar) => typeof v === "number" || typeof v === "string" && /^-?\d+(\.\d+)?$/.test(v);
const compare = (a: Value, b: Value) => {
  if (Array.isArray(a) || Array.isArray(b)) return fail("ARRAY_COMPARISON_UNSUPPORTED");
  return numeric(a) && numeric(b) ? dec(a).cmp(dec(b)) : String(a ?? "").localeCompare(String(b ?? ""));
};
const scalarValue = (v: Value): Scalar => Array.isArray(v) ? fail("RANGE_IS_NOT_SCALAR") : v;
export function weekKey(date: string, timezone: string, starts: number): string {
  const d = new Date(date.length === 10 ? date + "T12:00:00Z" : date);
  if (!Number.isFinite(d.getTime())) return fail("INVALID_DATE");
  const parts = new Intl.DateTimeFormat("en-CA", { timeZone: date.length === 10 ? "UTC" : timezone, year: "numeric", month: "2-digit", day: "2-digit" }).formatToParts(d);
  const get = (type: string) => Number(parts.find(p => p.type === type)?.value);
  const day = new Date(Date.UTC(get("year"), get("month") - 1, get("day")));
  day.setUTCDate(day.getUTCDate() - (day.getUTCDay() - starts + 7) % 7);
  return day.toISOString().slice(0, 10);
}
export class Calculator {
  private cache = new Map<string, Value>();
  private active = new Set<string>();
  private sheets: Map<string, Workbook["sheets"][number]>;
  private rows = new Map<string, Map<string, Workbook["sheets"][number]["rows"][number]>>();
  private steps = 0;
  constructor(readonly book: Workbook, private maxSteps = 2_000_000) {
    this.sheets = new Map(book.sheets.map(s => [s.id, s]));
    for (const s of book.sheets) this.rows.set(s.id, new Map(s.rows.map(r => [r.id, r])));
  }
  value(sheet: string, row: string, column: string): { value: Scalar; error?: string } {
    try { return { value: scalarValue(this.cell(sheet, row, column)) }; }
    catch (e) {
      if (!(e instanceof CalcError)) throw e;
      if (e.message === "CALCULATION_LIMIT") return tableError("TABLE_CALCULATION_LIMIT");
      return { value: null, error: e.message };
    }
  }
  private cell(sheet: string, row: string, column: string): Value {
    const key = `${sheet}/${row}/${column}`;
    if (++this.steps > this.maxSteps) return fail("CALCULATION_LIMIT");
    if (this.cache.has(key)) return this.cache.get(key)!;
    if (this.active.has(key)) return fail("CIRCULAR_REFERENCE");
    if (this.active.size > 100) return fail("FORMULA_DEPTH_LIMIT");
    const s = this.sheets.get(sheet), r = this.rows.get(sheet)?.get(row);
    const c = s?.columns.find(c => c.id === column);
    if (!s || !c) return fail("BROKEN_REFERENCE");
    if (!r) return null; // Empty coordinates in an imported range are blank, not zero.
    if (r.unsupported?.[column]) return fail("UNSUPPORTED_FORMULA");
    this.active.add(key);
    try {
      const expression = r.formulas?.[column] ?? c.formula;
      const v = expression ? this.evaluate(expression, sheet, row) : r.values[column] ?? null;
      this.cache.set(key, v); return v;
    } finally { this.active.delete(key); }
  }
  private criterion(v: Value, c: Value): boolean {
    if (typeof c !== "string") return compare(v, c) === 0;
    const m = /^(<=|>=|<>|=|<|>)(.*)$/.exec(c);
    if (!m) return compare(v, c) === 0;
    const diff = compare(v, m[2]);
    return ({ "=": diff === 0, "<>": diff !== 0, "<": diff < 0, ">": diff > 0, "<=": diff <= 0, ">=": diff >= 0 })[m[1]]!;
  }
  evaluate(e: Expr, sheet: string, row: string, depth = 0): Value {
    if (++this.steps > this.maxSteps) return fail("CALCULATION_LIMIT");
    if (depth > 60) return fail("FORMULA_DEPTH_LIMIT");
    const arity: Record<string, [number, number]> = { value: [0, 0], column: [0, 0], rule: [0, 0], cell: [0, 0], range: [0, 0],
      add: [2, 2], sub: [2, 2], mul: [2, 2], div: [2, 2], percent: [2, 2], round: [2, 2],
      eq: [2, 2], ne: [2, 2], gt: [2, 2], ge: [2, 2], lt: [2, 2], le: [2, 2], if: [3, 3], iferror: [2, 2],
      abs: [1, 1], n: [1, 1], year: [1, 1], month: [1, 1], week: [1, 1], date: [3, 3],
      sum: [1, 100], sumif: [2, 3], sumifs: [3, 99], count: [1, 100], countifs: [2, 100], sumproduct: [1, 100], and: [1, 100], or: [1, 100] };
    const count = e.args?.length ?? 0, allowed = arity[e.op];
    if (!allowed || count < allowed[0] || count > allowed[1]) return fail("INVALID_FORMULA_ARGUMENTS");
    const run = (x: Expr) => this.evaluate(x, sheet, row, depth + 1);
    const arg = (i: number) => e.args?.[i] ? run(e.args[i]) : fail("MISSING_FORMULA_ARGUMENT");
    if (e.op === "value") return e.value ?? null;
    if (e.op === "column") return this.cell(sheet, row, e.column ?? "");
    if (e.op === "cell") return this.cell(e.sheet ?? sheet, e.row ?? "", e.column ?? "");
    if (e.op === "rule") return this.book.rules.values[e.rule ?? ""] ?? null;
    if (e.op === "range") {
      const s = this.sheets.get(e.sheet ?? sheet);
      if (!s) return fail("BROKEN_REFERENCE");
      if (e.column) return s.rows.map(r => this.cell(s.id, r.id, e.column!));
      const from = /^([A-Z]+)(\d+)$/.exec(e.from ?? ""), to = /^([A-Z]+)(\d+)$/.exec(e.to ?? "");
      if (!from || !to) return fail("INVALID_RANGE");
      const col = (s: string) => Array.from(s).reduce((n, c) => n * 26 + c.charCodeAt(0) - 64, 0);
      const a = col(from[1]), b = col(to[1]), start = Number(from[2]), end = Number(to[2]);
      if (start < 1 || end > 50001 || end < start || b < a || b > 100) return fail("INVALID_RANGE");
      const out: Value[] = [];
      for (let r = start; r <= end; r++) for (let c = a; c <= b; c++) {
        const column = s.columns.find(x => col(x.id) === c)?.id;
        if (!column) return fail("BROKEN_REFERENCE");
        out.push(this.cell(s.id, `r${r}`, column));
      }
      return out;
    }
    if (e.op === "if") return arg(0) ? arg(1) : arg(2);
    if (e.op === "iferror") {
      try { return arg(0); } catch (error) {
        if (!(error instanceof CalcError) || ["CALCULATION_LIMIT", "FORMULA_DEPTH_LIMIT", "CIRCULAR_REFERENCE"].includes(error.message)) throw error;
        return arg(1);
      }
    }
    const a = (e.args ?? []).map(run);
    if (["eq", "ne", "gt", "ge", "lt", "le"].includes(e.op)) {
      const d = compare(a[0] ?? null, a[1] ?? null);
      return ({ eq: d === 0, ne: d !== 0, gt: d > 0, ge: d >= 0, lt: d < 0, le: d <= 0 })[e.op]!;
    }
    if (e.op === "and") return a.every(Boolean);
    if (e.op === "or") return a.some(Boolean);
    if (e.op === "sum" || e.op === "count") {
      const n = a.flatMap(flat).filter(numeric);
      return e.op === "count" ? n.length : n.length ? n.reduce((sum, v) => sum.add(dec(v)), new Decimal(0)).toString() : null;
    }
    if (e.op === "sumif" || e.op === "sumifs" || e.op === "countifs") {
      const sum = e.op === "sumif" ? flat(a[2] ?? a[0]) : e.op === "sumifs" ? flat(a[0]) : null;
      const pairs: Array<[Scalar[], Value]> = e.op === "sumif" ? [[flat(a[0]), a[1]]] : a.slice(e.op === "sumifs" ? 1 : 0)
        .reduce<Array<[Scalar[], Value]>>((p, v, i, all) => i % 2 ? p : [...p, [flat(v), all[i + 1]]], []);
      if (!pairs.length || pairs.some(([r, c]) => c === undefined || r.length !== pairs[0][0].length) ||
        sum && sum.length !== pairs[0][0].length) return fail("RANGE_SIZE_MISMATCH");
      let count = 0, total = new Decimal(0), measured = false;
      for (let i = 0; i < pairs[0][0].length; i++) if (pairs.every(([r, c]) => this.criterion(r[i], c))) {
        count++;
        if (sum && numeric(sum[i])) { total = total.add(dec(sum[i])); measured = true; }
      }
      return e.op === "countifs" ? count : measured ? total.toString() : null;
    }
    if (e.op === "sumproduct") {
      const arrays = a.map(flat);
      if (!arrays.length || arrays.some(x => x.length !== arrays[0].length)) return fail("RANGE_SIZE_MISMATCH");
      let total = new Decimal(0), measured = false;
      for (let i = 0; i < arrays[0].length; i++) {
        if (arrays.some(x => x[i] === null)) continue;
        total = total.add(arrays.reduce((p, x) => p.mul(dec(x[i])), new Decimal(1))); measured = true;
      }
      return measured ? total.toString() : null;
    }
    if (e.op === "n") return numeric(a[0] as Scalar) ? dec(a[0]).toString() : typeof a[0] === "boolean" ? Number(a[0]) : 0;
    if (e.op === "date") {
      const [y, m, d] = a.map(v => dec(v).toNumber());
      const date = new Date(Date.UTC(y, m - 1, d));
      if (!Number.isFinite(date.getTime())) return fail("INVALID_DATE");
      return date.toISOString().slice(0, 10);
    }
    if (e.op === "week") {
      if (a[0] === null) return null;
      return weekKey(String(a[0]), this.book.rules.timezone, this.book.rules.weekStartsOn);
    }
    if (e.op === "year" || e.op === "month") {
      if (a[0] === null) return null;
      const d = new Date(String(a[0]));
      if (!Number.isFinite(d.getTime())) return fail("INVALID_DATE");
      return e.op === "year" ? d.getUTCFullYear() : d.getUTCMonth() + 1;
    }
    if (a.some(v => v === null)) return null;
    const x = dec(a[0]), y = a[1] === undefined ? new Decimal(0) : dec(a[1]);
    switch (e.op) {
      case "add": return x.add(y).toString();
      case "sub": return x.sub(y).toString();
      case "mul": return x.mul(y).toString();
      case "div": case "percent":
        if (y.isZero()) return fail("DIVISION_BY_ZERO");
        return x.div(y).mul(e.op === "percent" ? 100 : 1).toDecimalPlaces(this.book.rules.decimals).toString();
      case "round":
        if (!y.isInteger() || y.lt(0) || y.gt(8)) return fail("INVALID_PRECISION");
        return x.toDecimalPlaces(y.toNumber()).toString();
      case "abs": return x.abs().toString();
      default: return fail("UNSUPPORTED_FORMULA");
    }
  }
}

export function queryBook(book: Workbook, raw: unknown) {
  const q = querySchema.parse(raw), sheet = book.sheets.find(s => s.id === q.sheetId);
  if (!sheet) return tableError("TABLE_SHEET_NOT_FOUND", 404);
  const ids = new Set(sheet.columns.map(c => c.id));
  for (const key of [...(q.columns ?? []), ...q.filters.map(f => f.column), ...q.metrics.flatMap(m => [m.column, ...(m.denominator ? [m.denominator] : [])]),
    ...(q.sort ? [q.sort.column] : []), ...(q.groupBy ? [q.groupBy.column] : [])]) if (!ids.has(key)) tableError("TABLE_UNKNOWN_COLUMN");
  const calc = new Calculator(book);
  const errors: Array<{ row: string; column: string; error: string }> = [];
  let errorCount = 0;
  const get = (row: string, col: string) => {
    const r = calc.value(sheet.id, row, col);
    if (r.error) { errorCount++; if (errors.length < 30) errors.push({ row, column: col, error: r.error }); }
    return r.value;
  };
  let rows = sheet.rows.filter(r => q.filters.every(f => {
    const v = get(r.id, f.column);
    if (f.op === "contains") return v !== null && String(v).toLowerCase().includes(String(f.value).toLowerCase());
    const d = compare(v, f.value);
    return f.op === "eq" ? d === 0 : v !== null && f.value !== null && (f.op === "lt" ? d < 0 : d > 0);
  }));
  if (q.sort) {
    const c = q.sort;
    rows = [...rows].sort((a, b) => compare(get(a.id, c.column), get(b.id, c.column)) * (c.descending ? -1 : 1));
  }
  const groups = new Map<string, typeof rows>();
  for (const r of rows) {
    const value = q.groupBy ? get(r.id, q.groupBy.column) : null;
    let key = String(value ?? "(пусто)");
    if (q.groupBy && value !== null) {
      if (q.groupBy.period === "week") key = weekKey(String(value), book.rules.timezone, book.rules.weekStartsOn);
      if (q.groupBy.period === "month") {
        const d = new Date(String(value));
        if (!Number.isFinite(d.getTime())) return tableError("TABLE_INVALID_DATE");
        const parts = new Intl.DateTimeFormat("en-CA", { timeZone: String(value).length === 10 ? "UTC" : book.rules.timezone,
          year: "numeric", month: "2-digit" }).formatToParts(d);
        key = `${parts.find(p => p.type === "year")!.value}-${parts.find(p => p.type === "month")!.value}`;
      }
    }
    if (!q.groupBy) key = "all";
    if (!groups.has(key)) groups.set(key, []);
    groups.get(key)!.push(r);
  }
  const totals = Array.from(groups.entries()).map(([group, members]) => {
    const coverage: Record<string, { measured: number; missing: number; errors: number }> = {};
    return { group, metrics: Object.fromEntries(q.metrics.map(m => {
    const errorsBefore = errorCount;
    const vals = members.map(r => get(r.id, m.column)).filter(numeric);
    const sum = vals.reduce((t, v) => t.add(dec(v)), new Decimal(0));
    let value: Scalar = null;
    let measured = vals.length;
    if (m.op === "count") value = vals.length;
    else if (vals.length) {
      if (m.op === "sum") value = sum.toString();
      if (m.op === "mean") value = sum.div(vals.length).toDecimalPlaces(book.rules.decimals).toString();
      if (m.op === "ratio") {
        if (!m.denominator) return tableError("TABLE_RATIO_DENOMINATOR_REQUIRED");
        // Paired rows only; do not combine incomplete numerator/denominator observations.
        const pairs = members.map(r => [get(r.id, m.column), get(r.id, m.denominator!)]).filter(p => p.every(numeric));
        measured = pairs.length;
        const den = pairs.reduce((t, p) => t.add(dec(p[1])), new Decimal(0));
        value = !pairs.length || den.isZero() ? null : pairs.reduce((t, p) => t.add(dec(p[0])), new Decimal(0))
          .div(den).toDecimalPlaces(book.rules.decimals).toString();
      }
    }
    coverage[m.name] = { measured, missing: members.length - measured, errors: errorCount - errorsBefore };
    if (coverage[m.name].errors) value = null;
    return [m.name, value];
  })), coverage };
  });
  return { totalRows: rows.length, offset: q.offset, more: q.offset + q.limit < rows.length,
    rows: rows.slice(q.offset, q.offset + q.limit).map(r => ({ id: r.id,
      values: Object.fromEntries(sheet.columns.filter(c => !q.columns || q.columns.includes(c.id)).map(c => [c.id, get(r.id, c.id)])) })),
    totals, errors, errorCount, calculatedBy: "code", precision: book.rules.decimals,
    basis: { metrics: q.metrics, groupBy: q.groupBy ?? null, filters: q.filters } };
}
