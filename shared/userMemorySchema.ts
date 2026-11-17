import { pgTable, varchar, text, jsonb, timestamp, index, primaryKey } from "drizzle-orm/pg-core";

// Additive only. Never create schema on server startup.
export const userMemoryStates = pgTable("user_memory_states", {
  userId: varchar("user_id").notNull(), kind: text("kind").notNull(), recordId: varchar("record_id").notNull(),
  state: jsonb("state").notNull(), updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
}, t => ({ key: primaryKey({ columns: [t.userId, t.kind, t.recordId] }) }));
export const userMemoryProposals = pgTable("user_memory_proposals", {
  id: varchar("id").primaryKey(), userId: varchar("user_id").notNull(),
  conversationId: varchar("conversation_id").notNull(), messageId: varchar("message_id").notNull(),
  memoryHash: text("memory_hash").notNull(), patches: jsonb("patches").notNull(),
  status: text("status").notNull().default("proposed"),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  expiresAt: timestamp("expires_at", { withTimezone: true }).notNull(),
}, t => ({ owner: index("user_memory_proposals_owner").on(t.userId, t.conversationId, t.messageId) }));
export const userMemoryVersions = pgTable("user_memory_versions", {
  id: varchar("id").primaryKey(), userId: varchar("user_id").notNull(), kind: text("kind").notNull(),
  recordId: varchar("record_id").notNull(), proposalId: varchar("proposal_id"),
  before: jsonb("before"), after: jsonb("after"), createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
}, t => ({ record: index("user_memory_versions_record").on(t.userId, t.kind, t.recordId, t.createdAt) }));
export const professionTemplates = pgTable("profession_templates", {
  id: varchar("id").primaryKey(), version: text("version").notNull(), definition: jsonb("definition").notNull(),
});
