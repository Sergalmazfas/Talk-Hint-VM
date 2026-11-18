import { describe, it, expect } from "vitest";
import { validateBook, changeSchema, cargoRowContract, type Workbook } from "./contracts";
import { Calculator, queryBook, weekKey } from "./calculator";
import { applyChange } from "./mutations";
import { parseFormula } from "./formula";

import { example } from "./fixtures";
describe("User tables: generic data + safe calculations", () => {
  it("creates arbitrary client columns, not a driver-only template", () => {
    expect(example().sheets[0].columns.slice(0, 4).map(c => c.name)).toEqual(["Имя", "Телефон", "Дата", "Сумма"]);
    expect(example().sheets[0].rows[0].values.phone).toBe("00123");
  });
  it("calculates exact decimal totals in code; empty differs from zero", () => {
    const b = example();
    const r = queryBook(b, { sheetId: "s", metrics: [{ name: "sum", op: "sum", column: "amount" }] });
    expect(r.totals[0].metrics.sum).toBe("0.3");
    expect(new Calculator(b).value("s", "c", "rate").value).toBeNull();
    b.sheets[0].rows[2].values = { amount: 0, mi: 1 };
    expect(new Calculator(b).value("s", "c", "rate").value).toBe("0");
  });
  it("reports divide by zero, broken references and cycles, no invented values", () => {
    const b = example(); b.sheets[0].rows[0].values.mi = 0;
    expect(new Calculator(b).value("s", "a", "rate").error).toBe("DIVISION_BY_ZERO");
    b.sheets[0].columns[5].formula = { op: "column", column: "rate" };
    expect(new Calculator(b).value("s", "a", "rate").error).toBe("CIRCULAR_REFERENCE");
    expect(new Calculator(b).value("wrong", "a", "amount").error).toBe("BROKEN_REFERENCE");
  });
  it("ratio uses paired observations, not average of ratios or empty as zero", () => {
    const b = example(); b.sheets[0].rows[2].values.mi = 100;
    const r = queryBook(b, { sheetId: "s", metrics: [{ name: "rate", op: "ratio", column: "amount", denominator: "mi" }] });
    expect(r.totals[0].metrics.rate).toBe("0.05");
    expect(r.calculatedBy).toBe("code");
  });
  it("compares selected trip against older rows with explicit basis", () => {
    const b = example();
    expect(queryBook(b, { sheetId: "s", filters: [{ column: "date", op: "lt", value: "2026-11-16" }],
      metrics: [{ name: "prior", op: "ratio", column: "amount", denominator: "mi" }] }).totals[0].metrics.prior).toBe("0.05");
    expect(queryBook(b, { sheetId: "s", filters: [{ column: "name", op: "eq", value: "Sample B" }] }).rows).toHaveLength(1);
  });
  it("groups Monday-Sunday using user date and timezone, and month independently", () => {
    expect(weekKey("2026-11-15", "America/Chicago", 1)).toBe("2026-11-09");
    const weeks = queryBook(example(), { sheetId: "s", groupBy: { column: "date", period: "week" } });
    expect(weeks.totals.map(t => t.group)).toEqual(["2026-11-09", "2026-11-16"]);
    const months = queryBook(example(), { sheetId: "s", groupBy: { column: "date", period: "month" } });
    expect(months.totals[0].group).toBe("2026-11");
  });
  it("stable IDs survive rename and incremental row correction", () => {
    const book = { ...example(), id: "book", revision: 1, hidden: false, purged: false };
    const next = applyChange(book, changeSchema.parse({ op: "patch_row", sheetId: "s", rowId: "a", values: { amount: 12 } }));
    expect(next.sheets[0].rows[0].values.phone).toBe("00123");
    const renamed = applyChange({ ...next, id: "book", revision: 2 }, changeSchema.parse({ op: "update_column", sheetId: "s",
      column: { id: "amount", name: "Доход", type: "number" } }));
    expect(new Calculator(renamed).value("s", "a", "rate").value).toBe("6");
  });
  it("explicit correction overrides a computed cell without discarding its column formula", () => {
    const book = { ...example(), id: "book", revision: 1, hidden: false, purged: false };
    const b = applyChange(book, { op: "patch_row", sheetId: "s", rowId: "a", values: { rate: 3 } });
    expect(new Calculator(b).value("s", "a", "rate").value).toBe(3);
    expect(new Calculator(b).value("s", "b", "rate").value).toBe("0.05");
  });
  it("shows measured coverage and refuses partial aggregates from formula errors", () => {
    const b = example();
    expect(queryBook(b, { sheetId: "s", columns: [], metrics: [{ name: "sum", op: "sum", column: "amount" }] })
      .totals[0].coverage.sum).toEqual({ measured: 2, missing: 1, errors: 0 });
    b.sheets[0].rows[0].values.mi = 0;
    const r = queryBook(b, { sheetId: "s", columns: [], metrics: [{ name: "rate", op: "mean", column: "rate" }] });
    expect(r.totals[0].metrics.rate).toBeNull();
    expect(r.totals[0].coverage.rate.errors).toBeGreaterThan(0);
  });
  it("date-only user dates do not change day in UTC+14", () => {
    expect(weekKey("2026-11-15", "Pacific/Kiritimati", 1)).toBe("2026-11-09");
  });
  it("hides reversibly; blocks editing hidden tables and premature final purge", () => {
    const book = { ...example(), id: "book", revision: 1, hidden: false, purged: false };
    expect(() => applyChange(book, { op: "purge" })).toThrow("TABLE_HIDE_BEFORE_PURGE");
    const hidden = applyChange(book, { op: "hide" });
    expect(hidden.hidden).toBe(true);
    expect(() => applyChange({ ...hidden, id: "book", revision: 2 }, { op: "rename", name: "x" })).toThrow("TABLE_HIDDEN");
    expect(applyChange({ ...hidden, id: "book", revision: 2 }, { op: "restore" }).hidden).toBe(false);
  });
  it("rejects duplicate ids, invalid types and 101 columns", () => {
    const b = example(); b.sheets[0].rows.push(b.sheets[0].rows[0]);
    expect(() => validateBook(b)).toThrow("TABLE_DUPLICATE_ID");
    const c = example(); c.sheets[0].rows[0].values.amount = "not money";
    expect(() => validateBook(c)).toThrow("TABLE_VALUE_TYPE");
    const d = example(); d.sheets[0].columns = Array.from({ length: 101 }, (_, i) => ({ id: `c${i}`, name: `C${i}`, type: "text" }));
    expect(() => validateBook(d)).toThrow();
  });
  it("rejects query SQL/owner overrides and unknown columns", () => {
    expect(() => queryBook(example(), { sheetId: "s", userId: "other", sql: "SELECT *" })).toThrow();
    expect(() => queryBook(example(), { sheetId: "s", filters: [{ column: "missing", op: "eq", value: 1 }] })).toThrow("TABLE_UNKNOWN_COLUMN");
  });
  it("cargo boundary is a versioned contract, not an enabled ingest path", () => {
    expect(cargoRowContract.safeParse({ version: 1 }).success).toBe(false);
  });
  it.each(["=WEBSERVICE(\"https://example.invalid\")", "=eval(1)", "='[external.xlsx]A'!A1", "=A1.constructor()"])(
    "never executes arbitrary formula %s", formula => {
      expect(() => parseFormula(formula, "s", {})).toThrow();
    });
  it("parses allowed Excel formulas to native AST, including cross-sheet ranges and branches", () => {
    const b = validateBook({ name: "Test", sheets: [{ id: "s", name: "Raw", columns: ["A", "B", "C"].map(id => ({ id, name: id, type: "number" })),
      rows: [
        { id: "r1", values: { A: "0.1", B: "0.2" }, formulas: { C: parseFormula("ROUND(SUM(A1:B1),2)", "s", {}) } },
        { id: "r2", values: { A: "0.3" }, formulas: { C: parseFormula('IF(A2="","",A2/C1)', "s", {}) } },
      ] }], rules: {} });
    expect(new Calculator(b).value("s", "r1", "C").value).toBe("0.3");
    expect(new Calculator(b).value("s", "r2", "C").value).toBe("1");
    expect(parseFormula("'Raw'!$A$1:$B$2", "s", { Raw: "s" }).op).toBe("range");
  });
});
