import { z } from "zod";
import DecimalJS from "decimal.js";
import { Calculator } from "../tables/calculator";
import { tableError, type StoredBook } from "../tables/contracts";

const Decimal = DecimalJS.clone({ precision: 40 });
const selection = z.object({ bookId: z.string().uuid(), revision: z.number().int().positive(),
  sheetId: z.string(), key: z.string(), value: z.string() }).strict();
export const comparisonSchema = z.object({ actual: selection, plan: selection }).strict();
export const COMPARE_TABLES_TOOL = {
  type: "function" as const, name: "compare_user_tables", strict: false,
  description: "Read-only CODE reconciliation: actual minus plan by EXACT unique key. Read book/sheet revisions and columns first. Never invent values or match duplicate keys. Output is authoritative; missing/error is NOT zero.",
  parameters: { type: "object", additionalProperties: false, required: ["actual", "plan"],
    properties: Object.fromEntries(["actual", "plan"].map(side => [side, { type: "object",
      additionalProperties: false, required: ["bookId", "revision", "sheetId", "key", "value"],
      properties: { bookId: { type: "string" }, revision: { type: "integer" },
        sheetId: { type: "string" }, key: { type: "string" }, value: { type: "string" } } }])) },
};
/** Entire bounded books stay in code. Only the first100 differences and exact totals leave it. */
export function compareTables(actual: StoredBook, plan: StoredBook, raw: unknown) {
  const args = comparisonSchema.parse(raw);
  const keyType = (book: StoredBook, side: z.infer<typeof selection>) =>
    book.sheets.find(s => s.id === side.sheetId)?.columns.find(c => c.id === side.key)?.type;
  if (keyType(actual, args.actual) !== keyType(plan, args.plan)) tableError("TABLE_COMPARISON_KEY_TYPE");
  const read = (book: StoredBook, spec: z.infer<typeof selection>) => {
    if (book.id !== spec.bookId || book.revision !== spec.revision) tableError("TABLE_STALE_READ_AGAIN", 409);
    if (book.hidden || book.purged) tableError("TABLE_HIDDEN", 409);
    const sheet = book.sheets.find(s => s.id === spec.sheetId);
    if (!sheet || !sheet.columns.some(c => c.id === spec.key) ||
      !sheet.columns.some(c => c.id === spec.value)) tableError("TABLE_UNKNOWN_COLUMN");
    const calc = new Calculator(book), rows = new Map<string, { row: string; value: string | null }>();
    for (const row of sheet!.rows) {
      const key = calc.value(sheet!.id, row.id, spec.key), value = calc.value(sheet!.id, row.id, spec.value);
      if (key.error || key.value === null || typeof key.value === "boolean") tableError("TABLE_COMPARISON_KEY_UNKNOWN");
      const id = JSON.stringify(key.value); // "001" remains distinct from "1"/1.
      if (rows.has(id)) tableError("TABLE_COMPARISON_DUPLICATE_KEY");
      const numeric = !value.error && (typeof value.value === "number" ||
        typeof value.value === "string" && /^-?\d+(\.\d+)?$/.test(value.value));
      rows.set(id, { row: row.id, value: numeric ? String(value.value) : null });
    }
    return rows;
  };
  const a = read(actual, args.actual), p = read(plan, args.plan);
  let delta = new Decimal(0), matched = 0, unknown = 0, different = 0;
  const differences: unknown[] = [];
  for (const key of Array.from(new Set(Array.from(a.keys()).concat(Array.from(p.keys()))))) {
    const left = a.get(key), right = p.get(key);
    if (!left || !right || left.value === null || right.value === null) {
      unknown++;
      if (differences.length < 100) differences.push({ key: JSON.parse(key), actualRow: left?.row,
        planRow: right?.row, status: !left || !right ? "missing" : "not_measured" });
      continue;
    }
    const d = new Decimal(left.value).minus(right.value); delta = delta.plus(d); matched++;
    if (!d.isZero()) {
      different++;
      if (differences.length < 100) differences.push({ key: JSON.parse(key), actualRow: left.row,
        planRow: right.row, actual: left.value, plan: right.value, delta: d.toFixed(), status: "different" });
    }
  }
  const result = { computedBy: "code", sources: { actual: { ...args.actual, name: actual.name },
    plan: { ...args.plan, name: plan.name } }, matched, different, unknown,
    complete: unknown === 0, deltaForMatched: delta.toFixed(),
    totalDelta: unknown === 0 ? delta.toFixed() : null,
    differences, differencesTruncated: different + unknown > differences.length };
  while (Buffer.byteLength(JSON.stringify(result)) > 20000 && differences.length) {
    differences.pop(); result.differencesTruncated = true;
  }
  return result;
}
