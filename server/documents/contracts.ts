import { z } from "zod";
import { createHash } from "node:crypto";
import { ChatError } from "../chat/contracts";

export const DOC_MODEL = "gpt-6-sol";
/** Pause paid processing without reverting owner scoping or losing archive access. */
export const documentRecognitionEnabled = () => process.env.CHAT_DOCUMENT_RECOGNITION_ENABLED !== "false";
export const fieldDefinition = z.object({
  id: z.string().regex(/^[a-z][a-zA-Z0-9_]{0,63}$/), label: z.string().min(1).max(100),
  type: z.enum(["string", "number", "date"]), maxLength: z.number().int().min(1).max(2000),
  hint: z.string().max(500), sensitivity: z.enum(["ordinary", "personal", "sensitive"]),
  callDisclosure: z.boolean(), duplicateKey: z.boolean(),
}).strict();
export const documentDefinition = z.object({
  id: z.string().regex(/^[a-z][a-z0-9_]{0,79}$/), version: z.number().int().positive(),
  professionTemplateId: z.string().max(80), title: z.string().min(1).max(120),
  enabled: z.boolean(), category: z.enum(["identity", "cargo", "general"]),
  hint: z.string().max(1500), fields: z.array(fieldDefinition).min(1).max(30),
}).strict().superRefine((v, ctx) => {
  if (new Set(v.fields.map(f => f.id)).size !== v.fields.length)
    ctx.addIssue({ code: "custom", message: "Duplicate catalog field" });
});
export type DocumentDefinition = z.infer<typeof documentDefinition>;
export type DocumentField = {
  value: string | number | null; confidence: number | null; needsReview: boolean;
  warning: string | null; page: number | null; evidence: string | null;
};
export type Extraction = { fields: Record<string, DocumentField>; warnings: string[]; pageCount: number; definition?: DocumentDefinition };
export const digestBytes = (bytes: Buffer) => createHash("sha256").update(bytes).digest("hex");
export const docId = z.string().uuid();
export const batchInput = z.object({ attachmentIds: z.array(docId).min(1).max(10)
  .refine(v => new Set(v).size === v.length) }).strict();
export const selectTypeInput = z.object({ documentId: docId, typeId: z.string().max(80) }).strict();
export const documentControlInput = z.object({
  operation: z.enum(["pin", "unpin", "close", "forget", "restore"]),
}).strict();
export function documentError(error: unknown): string {
  return error instanceof ChatError && /^DOCUMENT_[A-Z_]+$/.test(error.code)
    ? error.code : "DOCUMENT_OPERATION_FAILED";
}
export function normalized(value: unknown) { return String(value ?? "").trim().replace(/[\s-]+/g, "").toLowerCase(); }
export function possibleDuplicate(type: DocumentDefinition, result: Extraction, other: Extraction) {
  const keys = type.fields.filter(f => f.duplicateKey);
  return keys.length > 0 && keys.every(f => result.fields[f.id]?.value != null &&
    normalized(result.fields[f.id].value) === normalized(other.fields[f.id]?.value));
}
export function retentionDue(row: { hidden_at: any; purge_at: any; pinned: boolean; closed_at: any }, now = new Date()) {
  if (row.hidden_at) return !!row.purge_at && new Date(row.purge_at) <= now;
  if (row.pinned || !row.closed_at) return false;
  const deadline = new Date(row.closed_at);
  // Calendar year, not 365 days; leap-day expiration is clamped to Feb 28.
  const month = deadline.getUTCMonth();
  deadline.setUTCFullYear(deadline.getUTCFullYear() + 1);
  if (deadline.getUTCMonth() !== month) deadline.setUTCDate(0);
  return deadline <= now;
}
