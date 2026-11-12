import { pgTable, text, integer, timestamp, jsonb, uniqueIndex } from "drizzle-orm/pg-core";

// Additive Dev schema. Never created at application startup or in production scripts.
export const chatVoiceDays = pgTable("chat_voice_days", {
  key: text("key").primaryKey(),
  userId: text("user_id").notNull(),
  day: text("day").notNull(),
  reservedMicroUsd: integer("reserved_micro_usd").notNull().default(0),
  blocked: integer("blocked").notNull().default(0),
  alertState: text("alert_state").notNull().default("not_needed"),
  alertProviderId: text("alert_provider_id"),
  updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
}, t => [uniqueIndex("chat_voice_days_owner_day").on(t.userId, t.day)]);

export const chatVoiceRequests = pgTable("chat_voice_requests", {
  id: text("id").primaryKey(),
  userId: text("user_id").notNull(),
  day: text("day").notNull(),
  resourceKey: text("resource_key").notNull(),
  offset: integer("text_offset").notNull(),
  inputHash: text("input_hash").notNull(),
  characters: integer("characters").notNull(),
  reservedMicroUsd: integer("reserved_micro_usd").notNull(),
  state: text("state").notNull(),
  providerId: text("provider_id"),
  providerCharacterCost: text("provider_character_cost"),
  firstByteMs: integer("first_byte_ms"),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
}, t => [uniqueIndex("chat_voice_requests_segment").on(t.userId, t.resourceKey, t.offset)]);

export const chatVoiceLatency = pgTable("chat_voice_latency", {
  id: text("id").primaryKey(),
  userId: text("user_id").notNull(),
  messageId: text("message_id").notNull(),
  measurements: jsonb("measurements").notNull(),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
});
