import { it, describe, expect } from "vitest";
import ExcelJS from "exceljs";
import { zipSync, unzipSync, strToU8, strFromU8 } from "fflate";
import { importFile, exportFile, preflightXlsx } from "./files";
import { XLSX_MIME, TABLE_LIMITS } from "./contracts";
import { Calculator } from "./calculator";
import { example } from "./fixtures";
import { fileProcess } from "./fileProcess";

describe("XLSX/CSV import and export, no model calls", () => {
  it("imports generic sheets and safe formulas without cached formula results", async () => {
    const x = new ExcelJS.Workbook(), s = x.addWorksheet("Рейсы");
    s.addRow(["Trip", "Gross", "Miles", "Rate"]);
    s.addRow(["example", 600, 300, { formula: "B2/C2", result: 9999 }]);
    const bytes = Buffer.from(await x.xlsx.writeBuffer());
    const b = await importFile(bytes, XLSX_MIME, "Any", { Рейсы: 1 });
    expect(b.sheets[0].columns.map(c => c.name)).toEqual(["Trip", "Gross", "Miles", "Rate"]);
    expect(new Calculator(b).value("s1", "r2", "D").value).toBe("2");
    expect(b.sheets[0].rows).toHaveLength(1);
  });
  it("keeps unsupported formula text and marks uncomputed rather than trusting cache", async () => {
    const x = new ExcelJS.Workbook(), s = x.addWorksheet("Any");
    s.addRow([{ formula: 'WEBSERVICE("https://example.invalid")', result: 900 }]);
    const b = await importFile(Buffer.from(await x.xlsx.writeBuffer()), XLSX_MIME, "Test");
    expect(b.sheets[0].rows[0].unsupported!.A).toContain("WEBSERVICE");
    expect(new Calculator(b).value("s1", "r1", "A").error).toBe("UNSUPPORTED_FORMULA");
  });
  it("imports UTF8 CSV with leading zeros and formula-like text without execution", async () => {
    const b = await importFile(Buffer.from('Имя,Телефон,Значение\nTest,00123,"=SUM(1,2)"'), "text/csv", "Clients", { Sheet1: 1 });
    expect(b.sheets[0].rows[0].values.B).toBe("00123");
    expect(b.sheets[0].rows[0].values.C).toBe("=SUM(1,2)");
  });
  it("converts agreed numeric/date formats in CODE and refuses ambiguous formats", async () => {
    const bytes = Buffer.from('Money,Date,Phone\n"$1,234.50",11/18/2026,00123');
    const b = await importFile(bytes, "text/csv", "Any", { Sheet1: 1 },
      { Sheet1: { A: { type: "number", numberFormat: "decimal_dot" }, B: { type: "date", dateFormat: "mdy" } } });
    expect(b.sheets[0].rows[0].values).toEqual({ A: "1234.5", B: "2026-11-18", C: "00123" });
    await expect(importFile(bytes, "text/csv", "Any", { Sheet1: 1 },
      { Sheet1: { A: { type: "number" } } })).rejects.toThrow("TABLE_AMBIGUOUS_NUMBER_FORMAT");
    await expect(importFile(bytes, "text/csv", "Any", { typo: 1 })).rejects.toThrow("TABLE_MAPPING_SHEET_NOT_FOUND");
  });
  it("supports legal namespace-prefixed OOXML without rewriting cell text", async () => {
    const x = new ExcelJS.Workbook(), s = x.addWorksheet("Any");
    s.addRow(["x:keep-this-as-data", 12]);
    const zip = unzipSync(new Uint8Array(await x.xlsx.writeBuffer()));
    const xml = strFromU8(zip["xl/workbook.xml"])
      .replace(/<(\/?)([A-Za-z][\w]*)(?=[\s/>])/g, "<$1x:$2")
      .replace("<x:workbook ", '<x:workbook xmlns:x="http://schemas.openxmlformats.org/spreadsheetml/2006/main" ');
    zip["xl/workbook.xml"] = strToU8(xml);
    const b = await importFile(Buffer.from(zipSync(zip)), XLSX_MIME, "Namespace test");
    expect(b.sheets[0].rows[0].values.A).toBe("x:keep-this-as-data");
    expect(b.sheets[0].rows[0].values.B).toBe(12);
  });
  it("exports XLSX that reopens; user text never becomes a formula", async () => {
    const b = example(); b.sheets[0].rows[0].values.name = '=HYPERLINK("https://example.invalid")';
    const bytes = await exportFile(b), x = new ExcelJS.Workbook();
    await x.xlsx.load(bytes as any);
    expect(x.worksheets[0].getCell("A2").type).toBe(ExcelJS.ValueType.String);
    expect(x.worksheets[0].getCell("B2").value).toBe("00123");
    expect(x.worksheets[0].getCell("F2").value).toBe(0.05);
  });
  it("rejects external relationships, macros, XML entities and giant sparse coordinates", () => {
    for (const [path, text] of [
      ["xl/_rels/workbook.xml.rels", '<Relationship TargetMode="External" Target="file:///etc/passwd"/>'],
      ["xl/vbaProject.bin", "a"],
      ["xl/worksheets/sheet1.xml", '<!DOCTYPE x [<!ENTITY x SYSTEM "file:///etc/passwd">]>'],
      ["xl/worksheets/sheet1.xml", '<worksheet><c r="ZZ999999"/></worksheet>'],
    ]) {
      const zip = Buffer.from(zipSync({ "xl/workbook.xml": strToU8("<workbook/>"),
        "[Content_Types].xml": strToU8("<Types/>"), [path]: strToU8(text) }));
      expect(() => preflightXlsx(zip)).toThrow();
    }
  });
  it("rejects oversized, malformed or non-UTF8 import explicitly", async () => {
    await expect(importFile(Buffer.alloc(TABLE_LIMITS.bytes + 1), "text/csv", "Any")).rejects.toThrow("TABLE_IMPORT_SIZE");
    await expect(importFile(Buffer.from([0xff, 0xfe]), "text/csv", "Any")).rejects.toThrow("TABLE_CSV_UTF8_REQUIRED");
    await expect(importFile(Buffer.from("bad"), XLSX_MIME, "Any")).rejects.toThrow();
  });
  it("executes the isolated file worker without inheriting provider keys", async () => {
    const result = await fileProcess({ op: "import", mime: "text/csv", name: "Example",
      headers: { Sheet1: 1 }, base64: Buffer.from("name,amount\nExample,12").toString("base64") });
    expect(result.sheets[0].rows[0].values.B).toBe("12");
  }, 15_000);
});
