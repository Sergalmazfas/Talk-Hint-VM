import { z } from "zod";

export const LAB_BASE = "/api/admin/chat-lab";
export const labTrack = z.enum(["text", "agata-text"]);
export const labModel = z.enum(["gpt-6-sol", "gpt-5.6-terra", "claude-sonnet-5-5", "claude-opus-5-5", "gemini-2.5-flash"]);
export const evidence = z.object({ id: z.string().min(1).max(160), text: z.string().max(16000) }).strict();
export const expected = z.object({
  contains: z.array(z.string().min(1).max(300)).max(30).default([]),
  excludes: z.array(z.string().min(1).max(300)).max(30).default([]),
  facts: z.array(z.object({ value: z.string().min(1).max(300), sourceId: z.string().min(1).max(160) }).strict()).max(30).default([]),
  calculations: z.array(z.object({
    left: z.string().max(40), right: z.string().max(40), operation: z.enum(["+", "-", "*", "/"]),
    sourceIds: z.array(z.string().max(160)).min(1).max(10), result: z.string().max(40), unit: z.string().max(40),
  }).strict()).max(10).default([]),
}).strict();
export const labCaseInput = z.object({
  name: z.string().trim().min(1).max(180), version: z.number().int().positive(),
  scope: z.enum(["synthetic", "private"]), status: z.enum(["draft", "ready"]),
  source: z.string().min(1).max(1000),
  profile: z.record(z.unknown()).default({}), profession: z.record(z.unknown()).default({}),
  sources: z.array(evidence).max(40).default([]),
  attachments: z.array(z.object({
    id: z.string().min(1).max(160), sha256: z.string().regex(/^[a-f0-9]{64}$/),
    recognitionVersion: z.string().min(1).max(100), catalogVersion: z.string().min(1).max(100),
    extractionHash: z.string().regex(/^[a-f0-9]{64}$/), extraction: z.record(z.unknown()),
  }).strict()).max(10).default([]),
  steps: z.array(z.object({ user: z.string().min(1).max(16000), expected }).strict()).min(1).max(20),
  places: z.array(z.record(z.unknown())).max(20).default([]),
}).strict();
export const tariff = z.object({
  inputPerMillion: z.number().finite().nonnegative().max(1000),
  outputPerMillion: z.number().finite().nonnegative().max(1000),
  source: z.string().min(1).max(500), confirmedAt: z.string().datetime(),
}).strict();
export const labVariantInput = z.object({
  name: z.string().trim().min(1).max(160), model: labModel, track: labTrack,
  promptKind: z.enum(["baseline", "draft"]), draft: z.string().max(30000).default(""),
  language: z.enum(["ru", "en", "es"]).default("ru"),
  tariff, maxOutputTokens: z.number().int().min(128).max(6000).default(1600),
}).strict();
export const runSelection = z.object({
  caseIds: z.array(z.string().uuid()).min(1).max(10),
  variantIds: z.array(z.string().uuid()).min(1).max(4),
  judgeVariantId: z.string().uuid().nullable().default(null),
}).strict().refine(x => new Set(x.caseIds).size === x.caseIds.length && new Set(x.variantIds).size === x.variantIds.length, "Повторяющийся выбор");
export const startRun = z.object({
  selection: runSelection, quoteHash: z.string().regex(/^[a-f0-9]{64}$/),
  consent: z.literal(true), promptReviewed: z.literal(true),
  idempotencyKey: z.string().uuid(),
}).strict();
export type LabCase = z.infer<typeof labCaseInput>;
export type LabVariantInput = z.infer<typeof labVariantInput>;
export type LabSelection = z.infer<typeof runSelection>;
export type LabVariant = LabVariantInput & {
  instructions: string; tools: LabTool[]; runtimeHash: string; historyLimit: number; maxHistoryMessages: number;
  fidelity: string; snapshots: Record<string, unknown>;
};
export type LabTool = { type: "function"; name: string; description?: string; parameters: Record<string, any>; strict?: boolean };
export type LabEntity<T> = { id: string; hash: string; payload: T; created_at: string };
export type LabUsage = { input: number; output: number; raw: unknown };
export type LabCall = { id: string; name: string; args: Record<string, unknown> };
export type LabMessage = { role: "user" | "assistant" | "tool"; text: string; calls?: LabCall[]; callId?: string; wire?: unknown[] };
export type LabReply = { text: string; calls: LabCall[]; usage?: LabUsage; requestId?: string; complete: boolean; wire?: unknown[] };
export type LabRun = {
  id: string; hash: string; status: string; payload: any; budget_micros: number; held_micros: number;
  spent_micros: number; created_at: string; updated_at: string;
};
export type LabQuote = {
  hash: string; selection: LabSelection; estimatedMicros: number; capMicros: number;
  fits: boolean; rounds: number; notes: string[];
};
export type LabStatus = {
  enabled: boolean; paidEnabled: boolean; environment: string; scope: string;
  roles: { launch: string; qa: string; acceptance: string; release: string };
};
