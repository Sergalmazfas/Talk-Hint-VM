import { pgTable, text, integer, jsonb, timestamp, index, unique, uniqueIndex, foreignKey } from "drizzle-orm/pg-core";

const entity = () => ({
  id: text("id").primaryKey(), ownerId: text("owner_id").notNull(), hash: text("hash").notNull(),
  payload: jsonb("payload").notNull(), createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
});
export const chatLabCases = pgTable("chat_lab_cases", entity(), t => [
  uniqueIndex("chat_lab_cases_owner_hash").on(t.ownerId, t.hash),
]);
export const chatLabVariants = pgTable("chat_lab_variants", entity(), t => [
  uniqueIndex("chat_lab_variants_owner_hash").on(t.ownerId, t.hash),
]);
export const chatLabRuns = pgTable("chat_lab_runs", {
  ...entity(), status: text("status").notNull(), budgetMicros: integer("budget_micros").notNull(),
  heldMicros: integer("held_micros").notNull().default(0), spentMicros: integer("spent_micros").notNull().default(0),
  leaseUntil: timestamp("lease_until", { withTimezone: true }),
  updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
// Publish must declare this identity inside CREATE TABLE, before child FKs.
// A standalone redundant unique index was omitted from the initial Publish diff.
}, t => [unique("chat_lab_runs_owner_id").on(t.ownerId, t.id),
  uniqueIndex("chat_lab_runs_owner_key").on(t.ownerId, t.hash),
  index("chat_lab_runs_owner_date").on(t.ownerId, t.createdAt)]);
const child = () => ({ ...entity(), runId: text("run_id").notNull() });
export const chatLabTurns = pgTable("chat_lab_turns", child(), t => [
  foreignKey({ name: "chat_lab_turns_owner_id_run_id_fkey", columns: [t.ownerId, t.runId], foreignColumns: [chatLabRuns.ownerId, chatLabRuns.id] }),
  index("chat_lab_turns_run").on(t.ownerId, t.runId),
]);
export const chatLabEvaluations = pgTable("chat_lab_evaluations", child(), t => [
  foreignKey({ name: "chat_lab_evaluations_owner_id_run_id_fkey", columns: [t.ownerId, t.runId], foreignColumns: [chatLabRuns.ownerId, chatLabRuns.id] }),
  index("chat_lab_evaluations_run").on(t.ownerId, t.runId),
]);
export const chatLabReviews = pgTable("chat_lab_reviews", child(), t => [
  foreignKey({ name: "chat_lab_reviews_owner_id_run_id_fkey", columns: [t.ownerId, t.runId], foreignColumns: [chatLabRuns.ownerId, chatLabRuns.id] }),
  index("chat_lab_reviews_run").on(t.ownerId, t.runId),
]);
export const chatLabCharges = pgTable("chat_lab_charges", {
  ...child(), status: text("status").notNull(), amountMicros: integer("amount_micros").notNull(),
}, t => [
  foreignKey({ name: "chat_lab_charges_owner_id_run_id_fkey", columns: [t.ownerId, t.runId], foreignColumns: [chatLabRuns.ownerId, chatLabRuns.id] }),
  index("chat_lab_charges_run").on(t.ownerId, t.runId),
]);
