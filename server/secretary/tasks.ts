import { SECRETARY_CALL_LIMIT_MS } from "./limits";
import { transcriptRefused, REFUSED_SUMMARY } from "./callRules";
import { displaySecretaryInstruction } from "../../shared/callPlan";
import { voicemailMessageLeft, voicemailWasSkipped } from "./voicemail";
import { deliverSecretaryNotificationOnce } from "./notificationAttempt";
import { summarizeSecretaryReport } from "./summary";
import { and, desc, eq, gt, inArray, isNotNull, isNull, lt, lte, or, sql } from "drizzle-orm";
import { randomUUID } from "node:crypto";
import { db, isDatabaseAvailable } from "../db";
import { calls, secretaryTasks, users, type SecretaryTask } from "@shared/schema";
import { publishSecretaryFeedEvent } from "./feed";
import type { SubtitleLanguage } from "../translation/textSubtitle";
import { SecretaryPreDialError } from "./dialErrors";

export const SECRETARY_MAX_TASK_ATTEMPTS = 2;
export const SECRETARY_MAX_QUEUED_ATTEMPTS_PER_24H = 3;
export const SECRETARY_LIVE_COOLDOWN_MS = 3_000;
export const SECRETARY_MAX_INSTRUCTION_CHARS = 16_000;
export const SECRETARY_MAX_TRANSCRIPT_CHARS = 40_000;
const TASK_START_TIMEOUT_MS = 2 * 60_000;
// Keep the existing three-minute callback/reconciliation margin beyond the call limit.
const STALE_CALL_TIMEOUT_MS = SECRETARY_CALL_LIMIT_MS + 3 * 60_000;
const REPORT_SETTLEMENT_GRACE_MS = 15_000;
// Repeated report failures must not hold the per-owner active index forever.
const REPORT_SETTLEMENT_TIMEOUT_MS = 4 * 60_000;
const NOTIFICATION_LEASE_MS = 2 * 60_000;
const MAX_QUEUE_BATCH = 3;
const POLL_MS = 15_000;
const pendingSubtitleTranslations = new Map<string, number>();

const ACTIVE_STATUSES = ["starting", "ringing", "connected", "finalizing"] as const;
const TERMINAL_STATUSES = [
  "completed", "no_answer", "busy", "failed", "unknown", "cancelled",
] as const;

export type SecretaryOutcome = "resolved" | "needs_follow_up" | "not_reached" | "failed" | "unknown" | "message_left";
export type { SecretaryVoiceProvider } from "./voice";
import { selectedSecretaryVoiceProvider as secretaryVoiceProvider } from "./voice";
export interface SecretaryTaskReport {
  id: string;
  mode?: "live";
  clientRequestId: string | null;
  phoneNumber: string;
  instruction: string;
  status: string;
  outcome: SecretaryOutcome | null;
  summary: string | null;
  verifiedFacts: string[];
  nextStep: string | null;
  transcript: string;
  transcriptTurns: SecretaryTranscriptTurn[];
  translationLanguage: SubtitleLanguage;
  callId: string | null;
  createdAt: Date;
  updatedAt: Date;
}

export interface SecretaryTranscriptTurn {
  id: string;
  role: "secretary" | "guest";
  text: string;
  translation?: string;
  language?: SubtitleLanguage;
}

export function beginSecretarySubtitleTranslation(taskId: string): void {
  pendingSubtitleTranslations.set(taskId, (pendingSubtitleTranslations.get(taskId) ?? 0) + 1);
}

export function endSecretarySubtitleTranslation(taskId: string): void {
  const pending = pendingSubtitleTranslations.get(taskId) ?? 0;
  if (pending <= 1) pendingSubtitleTranslations.delete(taskId);
  else pendingSubtitleTranslations.set(taskId, pending - 1);
}

export function pendingSecretarySubtitleTaskIds(): string[] {
  return Array.from(pendingSubtitleTranslations.keys());
}

export interface DialedSecretaryCall {
  sid: string;
  /** Optional local `calls.id` for History navigation. */
  callId?: string;
}

export interface SecretaryWorkerDependencies {
  dial(task: SecretaryTask): Promise<DialedSecretaryCall>;
  notify(task: SecretaryTaskReport): Promise<void>;
}

function isDatabaseReady(): void {
  if (!isDatabaseAvailable()) throw new Error("Secretary storage is unavailable.");
}

export function validateSecretaryPhoneNumber(value: unknown): string | null {
  if (typeof value !== "string") return null;
  const phone = value.trim();
  // MVP calls only standard NANP numbers. Reject emergency/service codes,
  // premium-rate prefixes and unassigned area/exchange prefixes.
  if (!/^\+1[2-9]\d{9}$/.test(phone)) return null;
  const digits = phone.slice(2);
  const areaCode = digits.slice(0, 3);
  const exchange = digits.slice(3, 6);
  if (/^[01]/.test(areaCode) || /^[01]/.test(exchange)) return null;
  if (["211", "311", "411", "511", "611", "711", "811", "911", "988"].includes(areaCode)) return null;
  if (["900", "976"].includes(areaCode) || ["900", "976"].includes(exchange)) return null;
  if (areaCode === "809" || areaCode === "829" || areaCode === "849") return null;
  return phone;
}

function luhnValid(digits: string): boolean {
  let sum = 0;
  let double = false;
  for (let i = digits.length - 1; i >= 0; i--) {
    let value = Number(digits[i]);
    if (double) {
      value *= 2;
      if (value > 9) value -= 9;
    }
    sum += value;
    double = !double;
  }
  return sum % 10 === 0;
}

/** Allow card last-four references, but refuse full PANs and authentication secrets. */
export function containsForbiddenSecretarySecret(instruction: string): boolean {
  const sensitiveCredential =
    /\b(?:cvv|cvc|security code|card security|full card number|card number|pin|password|passcode|one[- ]time code|verification code|otp)\b/i;
  if (sensitiveCredential.test(instruction)) return true;
  const digitRuns = instruction.match(/(?:\d[\s-]?){13,19}/g) ?? [];
  return digitRuns.some((run) => {
    const digits = run.replace(/\D/g, "");
    return digits.length >= 13 && digits.length <= 19 && luhnValid(digits);
  });
}

export function validateSecretaryInstruction(value: unknown): string | null {
  if (typeof value !== "string") return null;
  const instruction = value.trim();
  if (!instruction || instruction.length > SECRETARY_MAX_INSTRUCTION_CHARS) return null;
  if (containsForbiddenSecretarySecret(instruction)) return null;
  return instruction;
}

/**
 * Conservative UTC calling window chosen to stay within ordinary daytime for
 * the entire contiguous US plus Hawaii/Alaska without asking for a timezone.
 * Deliberately narrow (18:00–22:00 UTC); queued tasks wait for the next window.
 */
export function isSecretaryCallingWindow(date: Date): boolean {
  const hour = date.getUTCHours();
  return hour >= 18 && hour < 22;
}

