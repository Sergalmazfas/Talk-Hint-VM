import { validateBook, type Workbook } from "./contracts";
/** Synthetic, non-personal test data only. */
export function example(): Workbook {
  return validateBook({ name: "Клиенты", sheets: [{ id: "s", name: "Клиенты", columns: [
    { id: "name", name: "Имя", type: "text" }, { id: "phone", name: "Телефон", type: "text" },
    { id: "date", name: "Дата", type: "date" }, { id: "amount", name: "Сумма", type: "number" },
    { id: "mi", name: "Мили", type: "number" },
    { id: "rate", name: "$/mi", type: "number", formula: { op: "div", args: [{ op: "column", column: "amount" }, { op: "column", column: "mi" }] } },
  ], rows: [
    { id: "a", values: { name: "Sample A", phone: "00123", date: "2026-11-09", amount: "0.1", mi: 2 } },
    { id: "b", values: { name: "Sample B", date: "2026-11-16", amount: "0.2", mi: 4 } },
    { id: "c", values: { name: "Sample C", date: "2026-11-17", amount: null, mi: null } },
  ] }], rules: { timezone: "America/Chicago", values: { commission: "0.12", mpg: "6.5" } } });
}
