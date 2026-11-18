import { ZodError } from "zod";
import { ChatError } from "../contracts";

export const MAX_HISTORY_READS = 3;
export const MAX_MEMORY_PROPOSALS = 1;
type BlockReason = "reader_missing" | "read_limit" | "read_failed" | "writes_disabled"
  | "proposal_limit" | "plan_correction";
export type SavedToolDiagnostic = {
  round: number;
  phase: "availability" | "tool_selected" | "tool_result" | "tool_rejected";
  tool?: string;
  requestId?: string | null;
  outcome?: "ok" | "error" | "cancelled";
  errorCode?: string;
  historyReads?: number;
  memoryProposals?: number;
  historyAvailable?: boolean;
  historyBlockedBy?: BlockReason[];
  memoryProposalAvailable?: boolean;
  memoryProposalBlockedBy?: BlockReason[];
};
export function savedToolPolicy(state: {
  reader: boolean; writesEnabled: boolean; historyReads: number; historyFailed: boolean;
  memoryProposals: number; correctionUsed: boolean;
}) {
  const historyBlockedBy: BlockReason[] = [], memoryProposalBlockedBy: BlockReason[] = [];
  if (!state.reader) { historyBlockedBy.push("reader_missing"); memoryProposalBlockedBy.push("reader_missing"); }
  if (state.historyReads >= MAX_HISTORY_READS) historyBlockedBy.push("read_limit");
  if (state.historyFailed) historyBlockedBy.push("read_failed");
  if (!state.writesEnabled) memoryProposalBlockedBy.push("writes_disabled");
  if (state.memoryProposals >= MAX_MEMORY_PROPOSALS) memoryProposalBlockedBy.push("proposal_limit");
  // Preserve the existing isolated call-plan correction path.
  if (state.correctionUsed) { historyBlockedBy.push("plan_correction"); memoryProposalBlockedBy.push("plan_correction"); }
  return { historyAvailable: !historyBlockedBy.length, historyBlockedBy,
    memoryProposalAvailable: !memoryProposalBlockedBy.length, memoryProposalBlockedBy };
}
// Never log or return arbitrary exception messages/codes, SQL, tool arguments or user data.
const SAFE_ERROR_CODES = new Set([
  "NOT_FOUND", "INVALID_HISTORY_REQUEST", "PROFILE_CARDS_STORAGE_UNAVAILABLE",
  "MEMORY_CONFLICT", "MEMORY_DESCRIPTION_REQUIRED", "MEMORY_EMPTY_PROPOSAL",
  "MEMORY_HASH_MISMATCH", "MEMORY_PREVIOUS_PROFESSION_REQUIRED", "MEMORY_PROPOSAL_ALREADY_EXISTS",
  "MEMORY_READ_ONLY", "MEMORY_REPLY_NOT_READY", "MEMORY_SOURCE_INVALID", "MEMORY_TARGET_REQUIRED",
  "MEMORY_TEMPLATE_FIELD_INVALID", "MEMORY_TEMPLATE_NOT_FOUND", "MEMORY_USE_PROFESSION_TEMPLATE",
  "MEMORY_VERSION_NOT_FOUND", "MEMORY_WORK_CARD_REQUIRED",
  "DOCUMENT_USE_DOCUMENT_CONTROLS", "DOCUMENT_SOURCE_INVALID", "DOCUMENT_EXPLICIT_TYPE_REQUIRED",
  "DOCUMENT_TYPE_NOT_PENDING", "DOCUMENT_USER_BUSY", "DOCUMENT_HOURLY_LIMIT", "DOCUMENT_MODEL_INCOMPLETE",
  "DOCUMENT_MODEL_FORMAT", "DOCUMENT_MODEL_REQUEST_FAILED", "DOCUMENT_TYPE_DISABLED", "DOCUMENT_FILE_UNAVAILABLE",
]);
export function safeSavedToolError(error: unknown, proposal: boolean) {
  if (error instanceof ChatError && SAFE_ERROR_CODES.has(error.code)) return error.code;
  if (error instanceof SyntaxError || error instanceof ZodError) return "INVALID_TOOL_ARGUMENTS";
  return proposal ? "MEMORY_PROPOSAL_UNAVAILABLE" : "HISTORY_UNAVAILABLE";
}