export function toSecretaryTaskReport(task: SecretaryTask): SecretaryTaskReport {
  const skippedVm = task.status === "completed" && voicemailWasSkipped(task.instruction,
    Array.isArray(task.transcriptTurns) ? task.transcriptTurns as any : []);
  const messageLeft = task.status === "completed" && task.outcome !== "not_reached" && voicemailMessageLeft(task.instruction,
    Array.isArray(task.transcriptTurns) ? task.transcriptTurns as any : []);
  return {
    id: task.id,
    ...(task.mode === "live" ? { mode: "live" as const } : {}),
    clientRequestId: task.clientRequestId ?? null,
    phoneNumber: task.phoneNumber,
    instruction: displaySecretaryInstruction(task.instruction, task.phoneNumber),
    status: task.status,
    outcome: skippedVm ? "not_reached" : messageLeft ? "message_left" : task.outcome as SecretaryOutcome | null,
    summary: skippedVm ? "Не дозвонились: автоответчик, voicemail=skip. Это не провал Кати." : messageLeft && !task.summary?.startsWith("Оставлено сообщение.")
      ? `Оставлено сообщение. ${task.summary ?? ""}` : task.summary,
    verifiedFacts: Array.isArray(task.verifiedFacts) ? task.verifiedFacts as string[] : [],
    nextStep: task.nextStep,
    transcript: task.transcript ?? "",
    transcriptTurns: Array.isArray(task.transcriptTurns)
      ? task.transcriptTurns as SecretaryTranscriptTurn[]
      : [],
    translationLanguage: task.translationLanguage === "es" ? "es" : "ru",
    callId: task.callId,
    createdAt: task.createdAt,
    updatedAt: task.updatedAt,
  };
}

export function isSecretaryTaskReportTerminal(status: string): status is (typeof TERMINAL_STATUSES)[number] {
  return (TERMINAL_STATUSES as readonly string[]).includes(status);
}

/** Twilio's completed callback alone is not proof the final WS turns were flushed. */
export function isSecretaryReportReady(
  task: Pick<SecretaryTask, "status" | "providerStatus" | "streamEndedAt" | "finalizationDeadlineAt">,
  now: Date,
): boolean {
  return task.status === "finalizing" && task.providerStatus === "completed" &&
    (!!task.streamEndedAt || (!!task.finalizationDeadlineAt && task.finalizationDeadlineAt <= now));
}

export function buildSecretaryAttemptSnapshot(task: SecretaryTask) {
  return {
    attempt: task.attempts,
    callId: task.callId,
    callSid: task.callSid,
    status: task.status,
    outcome: task.outcome,
    summary: task.summary,
    verifiedFacts: task.verifiedFacts,
    nextStep: task.nextStep,
    transcript: task.transcript ?? "",
    transcriptTurns: Array.isArray(task.transcriptTurns)
      ? task.transcriptTurns as SecretaryTranscriptTurn[]
      : [],
    completedAt: task.updatedAt.toISOString(),
  };
}

export function archiveSecretaryAttempt(
  history: unknown,
  task: SecretaryTask,
): Record<string, unknown>[] {
  const prior = Array.isArray(history) ? history as Record<string, unknown>[] : [];
  return [...prior, buildSecretaryAttemptSnapshot(task)];
}

export function secretaryStreamFailureFields() {
  return {
    status: "failed",
    outcome: "failed",
    summary: "The live call ended unexpectedly, so no reliable outcome could be confirmed.",
    verifiedFacts: [] as string[],
    nextStep: "Review the saved transcript and decide whether to try again.",
    providerStatus: "stream_failed",
    notificationStatus: "pending",
    notificationClaimedAt: null,
    finalizationDeadlineAt: null,
    finalizationClaimedAt: null,
    updatedAt: new Date(),
  };
}

export function canRetrySecretaryTask(task: Pick<SecretaryTask, "status" | "outcome" | "attempts"> & Partial<Pick<SecretaryTask, "mode">>): boolean {
  return task.mode !== "live" && task.attempts < SECRETARY_MAX_TASK_ATTEMPTS &&
    (["no_answer", "busy", "failed"].includes(task.status) ||
      (task.status === "completed" && task.outcome === "needs_follow_up"));
}

export function canMarkSecretaryStreamFailure(
  task: Pick<SecretaryTask, "status" | "notificationStatus" | "notifiedAt">,
): boolean {
  return ACTIVE_STATUSES.includes(task.status as (typeof ACTIVE_STATUSES)[number]) ||
    (task.status === "completed" && task.notificationStatus === "pending" && !task.notifiedAt);
}

function parseJsonObject(text: string): Record<string, unknown> | null {
  try {
    const direct = JSON.parse(text);
    if (direct && typeof direct === "object" && !Array.isArray(direct)) return direct;
  } catch { /* continue with a bounded object extraction */ }
  const start = text.indexOf("{");
  const end = text.lastIndexOf("}");
  if (start < 0 || end <= start) return null;
  try {
    const value = JSON.parse(text.slice(start, end + 1));
    return value && typeof value === "object" && !Array.isArray(value) ? value : null;
  } catch { return null; }
}

/** Keep only statements with a verbatim source quote in the persisted transcript. */
export function validateSecretaryReport(
  raw: unknown,
  transcript: string,
): { outcome: SecretaryOutcome; summary: string; verifiedFacts: string[]; nextStep: string } {
  const fallback = {
    outcome: "unknown" as const,
    summary: "The call ended, but a reliable outcome could not be verified from the conversation.",
    verifiedFacts: [],
    nextStep: "Review the transcript and decide whether to follow up.",
  };
  if (typeof raw !== "string" || !transcript.trim()) return fallback;
  const parsed = parseJsonObject(raw);
  if (!parsed) return fallback;
  const factsInput = Array.isArray(parsed.verifiedFacts) ? parsed.verifiedFacts : [];
  const verifiedFacts: string[] = [];
  for (const item of factsInput.slice(0, 8)) {
    if (!item || typeof item !== "object") continue;
    const fact = String((item as any).fact ?? "").trim().slice(0, 300);
    const quote = String((item as any).quote ?? "").trim().slice(0, 500);
    // The model must show exactly where each assertion came from.
    if (fact && quote && transcript.toLocaleLowerCase().includes(quote.toLocaleLowerCase())) {
      verifiedFacts.push(fact);
    }
  }
  let outcome = ["resolved", "needs_follow_up", "not_reached", "failed", "unknown"]
    .includes(String(parsed.outcome)) ? parsed.outcome as SecretaryOutcome : "unknown";
  let summary = typeof parsed.summary === "string" ? parsed.summary.trim().slice(0, 700) : "";
  let nextStep = typeof parsed.nextStep === "string" ? parsed.nextStep.trim().slice(0, 500) : "";
  if (!verifiedFacts.length) outcome = "unknown";
  // A request to call back / an outstanding investigation can never be reported
  // as resolved, irrespective of the model's classification.
  if (/\b(?:call|contact|reach|phone)\s+(?:back|again)|call\s+on\s+(?:monday|tuesday|wednesday|thursday|friday|saturday|sunday|tomorrow)|follow[- ]?up\b/i
    .test(transcript)) outcome = "needs_follow_up";
  if (outcome === "unknown" || outcome === "not_reached" || outcome === "failed") {
    summary = summary || fallback.summary;
    nextStep = nextStep || fallback.nextStep;
  }
  if (!summary) summary = fallback.summary;
  if (!nextStep) nextStep = fallback.nextStep;
  return { outcome, summary, verifiedFacts, nextStep };
}

