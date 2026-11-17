import { pgTable, text, integer, jsonb, timestamp, uniqueIndex, index, foreignKey } from "drizzle-orm/pg-core";
import { sql } from "drizzle-orm";
import { chatConversations } from "./chatSchema";

/** Additive schema, applied to Dev explicitly and to production only by owner Publish. */
export const chatAgataAgents = pgTable("chat_agata_agents", {
  origin: text("origin").primaryKey(),
  agentId: text("agent_id").notNull(),
  configHash: text("config_hash").notNull(),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
});
export const chatAgataSessions = pgTable("chat_agata_sessions", {
  id: text("id").primaryKey(),
  userId: text("user_id").notNull(),
  conversationId: text("conversation_id").notNull(),
  requestId: text("request_id").notNull(),
  ticketHash: text("ticket_hash").notNull(),
  day: text("day").notNull(),
  state: text("state").notNull(),
  agentId: text("agent_id").notNull(),
  callId: text("call_id"),
  maxSeconds: integer("max_seconds").notNull(),
  reserveMicroUsd: integer("reserve_micro_usd").notNull(),
  billedMilliseconds: integer("billed_milliseconds"),
  providerCost: jsonb("provider_cost"),
  endReason: text("end_reason"),
  evidence: jsonb("evidence").notNull().default({}),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  endedAt: timestamp("ended_at", { withTimezone: true }),
}, t => [uniqueIndex("chat_agata_request").on(t.userId, t.requestId),
  uniqueIndex("chat_agata_ticket").on(t.ticketHash),
  uniqueIndex("chat_agata_one_unsettled").on(t.userId).where(sql`${t.state}<>'ended'`),
  foreignKey({ name: "chat_agata_owned_conversation", columns: [t.conversationId, t.userId],
    foreignColumns: [chatConversations.id, chatConversations.userId] }).onDelete("cascade"),
  index("chat_agata_day").on(t.userId, t.day)]);
