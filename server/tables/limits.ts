// Dependency-free: shared with attachment validation, must not import chat contracts.
export const TABLE_LIMITS = { bytes: 10 * 1024 * 1024, sheets: 20, columns: 100, rows: 50_000 } as const;
export const XLSX_MIME = "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet";
export const TABLE_MIMES = [XLSX_MIME, "text/csv"] as const;
export const tablesEnabled = () => process.env.CHAT_TABLES_ENABLED !== "false";