async function summarizeSecretaryTranscript(task: SecretaryTask): Promise<ReturnType<typeof validateSecretaryReport>> {
  return summarizeSecretaryReport(task, validateSecretaryReport);
}

async function setTaskReport(
  taskId: string,
  callSid: string,
  fields: Pick<SecretaryTask, "status" | "outcome" | "summary" | "verifiedFacts" | "nextStep">,
) {
  const [updated] = await db.update(secretaryTasks).set({
    ...fields,
    notificationStatus: "pending",
    notificationClaimedAt: null,
    updatedAt: new Date(),
  }).where(and(
    eq(secretaryTasks.id, taskId),
    eq(secretaryTasks.callSid, callSid),
    inArray(secretaryTasks.status, [...ACTIVE_STATUSES]),
  )).returning();
  if (updated) publishSecretaryFeedEvent(taskId, { type: "status", status: updated.status });
  return updated;
}

export async function createSecretaryTask(
  userId: string,
  data: { phoneNumber: unknown; instruction: unknown; voiceProvider?: unknown; outgoingContext?: unknown },
): Promise<SecretaryTask> {
  isDatabaseReady();
  const phoneNumber = validateSecretaryPhoneNumber(data.phoneNumber);
  if (!phoneNumber) throw Object.assign(new Error("Enter a valid standard US phone number in +1 format."), { status: 400 });
  const instruction = validateSecretaryInstruction(data.instruction);
  if (!instruction) {
    throw Object.assign(new Error("The task is empty, too long, or contains protected card or authentication data."), { status: 400 });
  }
  const voiceProvider = secretaryVoiceProvider(data.voiceProvider);
  const [task] = await db.insert(secretaryTasks).values({
    userId,
    phoneNumber,
    instruction,
    voiceProvider,
    outgoingContext: data.outgoingContext ?? null,
    mode: "queued",
  }).returning();
  if (!task) throw new Error("Secretary task could not be saved.");
  return task;
}

/** Creates a durable single-use live attempt with per-owner concurrency and a brief dial cooldown. */
export async function createLiveSecretaryTask(
  userId: string,
  data: {
    phoneNumber: unknown;
    instruction: unknown;
    voiceProvider?: unknown;
    clientRequestId: unknown;
    translationLanguage?: unknown;
    outgoingContext?: unknown;
  },
): Promise<{ task: SecretaryTask; created: boolean }> {
  isDatabaseReady();
  const clientRequestId = validateSecretaryClientRequestId(data.clientRequestId);
  const translationLanguage = validateSecretaryTranslationLanguage(data.translationLanguage);
  const phoneNumber = validateSecretaryPhoneNumber(data.phoneNumber);
  if (!phoneNumber) throw Object.assign(new Error("Enter a valid standard US phone number in +1 format."), { status: 400 });
  const instruction = validateSecretaryInstruction(data.instruction);
  if (!instruction) {
    throw Object.assign(new Error("The task is empty, too long, or contains protected card or authentication data."), { status: 400 });
  }
  const voiceProvider = secretaryVoiceProvider(data.voiceProvider);
  try {
    return await db.transaction(async (tx) => {
    // Serialize starts for this owner even before a new task reaches the
    // partial unique active-task index.
    await tx.select({ id: users.id }).from(users).where(eq(users.id, userId)).for("update").limit(1);
    const [existing] = await tx.select().from(secretaryTasks).where(and(
      eq(secretaryTasks.userId, userId),
      eq(secretaryTasks.clientRequestId, clientRequestId),
    )).limit(1);
    if (existing) {
      if (existing.phoneNumber !== phoneNumber || existing.instruction !== instruction) {
        throw Object.assign(new Error("This clientRequestId was already used for a different Secretary assignment."), { status: 409 });
      }
      return { task: existing, created: false };
    }
    const active = await tx.select({ id: secretaryTasks.id }).from(secretaryTasks).where(and(
      eq(secretaryTasks.userId, userId),
      inArray(secretaryTasks.status, [...ACTIVE_STATUSES]),
    )).limit(1);
    if (active.length) throw Object.assign(new Error("A Secretary call is already active."), { status: 409 });
    const now = new Date();
    const [recentAttempt] = await tx.select({ startedAt: secretaryTasks.dialStartedAt })
      .from(secretaryTasks).where(and(
        eq(secretaryTasks.userId, userId),
        eq(secretaryTasks.mode, "live"),
        gt(secretaryTasks.dialStartedAt, new Date(now.getTime() - SECRETARY_LIVE_COOLDOWN_MS)),
      )).orderBy(desc(secretaryTasks.dialStartedAt)).limit(1);
    if (recentAttempt?.startedAt) {
      const retryAfterSeconds = Math.max(1, Math.ceil(
        (recentAttempt.startedAt.getTime() + SECRETARY_LIVE_COOLDOWN_MS - now.getTime()) / 1_000,
      ));
      throw Object.assign(new Error("Wait briefly before starting another Secretary call."), {
        status: 429, code: "SECRETARY_COOLDOWN", retryAfterSeconds,
      });
    }
    const [task] = await tx.insert(secretaryTasks).values({
      userId, phoneNumber, instruction, voiceProvider, mode: "live", status: "starting",
      clientRequestId, translationLanguage,
      outgoingContext: data.outgoingContext ?? null,
      attempts: 1, attemptHistory: [now.toISOString()], dialStartedAt: now,
    }).returning();
    if (!task) throw new Error("Secretary task could not be saved.");
    return { task, created: true };
    });
  } catch (error: any) {
    // The per-owner row lock serializes normal requests; the unique index is
    // the cross-process backstop. Resolve its rare collision idempotently.
    if (String(error?.code) !== "23505") throw error;
    const existing = await getLiveSecretaryTaskByClientRequest(
      userId, clientRequestId, phoneNumber, instruction,
    );
    if (!existing) throw error;
    if (existing.phoneNumber !== phoneNumber || existing.instruction !== instruction) {
      throw Object.assign(new Error("This clientRequestId was already used for a different Secretary assignment."), { status: 409 });
    }
    return { task: existing, created: false };
  }
}

