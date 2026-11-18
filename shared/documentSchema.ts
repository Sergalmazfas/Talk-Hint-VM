import { pgTable, varchar, text, jsonb, timestamp, boolean, integer, uniqueIndex, index } from "drizzle-orm/pg-core";

export const documentTypes = pgTable("document_types", {
  id: varchar("id").notNull(), version: integer("version").notNull(),
  userId: varchar("user_id"),
  definition: jsonb("definition").notNull(),
}, t => [uniqueIndex("document_types_version").on(t.id, t.version),
  index("document_types_owner").on(t.userId)]);
export const userDocuments = pgTable("user_documents", {
  id: varchar("id").primaryKey(), userId: varchar("user_id").notNull(),
  contentHash: text("content_hash").notNull(), status: text("status").notNull(),
  typeId: text("type_id"), typeVersion: integer("type_version"),
  classification: jsonb("classification"), result: jsonb("result"), savedResult: jsonb("saved_result"),
  revision: varchar("revision").notNull(), errorCode: text("error_code"),
  leaseUntil: timestamp("lease_until", { withTimezone: true }),
  pinned: boolean("pinned").notNull().default(false),
  closedAt: timestamp("closed_at", { withTimezone: true }),
  hiddenAt: timestamp("hidden_at", { withTimezone: true }),
  purgeAt: timestamp("purge_at", { withTimezone: true }),
  fileDeletedAt: timestamp("file_deleted_at", { withTimezone: true }),
  fileDeletionStartedAt: timestamp("file_deletion_started_at", { withTimezone: true }),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
}, t => [uniqueIndex("user_documents_bytes").on(t.userId, t.contentHash),
  index("user_documents_owner").on(t.userId, t.createdAt)]);
export const documentFiles = pgTable("document_files", {
  userId: varchar("user_id").notNull(), documentId: varchar("document_id").notNull(),
  attachmentId: varchar("attachment_id").notNull(),
}, t => [uniqueIndex("document_files_attachment").on(t.attachmentId)]);
export const documentAttempts = pgTable("document_attempts", {
  id: varchar("id").primaryKey(), userId: varchar("user_id").notNull(),
  documentId: varchar("document_id").notNull(), stage: text("stage").notNull(),
  model: text("model").notNull(), status: text("status").notNull(),
  requestId: text("request_id"), usage: jsonb("usage"), costMicro: integer("cost_micro"),
  errorCode: text("error_code"),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
}, t => [index("document_attempts_owner").on(t.userId, t.createdAt)]);
export const documentVersions = pgTable("document_versions", {
  id: varchar("id").primaryKey(), userId: varchar("user_id").notNull(),
  documentId: varchar("document_id").notNull(), proposalId: varchar("proposal_id").notNull(),
  before: jsonb("before"), after: jsonb("after"),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
}, t => [index("document_versions_owner").on(t.userId, t.documentId)]);
