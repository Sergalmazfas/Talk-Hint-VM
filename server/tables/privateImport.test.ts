import { it, expect } from "vitest";
import { readFile } from "node:fs/promises";
import Decimal from "decimal.js";
import { importFile, previewBook } from "./files";
import { XLSX_MIME } from "./limits";
import { Calculator } from "./calculator";

// Opt-in local read only. No real values, file names, row contents or amounts are printed.
// Paths, target and label mapping are supplied at runtime, not committed as private fixtures.
it.skipIf(!process.env.TABLE_PRIVATE_FILE)("private workbook: import, find target and recompute rate without model/cache", async () => {
  const book = await importFile(await readFile(process.env.TABLE_PRIVATE_FILE!), XLSX_MIME, "Private local test");
  expect(previewBook(book).sheets.length).toBeGreaterThan(0);
  const target = process.env.TABLE_PRIVATE_TARGET!;
  const mapping = JSON.parse(process.env.TABLE_PRIVATE_MAPPING!);
  const sheet = book.sheets.find(s => s.rows.some(r => Object.values(r.values).some(v => String(v).includes(target))))!;
  expect(Boolean(sheet)).toBe(true);
  const header = sheet.rows.find(r => Object.values(r.values).includes(mapping.numerator) &&
    Object.values(r.values).includes(mapping.denominator) && Object.values(r.values).includes(mapping.rate))!;
  expect(Boolean(header)).toBe(true);
  const col = (label: string) => Object.keys(header.values).find(k => header.values[k] === label)!;
  const calc = new Calculator(book);
  const targetRow = sheet.rows.find(r => Object.values(r.values).some(v => String(v).includes(target)))!;
  const n = calc.value(sheet.id, targetRow.id, col(mapping.numerator));
  const d = calc.value(sheet.id, targetRow.id, col(mapping.denominator));
  const rate = calc.value(sheet.id, targetRow.id, col(mapping.rate));
  // Boolean assertions intentionally prevent private values leaking in an assertion diff.
  expect(!n.error && !d.error && !rate.error).toBe(true);
  expect(n.value !== null && d.value !== null && rate.value !== null).toBe(true);
  const expected = new Decimal(String(n.value)).div(String(d.value)).toDecimalPlaces(4);
  expect(new Decimal(String(rate.value)).sub(expected).abs().lt("0.01")).toBe(true);
  const prior = sheet.rows.filter(r => r.id !== targetRow.id && Number(r.id.slice(1)) < Number(targetRow.id.slice(1)))
    .map(r => [calc.value(sheet.id, r.id, col(mapping.numerator)), calc.value(sheet.id, r.id, col(mapping.denominator))])
    .filter(pair => pair.every(v => !v.error && v.value !== null && /^-?\d+(\.\d+)?$/.test(String(v.value))) &&
      !new Decimal(String(pair[1].value)).isZero());
  expect(prior.length > 0).toBe(true);
  const priorRate = prior.reduce((s, p) => s.add(String(p[0].value)), new Decimal(0))
    .div(prior.reduce((s, p) => s.add(String(p[1].value)), new Decimal(0)));
  expect(priorRate.isFinite()).toBe(true);
}, 20_000);