/** A verified preflight failure happened before any Twilio create request. */
export async function markSecretaryPreDialFailed(taskId: string): Promise<SecretaryTask | undefined> {
  const [task] = await db.update(secretaryTasks).set({
    status: "failed",
    outcome: "failed",
    summary: "The call could not be started. No phone call was placed.",
    verifiedFacts: [],
    nextStep: "Check the service configuration before starting a new call.",
    notificationStatus: "pending",
    updatedAt: new Date(),
  }).where(and(
    eq(secretaryTasks.id, taskId),
    eq(secretaryTasks.status, "starting"),
    isNull(secretaryTasks.callSid),
  )).returning();
  if (task) publishSecretaryFeedEvent(taskId, { type: "status", status: task.status });
  return task;
}

export function validateSecretaryClientRequestId(value: unknown): string {
  if (typeof value !== "string" ||
    !/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(value)) {
    throw Object.assign(new Error("A valid clientRequestId UUID is required for live Secretary calls."), { status: 400 });
  }
  return value.toLowerCase();
}

export function validateSecretaryTranslationLanguage(value: unknown): SubtitleLanguage {
  if (value === undefined || value === null || value === "") return "ru";
  if (value === "ru" || value === "es") return value;
  throw Object.assign(new Error("Secretary subtitles support Russian or Spanish."), { status: 400 });
}

export async function getLiveSecretaryTaskByClientRequest(
  userId: string,
  clientRequestId: unknown,
  phoneValue?: unknown,
  instructionValue?: unknown,
): Promise<SecretaryTask | undefined> {
  isDatabaseReady();
  const key = validateSecretaryClientRequestId(clientRequestId);
  const [task] = await db.select().from(secretaryTasks).where(and(
    eq(secretaryTasks.userId, userId),
    eq(secretaryTasks.clientRequestId, key),
  )).limit(1);
  if (!task) return undefined;
  const phone = validateSecretaryPhoneNumber(phoneValue);
  const instruction = validateSecretaryInstruction(instructionValue);
  if (phone !== task.phoneNumber || instruction !== task.instruction) {
    throw Object.assign(new Error("This clientRequestId was already used for a different Secretary assignment."), { status: 409 });
  }
  return task;
}

export async function listSecretaryTasks(userId: string): Promise<SecretaryTask[]> {
  isDatabaseReady();
  return db.select().from(secretaryTasks)
    .where(eq(secretaryTasks.userId, userId))
    .orderBy(desc(secretaryTasks.createdAt))
    .limit(100);
}

export async function getSecretaryTaskById(taskId: string): Promise<SecretaryTask | undefined> {
  isDatabaseReady();
  const [task] = await db.select().from(secretaryTasks).where(eq(secretaryTasks.id, taskId)).limit(1);
  return task;
}

/** Used by a signed Twilio media-stream start; ownership is checked again by task/call SID. */
export async function getSecretaryTaskForCall(taskId: string, callSid: string): Promise<SecretaryTask | undefined> {
  isDatabaseReady();
  const [task] = await db.select().from(secretaryTasks).where(and(
    eq(secretaryTasks.id, taskId),
    eq(secretaryTasks.callSid, callSid),
    inArray(secretaryTasks.status, [...ACTIVE_STATUSES]),
  )).limit(1);
  return task;
}

export async function cancelSecretaryTask(userId: string, taskId: string): Promise<SecretaryTask | undefined> {
  isDatabaseReady();
  const [task] = await db.update(secretaryTasks).set({
    status: "cancelled",
    outcome: "unknown",
    summary: "This call was cancelled before it started.",
    verifiedFacts: [],
    nextStep: "Create a new task if you still want the call placed.",
    notificationStatus: "sent",
    updatedAt: new Date(),
  }).where(and(eq(secretaryTasks.id, taskId), eq(secretaryTasks.userId, userId), eq(secretaryTasks.status, "queued")))
    .returning();
  return task;
}

export async function retrySecretaryTask(userId: string, taskId: string): Promise<SecretaryTask | undefined> {
  isDatabaseReady();
  return db.transaction(async (tx) => {
    const [current] = await tx.select().from(secretaryTasks).where(and(
      eq(secretaryTasks.id, taskId),
      eq(secretaryTasks.userId, userId),
    )).for("update").limit(1);
    if (!current || current.mode === "live" || !canRetrySecretaryTask(current) || current.notificationStatus === "sending") {
      return undefined;
    }

    // Snapshot the old attempt in the same transaction that resets the visible
    // task. Never throw away the only transcript copy if History is unavailable.
    const attemptTranscripts = archiveSecretaryAttempt(current.attemptTranscripts, current);
    if (current.transcript) {
      if (current.callId) {
        await tx.update(calls).set({ transcript: current.transcript }).where(and(
          eq(calls.id, current.callId),
          eq(calls.userId, userId),
        ));
      } else if (current.callSid) {
        await tx.update(calls).set({ transcript: current.transcript }).where(and(
          eq(calls.callSid, current.callSid),
          eq(calls.userId, userId),
        ));
      }
    }

    const [task] = await tx.update(secretaryTasks).set({
      status: "queued",
      outcome: null,
      summary: null,
      verifiedFacts: [],
      nextStep: null,
      transcript: "",
      transcriptTurns: [],
      attemptTranscripts,
      callSid: null,
      callId: null,
      dialStartedAt: null,
      providerStatus: null,
      streamEndedAt: null,
      finalizationDeadlineAt: null,
      finalizationClaimedAt: null,
      notificationStatus: "pending",
      notificationClaimedAt: null,
      notifiedAt: null,
      updatedAt: new Date(),
    }).where(eq(secretaryTasks.id, taskId)).returning();
    return task;
  });
}

/**
 * Fatal media/agent errors must not be reported as completed just because
 * Twilio later emits its normal completed status. The update is atomic and
 * restricted to this attempt's CallSid. A completed report can be corrected
 * only while its notification is still unclaimed and unsent.
 */
