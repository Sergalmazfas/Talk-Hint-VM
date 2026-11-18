import { pgTable, varchar, text, integer, boolean, timestamp, jsonb, index, uniqueIndex } from "drizzle-orm/pg-core";

export const userWorkbooks = pgTable("user_workbooks", {
  id: varchar("id").primaryKey(), userId: varchar("user_id").notNull(), name: text("name").notNull(),
  scope: text("scope").notNull(), revision: integer("revision").notNull(), hidden: boolean("hidden").notNull().default(false),
  purged: boolean("purged").notNull().default(false), warnings: jsonb("warnings").notNull().default([]),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
}, t => [index("user_workbooks_owner").on(t.userId, t.updatedAt, t.id)]);
export const userWorkbookSheets = pgTable("user_workbook_sheets", {
  workbookId: varchar("workbook_id").notNull(), userId: varchar("user_id").notNull(), id: varchar("id").notNull(),
  position: integer("position").notNull(), name: text("name").notNull(), imported: boolean("imported").notNull().default(false),
}, t => [uniqueIndex("user_workbook_sheets_key").on(t.workbookId, t.id)]);
export const userWorkbookColumns = pgTable("user_workbook_columns", {
  workbookId: varchar("workbook_id").notNull(), userId: varchar("user_id").notNull(), sheetId: varchar("sheet_id").notNull(),
  id: varchar("id").notNull(), position: integer("position").notNull(), definition: jsonb("definition").notNull(),
}, t => [uniqueIndex("user_workbook_columns_key").on(t.workbookId, t.sheetId, t.id)]);
export const userWorkbookRows = pgTable("user_workbook_rows", {
  workbookId: varchar("workbook_id").notNull(), userId: varchar("user_id").notNull(), sheetId: varchar("sheet_id").notNull(),
  id: varchar("id").notNull(), position: integer("position").notNull(), data: jsonb("data").notNull(),
}, t => [uniqueIndex("user_workbook_rows_key").on(t.workbookId, t.sheetId, t.id)]);
export const userWorkbookRules = pgTable("user_workbook_rules", {
  workbookId: varchar("workbook_id").primaryKey(), userId: varchar("user_id").notNull(), definition: jsonb("definition").notNull(),
});
export const userWorkbookChanges = pgTable("user_workbook_changes", {
  id: varchar("id").primaryKey(), workbookId: varchar("workbook_id").notNull(), userId: varchar("user_id").notNull(),
  requestId: varchar("request_id").notNull(), inputHash: text("input_hash").notNull(), revision: integer("revision").notNull(),
  source: jsonb("source").notNull(), before: jsonb("before"), after: jsonb("after"),
  undoneBy: varchar("undone_by"),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
}, t => [uniqueIndex("user_workbook_changes_request").on(t.userId, t.requestId),
  index("user_workbook_changes_history").on(t.userId, t.workbookId, t.revision)]);
export const userWorkbookJobs = pgTable("user_workbook_jobs", {
  id: varchar("id").primaryKey(), userId: varchar("user_id").notNull(), requestId: varchar("request_id").notNull(),
  inputHash: text("input_hash").notNull(), kind: text("kind").notNull(), status: text("status").notNull(),
  input: jsonb("input").notNull(), result: jsonb("result"), errorCode: text("error_code"),
  leaseUntil: timestamp("lease_until", { withTimezone: true }),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
}, t => [uniqueIndex("user_workbook_jobs_request").on(t.userId, t.requestId),
  index("user_workbook_jobs_queue").on(t.status, t.createdAt)]);
export const workbookTemplates = pgTable("workbook_templates", {
  id: varchar("id").primaryKey(), professionId: varchar("profession_id"), name: text("name").notNull(),
  definition: jsonb("definition").notNull(), version: integer("version").notNull(),
});
