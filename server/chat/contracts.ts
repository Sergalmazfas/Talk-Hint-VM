import { createHash } from "node:crypto";
import { z } from "zod";
import type { ChatPlanAction } from "./plans";
import { phoneContextSchema, type PhoneContext } from "./context";
import type { ChatEvent } from "./results";
import type { MemoryAction } from "./memory/contracts";
import { XLSX_MIME, TABLE_MIMES, TABLE_LIMITS } from "../tables/limits";

export class ChatError extends Error {
  constructor(public code: string, public status = 409) { super(code); }
}
export const requestId = z.string().uuid().transform(v => v.toLowerCase());
export const createConversation = z.object({
  clientRequestId: requestId, title: z.string().trim().min(1).max(100).optional(),
}).strict();
export const sendMessage = z.object({
  clientRequestId: requestId, text: z.string().trim().max(16000),
  attachmentIds: z.array(requestId).max(10).default([]),
  language: z.string().max(24).default("en"),
  context: phoneContextSchema.optional(),
  mode: z.literal("voice").optional(),
}).strict().refine(v => v.text.length > 0 || v.attachmentIds.length > 0);
export const DOCX_MIME = "application/vnd.openxmlformats-officedocument.wordprocessingml.document";
export const uploadAttachment = z.object({
  clientRequestId: requestId, name: z.string().min(1).max(180),
  mimeType: z.enum(["text/plain", "image/png", "image/jpeg", "application/pdf",
    "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet", "text/csv", DOCX_MIME]),
  dataBase64: z.string().min(4).max(13_981_016),
}).strict();
export const MAX_ATTACHMENT_BYTES = 2 * 1024 * 1024;
export const MIME_TYPES = ["text/plain", "image/png", "image/jpeg", "application/pdf", DOCX_MIME, ...TABLE_MIMES];
export type MessageInput = z.infer<typeof sendMessage>;
export type AttachmentInput = z.infer<typeof uploadAttachment>;
export type MessageAttachment = {
  id: string; name: string; mimeType: string; size: number; status: string; downloadUrl: string;
};
export type Message = {
  presentation?: ReturnType<typeof import("./answerPresentation").answerPresentation>;
  id: string; userId: string; conversationId: string; sequence: number;
  clientRequestId: string; role: string; text: string; status: string;
  attachmentIds: string[]; attachments?: MessageAttachment[]; createdAt: string; errorCode?: string | null;
  action?: ChatPlanAction | null;
  memoryAction?: MemoryAction;
  event?: ChatEvent;
  context?: PhoneContext;
  voiceSource?: { persona: "hintfox"; sessionId: string; segmentId: string;
    completeness: "uncertain"; playback: "unverified" | "interrupted" };
};
export type Attachment = {
  id: string; name: string; mimeType: string; size: number; status: string;
  storageKey: string; inputHash: string;
};
export function hash(value: unknown): string {
  // Callers supply fixed-shape records/arrays, never arbitrary JSONB serialization.
  return createHash("sha256").update(JSON.stringify(value)).digest("hex");
}
export function attachmentBytes(input: AttachmentInput): Buffer {
  if (!/^(?:[A-Za-z0-9+/]{4})*(?:[A-Za-z0-9+/]{2}==|[A-Za-z0-9+/]{3}=)?$/.test(input.dataBase64))
    throw new ChatError("INVALID_ATTACHMENT", 400);
  const bytes = Buffer.from(input.dataBase64, "base64");
  const limit = (TABLE_MIMES as readonly string[]).includes(input.mimeType) || input.mimeType === DOCX_MIME
    ? TABLE_LIMITS.bytes : MAX_ATTACHMENT_BYTES;
  if (!bytes.length || bytes.length > limit) throw new ChatError("ATTACHMENT_TOO_LARGE", 413);
  const signature = bytes.subarray(0, 8);
  const valid = input.mimeType === "image/png" ? signature.equals(Buffer.from("89504e470d0a1a0a", "hex"))
    : input.mimeType === "image/jpeg" ? bytes[0] === 255 && bytes[1] === 216 && bytes[2] === 255
    : input.mimeType === "application/pdf" ? bytes.subarray(0, 5).toString() === "%PDF-"
    : input.mimeType === XLSX_MIME || input.mimeType === DOCX_MIME ? bytes[0] === 0x50 && bytes[1] === 0x4b
    : !bytes.includes(0);
  if (!valid) throw new ChatError("INVALID_ATTACHMENT_TYPE", 415);
  if (input.mimeType === "text/plain" || input.mimeType === "text/csv") {
    try { new TextDecoder("utf-8", { fatal: true }).decode(bytes); }
    catch { throw new ChatError("INVALID_TEXT_ENCODING", 415); }
  }
  return bytes;
}
export function safeName(name: string): string {
  return name.replace(/[/\\\u0000-\u001f\u007f]/g, "_").slice(0, 180);
}
export function publicAttachment(a: Attachment): MessageAttachment {
  return { id: a.id, name: a.name, mimeType: a.mimeType, size: a.size, status: a.status,
    downloadUrl: `/api/chat-v1/attachments/${a.id}` };
}