export async function markSecretaryStreamFailed(
  taskId: string,
  callSid: string,
  reason: string,
): Promise<SecretaryTask | undefined> {
  isDatabaseReady();
  void reason; // Deliberately never persist provider/internal error details.
  return db.transaction(async (tx) => {
    const [failed] = await tx.update(secretaryTasks).set(secretaryStreamFailureFields()).where(and(
      eq(secretaryTasks.id, taskId),
      eq(secretaryTasks.callSid, callSid),
      or(
        inArray(secretaryTasks.status, [...ACTIVE_STATUSES]),
        and(
          eq(secretaryTasks.status, "completed"),
          eq(secretaryTasks.notificationStatus, "pending"),
          isNull(secretaryTasks.notifiedAt),
        ),
      ),
    )).returning({
      id: secretaryTasks.id,
      userId: secretaryTasks.userId,
      callId: secretaryTasks.callId,
      callSid: secretaryTasks.callSid,
      transcript: secretaryTasks.transcript,
      status: secretaryTasks.status,
      outcome: secretaryTasks.outcome,
      summary: secretaryTasks.summary,
      verifiedFacts: secretaryTasks.verifiedFacts,
      nextStep: secretaryTasks.nextStep,
      attempts: secretaryTasks.attempts,
      attemptHistory: secretaryTasks.attemptHistory,
      attemptTranscripts: secretaryTasks.attemptTranscripts,
      phoneNumber: secretaryTasks.phoneNumber,
      instruction: secretaryTasks.instruction,
      voiceProvider: secretaryTasks.voiceProvider,
      dialStartedAt: secretaryTasks.dialStartedAt,
      providerStatus: secretaryTasks.providerStatus,
      streamEndedAt: secretaryTasks.streamEndedAt,
      finalizationDeadlineAt: secretaryTasks.finalizationDeadlineAt,
      finalizationClaimedAt: secretaryTasks.finalizationClaimedAt,
      notificationStatus: secretaryTasks.notificationStatus,
      notificationClaimedAt: secretaryTasks.notificationClaimedAt,
      notifiedAt: secretaryTasks.notifiedAt,
      createdAt: secretaryTasks.createdAt,
      updatedAt: secretaryTasks.updatedAt,
    });
    if (!failed) return undefined;
    if (failed.callId) {
      await tx.update(calls).set({
        status: "failed",
        endedAt: new Date(),
        ...(failed.transcript ? { transcript: failed.transcript } : {}),
      }).where(and(eq(calls.id, failed.callId), eq(calls.userId, failed.userId)));
    } else {
      await tx.update(calls).set({
        status: "failed",
        endedAt: new Date(),
        ...(failed.transcript ? { transcript: failed.transcript } : {}),
      }).where(and(eq(calls.callSid, callSid), eq(calls.userId, failed.userId)));
    }
    return failed as SecretaryTask;
  });
}

/** Cast the variadic concat_ws argument; Postgres cannot infer an untyped $1. */
export function secretaryTranscriptAppendExpression(line: string) {
  return sql`right(concat_ws(E'\n', nullif(${secretaryTasks.transcript}, ''), ${line}::text), ${SECRETARY_MAX_TRANSCRIPT_CHARS})`;
}

export async function appendSecretaryTurn(
  taskId: string,
  role: "secretary" | "guest",
  text: string,
  callSid?: string,
  turnId = randomUUID(),
): Promise<(SecretaryTranscriptTurn & { translationLanguage: SubtitleLanguage }) | undefined> {
  const cleaned = typeof text === "string" ? text.trim().slice(0, 4_000) : "";
  if (!cleaned) return undefined;
  const prefix = role === "secretary" ? "Secretary" : "Other party";
  const line = `${prefix}: ${cleaned.replace(/[\r\n]+/g, " ")}`;
  // Commit the task and its History call row under one transaction/row lock:
  // this both prevents concurrent turns from overwriting one another and means
  // a later manual retry can safely clear only the task's current transcript.
  return db.transaction(async (tx) => {
    const transcriptTurn: SecretaryTranscriptTurn = { id: turnId, role, text: cleaned };
    const [updated] = await tx.update(secretaryTasks).set({
      transcript: secretaryTranscriptAppendExpression(line),
      transcriptTurns: sql`coalesce(${secretaryTasks.transcriptTurns}, '[]'::jsonb) || ${JSON.stringify(transcriptTurn)}::jsonb`,
      updatedAt: new Date(),
    }).where(and(
      eq(secretaryTasks.id, taskId),
      inArray(secretaryTasks.status, [...ACTIVE_STATUSES]),
      ...(callSid ? [eq(secretaryTasks.callSid, callSid)] : []),
    )).returning({
      transcript: secretaryTasks.transcript,
      transcriptLanguage: secretaryTasks.translationLanguage,
      callId: secretaryTasks.callId,
      callSid: secretaryTasks.callSid,
      userId: secretaryTasks.userId,
    });
    if (!updated || !updated.transcript) return undefined;
    const ownerCallPredicate = updated.callId
      ? eq(calls.id, updated.callId)
      : updated.callSid ? eq(calls.callSid, updated.callSid) : undefined;
    if (ownerCallPredicate) {
      await tx.update(calls).set({ transcript: updated.transcript }).where(and(
        ownerCallPredicate,
        eq(calls.userId, updated.userId),
      ));
    }
    return {
      ...transcriptTurn,
      translationLanguage: updated.transcriptLanguage === "es" ? "es" as const : "ru" as const,
    };
  });
}

/** Persist a delayed subtitle only if its original owner/call/turn still match. */
export async function persistSecretaryTurnTranslation(
  taskId: string,
  callSid: string,
  turnId: string,
  translation: string,
  language: SubtitleLanguage,
): Promise<boolean> {
  const translated = translation.trim().slice(0, 4_000);
  if (!translated) return false;
  const saved = await db.transaction(async (tx) => {
    const [task] = await tx.select({
      transcriptTurns: secretaryTasks.transcriptTurns,
      translationLanguage: secretaryTasks.translationLanguage,
    }).from(secretaryTasks).where(and(
      eq(secretaryTasks.id, taskId),
      eq(secretaryTasks.callSid, callSid),
    )).for("update").limit(1);
    if (!task || (task.translationLanguage !== "ru" && task.translationLanguage !== "es") ||
      task.translationLanguage !== language) return false;
    const turns = Array.isArray(task.transcriptTurns)
      ? task.transcriptTurns as SecretaryTranscriptTurn[]
      : [];
    const index = turns.findIndex((turn) => turn.id === turnId);
    if (index < 0) return false;
    turns[index] = { ...turns[index], translation: translated, language };
    await tx.update(secretaryTasks).set({
      transcriptTurns: turns,
      updatedAt: new Date(),
    }).where(and(
      eq(secretaryTasks.id, taskId),
      eq(secretaryTasks.callSid, callSid),
    ));
    return true;
  });
  if (saved) {
    publishSecretaryFeedEvent(taskId, { type: "subtitle", turnId, translation: translated, language });
  }
  return saved;
}

/**
 * Bind an authentic Twilio callback to the in-flight task before the REST
 * create response arrives. A SID is immutable once bound.
 */
export async function bindSecretaryCall(taskId: string, sid: string): Promise<SecretaryTask | undefined> {
  isDatabaseReady();
  if (!taskId || !/^CA[a-fA-F0-9]{32}$/.test(sid)) return undefined;
  return db.transaction(async (tx) => {
    const [current] = await tx.select().from(secretaryTasks)
      .where(eq(secretaryTasks.id, taskId)).for("update").limit(1);
    if (!current) return undefined;
    if (current.callSid) return current.callSid === sid ? current : undefined;
    if (current.status !== "starting") return undefined;
    const [bound] = await tx.update(secretaryTasks).set({
      callSid: sid,
      updatedAt: new Date(),
    }).where(and(
      eq(secretaryTasks.id, taskId),
      eq(secretaryTasks.status, "starting"),
      isNull(secretaryTasks.callSid),
    )).returning();
    return bound;
  });
}

function historyStatusForSecretaryTask(task: SecretaryTask): string | null {
  if (task.status === "finalizing" || task.status === "completed") return "completed";
  if (task.status === "no_answer") return "no-answer";
  if (task.status === "busy") return "busy";
  if (task.status === "failed" || task.status === "unknown" || task.status === "cancelled") return "failed";
  return null;
}

export async function attachSecretaryCall(
  taskId: string,
  sid: string,
  callId?: string,
): Promise<SecretaryTask | undefined> {
  const [updated] = await db.update(secretaryTasks).set({
    callSid: sid,
    ...(callId ? { callId } : {}),
    status: sql`CASE WHEN ${secretaryTasks.status} = 'starting' THEN 'ringing' ELSE ${secretaryTasks.status} END`,
    updatedAt: new Date(),
  }).where(and(
    eq(secretaryTasks.id, taskId),
    or(isNull(secretaryTasks.callSid), eq(secretaryTasks.callSid, sid)),
    or(inArray(secretaryTasks.status, [...ACTIVE_STATUSES]), eq(secretaryTasks.callSid, sid)),
  )).returning();
  const task = updated ?? await db.select().from(secretaryTasks).where(and(
    eq(secretaryTasks.id, taskId),
    eq(secretaryTasks.callSid, sid),
  )).limit(1).then((rows) => rows[0]);
  if (!task) return undefined;
  if (task.callId) {
    const historyStatus = historyStatusForSecretaryTask(task);
    if (historyStatus) {
      await db.update(calls).set({
        status: historyStatus,
        endedAt: new Date(),
        ...(task.transcript ? { transcript: task.transcript } : {}),
      }).where(and(eq(calls.id, task.callId), eq(calls.userId, task.userId)));
    }
  }
  if (updated) publishSecretaryFeedEvent(taskId, { type: "status", status: task.status });
  return task;
}

export function mapTwilioSecretaryStatus(status: string): string | null {
  switch (status.toLowerCase()) {
    case "ringing":
      return "ringing";
    case "in-progress":
    case "answered":
      return "connected";
    case "completed":
      return "completed";
    case "no-answer":
      return "no_answer";
    case "busy":
      return "busy";
    case "failed":
      return "failed";
    case "canceled":
      return "cancelled";
    default:
      return null;
  }
}

async function claimSecretaryFinalization(taskId: string, callSid: string): Promise<SecretaryTask | undefined> {
  const result = await db.execute(sql`
    UPDATE secretary_tasks
    SET finalization_claimed_at = now()
    WHERE id = ${taskId}
      AND call_sid = ${callSid}
      AND status = 'finalizing'
      AND provider_status = 'completed'
      AND (stream_ended_at IS NOT NULL OR finalization_deadline_at <= now())
      AND (finalization_claimed_at IS NULL OR finalization_claimed_at < now() - interval '2 minutes')
    RETURNING *
  `);
  return (result as unknown as { rows?: SecretaryTask[] }).rows?.[0];
}

async function settleSecretaryFinalization(taskId: string, callSid: string): Promise<SecretaryTask | undefined> {
  const claimed = await claimSecretaryFinalization(taskId, callSid);
  if (!claimed) return getSecretaryTaskById(taskId);
  // A missing websocket close is settled after the bounded grace period, but
  // incomplete media must never produce a confident success report.
  const [line] = await db.select({ metadata: calls.metadata }).from(calls)
    .where(and(eq(calls.callSid, callSid), eq(calls.userId, claimed.userId))).limit(1);
  const lineReason = (line?.metadata as any)?.secretaryLineEnd?.reason;
  const notReached = ["voicemail_skip", "no_human_20s", "no_speech_45s"].includes(lineReason) ||
    voicemailWasSkipped(claimed.instruction, Array.isArray(claimed.transcriptTurns) ? claimed.transcriptTurns as any : []);
  const report = notReached ? {
    outcome: "not_reached" as const, summary: lineReason === "no_speech_45s"
      ? "Не дозвонились: 45 секунд от соединения без первой речи на линии."
      : lineReason === "no_human_20s"
      ? "Не дозвонились: 20 секунд без живого ответа и прогресса меню."
      : "Не дозвонились: автоответчик, voicemail=skip. Это не провал Кати.",
    verifiedFacts: [] as string[], nextStep: "Новый звонок — только по решению владельца.",
  } : claimed.streamEndedAt
    ? await summarizeSecretaryTranscript(claimed)
    : validateSecretaryReport(null, claimed.transcript ?? "");
  if (!notReached && claimed.streamEndedAt && voicemailMessageLeft(claimed.instruction,
      Array.isArray(claimed.transcriptTurns) ? claimed.transcriptTurns as any : [])) {
    report.outcome = "message_left";
    report.summary = `Оставлено сообщение. ${report.summary}`;
    report.nextStep = "Получение сообщения и выполнение поручения собеседником не подтверждены.";
  }
  if (!notReached && transcriptRefused(Array.isArray(claimed.transcriptTurns) ? claimed.transcriptTurns as any : [])) {
    // Keep what was actually learned (e.g. from an AI operator) after the outcome line.
    const learned = report.verifiedFacts.length > 0;
    report.outcome = learned ? "needs_follow_up" : "not_reached";
    report.summary = learned ? `${REFUSED_SUMMARY} ${report.summary}` : REFUSED_SUMMARY;
    report.nextStep = "Перезвонить позже — по решению владельца.";
  }
  const { maskTextForTask } = await import("./ownerLiveAssist");
  const [updated] = await db.update(secretaryTasks).set({
    status: "completed",
    outcome: report.outcome,
    summary: maskTextForTask(taskId, report.summary),
    verifiedFacts: report.verifiedFacts.map((f) => maskTextForTask(taskId, f)),
    nextStep: maskTextForTask(taskId, report.nextStep),
    notificationStatus: "pending",
    notificationClaimedAt: null,
    finalizationClaimedAt: null,
    finalizationDeadlineAt: null,
    updatedAt: new Date(),
  }).where(and(
    eq(secretaryTasks.id, taskId),
    eq(secretaryTasks.callSid, callSid),
    eq(secretaryTasks.status, "finalizing"),
  )).returning();
  if (updated) publishSecretaryFeedEvent(taskId, { type: "status", status: updated.status });
  return updated;
}

/**
 * Called by the media bridge only after its final onTurn persistence promise
 * has resolved. If Twilio's completed callback arrived first, this triggers
 * finalization immediately; otherwise the marker is durable for that callback.
 */
export async function markSecretaryStreamEnded(
  taskId: string,
  callSid: string,
): Promise<SecretaryTask | undefined> {
  isDatabaseReady();
  await db.update(secretaryTasks).set({
    streamEndedAt: sql`coalesce(${secretaryTasks.streamEndedAt}, now())`,
    updatedAt: new Date(),
  }).where(and(
    eq(secretaryTasks.id, taskId),
    eq(secretaryTasks.callSid, callSid),
    inArray(secretaryTasks.status, [...ACTIVE_STATUSES]),
  ));
  const task = await getSecretaryTaskById(taskId);
  if (!task || task.callSid !== callSid) return undefined;
  if (isSecretaryReportReady(task, new Date())) {
    return settleSecretaryFinalization(taskId, callSid);
  }
  return task;
}

export async function finishSecretaryAttempt(
  taskId: string,
  callSid: string,
  providerStatus: string,
): Promise<SecretaryTask | undefined> {
  isDatabaseReady();
  const mapped = mapTwilioSecretaryStatus(providerStatus);
  if (!mapped) return undefined;
  const current = await getSecretaryTaskById(taskId);
  if (!current || current.callSid !== callSid || isSecretaryTaskReportTerminal(current.status)) return undefined;
  if (mapped === "ringing") {
    const [updated] = await db.update(secretaryTasks).set({ status: "ringing", updatedAt: new Date() })
      .where(and(
        eq(secretaryTasks.id, taskId),
        eq(secretaryTasks.callSid, callSid),
        eq(secretaryTasks.status, "starting"),
      )).returning();
    if (updated) publishSecretaryFeedEvent(taskId, { type: "status", status: updated.status });
    return updated ?? getSecretaryTaskById(taskId);
  }
  if (mapped === "connected") {
    const [updated] = await db.update(secretaryTasks).set({ status: "connected", updatedAt: new Date() })
      .where(and(eq(secretaryTasks.id, taskId), eq(secretaryTasks.callSid, callSid), inArray(secretaryTasks.status, ["starting", "ringing", "connected"])))
      .returning();
    if (updated) publishSecretaryFeedEvent(taskId, { type: "status", status: updated.status });
    return updated;
  }

  if (mapped === "completed") {
    let finalizing = current;
    if (current.status !== "finalizing") {
      const [updated] = await db.update(secretaryTasks).set({
        status: "finalizing",
        providerStatus: "completed",
        finalizationDeadlineAt: new Date(Date.now() + REPORT_SETTLEMENT_GRACE_MS),
        finalizationClaimedAt: null,
        updatedAt: new Date(),
      }).where(and(
        eq(secretaryTasks.id, taskId),
        eq(secretaryTasks.callSid, callSid),
        inArray(secretaryTasks.status, ["starting", "ringing", "connected"]),
      )).returning();
      if (!updated) return getSecretaryTaskById(taskId);
      finalizing = updated;
      publishSecretaryFeedEvent(taskId, { type: "status", status: updated.status });
    }
    if (isSecretaryReportReady(finalizing, new Date())) {
      return settleSecretaryFinalization(taskId, callSid);
    }
    return finalizing;
  }

  const noAnswer = mapped === "no_answer" || mapped === "busy";
  return setTaskReport(taskId, callSid, {
    status: mapped,
    outcome: noAnswer ? "not_reached" : "failed",
    summary: noAnswer
      ? "The call did not connect, so the task was not completed."
      : "The call could not be completed.",
    verifiedFacts: [],
    nextStep: noAnswer ? "Review the number and choose Call again when ready." : "Review the task and try again later if appropriate.",
  });
}

export async function claimNextSecretaryTask(userId?: string): Promise<SecretaryTask | undefined> {
  if (!isSecretaryCallingWindow(new Date())) return undefined;
  // Atomic claim across all server instances. The partial unique index guards
  // a second task for the same owner. The scheduled queue retains its own
  // rolling budget; manual live calls do not consume it.
  const result = await db.execute(sql`
    WITH candidate AS (
      SELECT t.id, t.user_id
      FROM secretary_tasks t
      WHERE t.status = 'queued'
         ${userId ? sql`AND t.user_id = ${userId}` : sql``}
        AND t.attempts < ${SECRETARY_MAX_TASK_ATTEMPTS}
        AND NOT EXISTS (
          SELECT 1 FROM secretary_tasks active
          WHERE active.user_id = t.user_id
            AND active.status IN ('starting', 'ringing', 'connected', 'finalizing')
        )
        AND (
          SELECT count(*)
          FROM secretary_tasks prior
          CROSS JOIN LATERAL jsonb_array_elements_text(prior.attempt_history) attempt(at)
          WHERE prior.user_id = t.user_id
            AND prior.mode = 'queued'
            AND attempt.at::timestamptz > now() - interval '24 hours'
        ) < ${SECRETARY_MAX_QUEUED_ATTEMPTS_PER_24H}
      ORDER BY t.created_at ASC
      FOR UPDATE OF t SKIP LOCKED
      LIMIT 1
    )
    UPDATE secretary_tasks t
    SET status = 'starting',
        attempts = t.attempts + 1,
        attempt_history = t.attempt_history || jsonb_build_array(now()::text),
        dial_started_at = now(),
        updated_at = now()
    FROM candidate c
    WHERE t.id = c.id
    RETURNING t.*
  `);
  const rows = (result as unknown as { rows?: SecretaryTask[] }).rows ?? [];
  return rows[0];
}

export async function expireAmbiguousSecretaryStarts(userId?: string): Promise<number> {
  const stale = await db.update(secretaryTasks).set({
    status: "unknown",
    outcome: "unknown",
    summary: "The server could not confirm whether the call was placed. No automatic retry was made to avoid a duplicate call.",
    verifiedFacts: [],
    nextStep: "Check the call history before trying again.",
    notificationStatus: "pending",
    updatedAt: new Date(),
  }).where(and(
    eq(secretaryTasks.status, "starting"),
    lt(secretaryTasks.dialStartedAt, new Date(Date.now() - TASK_START_TIMEOUT_MS)),
    userId ? eq(secretaryTasks.userId, userId) : undefined,
  )).returning({ id: secretaryTasks.id, status: secretaryTasks.status });
  for (const task of stale) {
    publishSecretaryFeedEvent(task.id, { type: "status", status: task.status });
  }
  return stale.length;
}

/** A lost terminal webhook must not hold an owner forever after Twilio's 5-minute cap. */
export async function expireStaleSecretaryCalls(userId?: string): Promise<number> {
  const stale = await db.update(secretaryTasks).set({
    status: "unknown",
    outcome: "unknown",
    summary: "The server did not receive the call's final status.",
    verifiedFacts: [],
    nextStep: "Check call history before starting another call.",
    notificationStatus: "pending",
    updatedAt: new Date(),
  }).where(and(
    inArray(secretaryTasks.status, ["ringing", "connected"]),
    lt(secretaryTasks.dialStartedAt, new Date(Date.now() - STALE_CALL_TIMEOUT_MS)),
    userId ? eq(secretaryTasks.userId, userId) : undefined,
  )).returning({ id: secretaryTasks.id, status: secretaryTasks.status });
  for (const task of stale) publishSecretaryFeedEvent(task.id, { type: "status", status: task.status });
  return stale.length;
}

/** Fail closed if report generation cannot finish: keep the transcript, release only the active lease. */
export async function expireStaleSecretaryFinalizations(userId?: string): Promise<number> {
  const cutoff = new Date(Date.now() - REPORT_SETTLEMENT_TIMEOUT_MS);
  const stale = await db.update(secretaryTasks).set({
    status: "unknown",
    outcome: "unknown",
    summary: "The call ended, but its report could not be finalized.",
    verifiedFacts: [],
    nextStep: "Review the transcript and call history before starting another call.",
    finalizationDeadlineAt: null,
    finalizationClaimedAt: null,
    notificationStatus: "pending",
    updatedAt: new Date(),
  }).where(and(
    eq(secretaryTasks.status, "finalizing"),
    or(
      lt(secretaryTasks.finalizationDeadlineAt, cutoff),
      and(isNull(secretaryTasks.finalizationDeadlineAt), lt(secretaryTasks.updatedAt, cutoff)),
    ),
    userId ? eq(secretaryTasks.userId, userId) : undefined,
  )).returning({ id: secretaryTasks.id, status: secretaryTasks.status });
  for (const task of stale) publishSecretaryFeedEvent(task.id, { type: "status", status: task.status });
  return stale.length;
}

async function settleReadySecretaryReports(logger: (message: string) => void): Promise<number> {
  const ready = await db.select({
    id: secretaryTasks.id,
    callSid: secretaryTasks.callSid,
  }).from(secretaryTasks).where(and(
    eq(secretaryTasks.status, "finalizing"),
    eq(secretaryTasks.providerStatus, "completed"),
    or(isNotNull(secretaryTasks.streamEndedAt), lte(secretaryTasks.finalizationDeadlineAt, new Date())),
  )).limit(20);
  let settled = 0;
  for (const candidate of ready) {
    if (!candidate.callSid) continue;
    try {
      const task = await settleSecretaryFinalization(candidate.id, candidate.callSid);
      if (task?.status === "completed") settled++;
    } catch (error: any) {
      logger(`[Secretary] Report settlement failed for ${candidate.id}: ${error?.message ?? error}`);
    }
  }
  return settled;
}

async function notifyTerminalTasks(deps: SecretaryWorkerDependencies, logger: (message: string) => void): Promise<number> {
  // A crashed sender may already have delivered. Never blindly replay it.
  await db.execute(sql`
    UPDATE secretary_tasks SET notification_status = 'unknown', notification_claimed_at = NULL
    WHERE notification_status = 'sending'
      AND notification_claimed_at < now() - interval '2 minutes'
  `);
  const pendingTaskIds = pendingSecretarySubtitleTaskIds();
  const pendingSubtitlesFilter = pendingTaskIds.length
    ? sql`AND id NOT IN (${sql.join(pendingTaskIds.map((id) => sql`${id}`), sql`, `)})`
    : sql``;
  const claim = await db.execute(sql`
    WITH candidates AS (
      SELECT id FROM secretary_tasks
      WHERE status IN ('completed', 'no_answer', 'busy', 'failed', 'unknown', 'cancelled')
        ${pendingSubtitlesFilter}
        AND notification_status = 'pending'
      ORDER BY updated_at ASC
      FOR UPDATE SKIP LOCKED
      LIMIT 20
    )
    UPDATE secretary_tasks t
    SET notification_status = 'sending', notification_claimed_at = now()
    FROM candidates c
    WHERE t.id = c.id
    RETURNING t.*
  `);
  const rows = (claim as unknown as { rows?: SecretaryTask[] }).rows ?? [];
  let sent = 0;
  for (const task of rows) {
    const delivered = await deliverSecretaryNotificationOnce(
      () => deps.notify(toSecretaryTaskReport(task)),
      async () => { await db.update(secretaryTasks).set({
        notificationStatus: "sent",
        notifiedAt: new Date(),
        notificationClaimedAt: null,
      }).where(and(eq(secretaryTasks.id, task.id), eq(secretaryTasks.notificationStatus, "sending"))); },
      async () => { await db.update(secretaryTasks).set({
        // Delivery is not proven either way (including transport/DB failure).
        // Keep the report; stop automatic retries, never claim it was sent.
        notificationStatus: "unknown",
        notificationClaimedAt: null,
      }).where(and(eq(secretaryTasks.id, task.id), eq(secretaryTasks.notificationStatus, "sending"))); },
      (error: any) => logger(`[Secretary] Report notification stopped for ${task.id}; delivery unknown, no automatic retry: ${error?.message ?? error}`),
    );
    if (delivered) sent++;
  }
  return sent;
}

export async function processSecretaryTasks(
  deps: SecretaryWorkerDependencies,
  logger: (message: string) => void = (message) => console.log(message),
): Promise<{ dialed: number; finalized: number; notified: number }> {
  if (!isDatabaseAvailable()) return { dialed: 0, finalized: 0, notified: 0 };
  await expireAmbiguousSecretaryStarts();
  await expireStaleSecretaryCalls();
  const finalized = await settleReadySecretaryReports(logger);
  await expireStaleSecretaryFinalizations();
  let dialed = 0;
  for (let i = 0; i < MAX_QUEUE_BATCH; i++) {
    if (!isSecretaryCallingWindow(new Date())) break;
    const claimed = await claimNextSecretaryTask();
    if (!claimed) break;
    try {
      // Only call once. On any ambiguous Twilio create failure, leave the row
      // in `starting`; the lease watchdog marks it unknown, never redials.
      const call = await deps.dial(claimed);
      if (!call?.sid || !/^CA[a-fA-F0-9]{32}$/.test(call.sid)) {
        logger(`[Secretary] Twilio returned no valid CallSid for task ${claimed.id}`);
        continue;
      }
      const attached = await attachSecretaryCall(claimed.id, call.sid, call.callId);
      if (!attached) {
        logger(`[Secretary] CallSid could not be attached to task ${claimed.id}; no retry will be attempted`);
        continue;
      }
      dialed++;
    } catch (error: any) {
      if (error instanceof SecretaryPreDialError) {
        const failed = await markSecretaryPreDialFailed(claimed.id);
        if (failed) continue;
      }
      logger(`[Secretary] Dial outcome is ambiguous for task ${claimed.id}; suppressing retry: ${error?.message ?? error}`);
      // Intentionally leave the durable `starting` lease in place for the
      // watchdog to transition to unknown and report to the user.
    }
  }
  const notified = await notifyTerminalTasks(deps, logger);
  return { dialed, finalized, notified };
}

let workerTimer: ReturnType<typeof setInterval> | null = null;
export function startSecretaryWorker(deps: SecretaryWorkerDependencies): boolean {
  if (workerTimer) return false;
  workerTimer = setInterval(() => {
    processSecretaryTasks(deps).catch((error: any) =>
      console.error(`[Secretary] Worker tick failed: ${error?.message ?? error}`),
    );
  }, POLL_MS);
  workerTimer.unref?.();
  return true;
}

export function stopSecretaryWorker(): void {
  if (!workerTimer) return;
  clearInterval(workerTimer);
  workerTimer = null;
}