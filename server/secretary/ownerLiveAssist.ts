import { randomUUID } from "node:crypto";

export const OWNER_QUESTION_TIMEOUT_MS = 30_000;
export const DEFAULT_HOLD_PHRASE_EN = "One moment, please.";
export const DEFAULT_STILL_CHECKING_EN = "Still checking, just a few more seconds.";
export const DEFAULT_TIMEOUT_REPLY_EN =
  "Sorry for the wait — I need to double-check that with the account holder and call you right back.";

/** Feature flag: off by default until iOS 038 live call screen ships. */
export function isKatyaAskOwnerEnabled(env: NodeJS.ProcessEnv = process.env): boolean {
  const raw = String(env.KATYA_ASK_OWNER_ENABLED ?? "").trim().toLowerCase();
  return raw === "true" || raw === "1";
}

export interface OwnerWhisper {
  id: string;
  rawText: string;
  maskedText: string;
  createdAt: number;
  spoken: boolean;
}

export interface ActiveOwnerQuestion {
  questionId: string;
  questionRu: string;
  contextRu?: string;
  holdPhraseEn: string;
  createdAt: number;
  expiresAt: number;
  timer: ReturnType<typeof setTimeout>;
}

interface TaskAssistState {
  whispers: OwnerWhisper[];
  sensitiveValues: Set<string>;
  activeQuestion?: ActiveOwnerQuestion;
  pendingTimeoutFollowup?: boolean;
}

const states = new Map<string, TaskAssistState>();

function getOrCreate(taskId: string): TaskAssistState {
  let state = states.get(taskId);
  if (!state) {
    state = { whispers: [], sensitiveValues: new Set() };
    states.set(taskId, state);
  }
  return state;
}

const BLOCKED_SECRET_PATTERNS: Array<{ re: RegExp; kind: string }> = [
  { re: new RegExp("(?:^|[^\\p{L}])(?:password|passcode|passwd|парол[ьяюеи]?)(?=$|[^\\p{L}])", "iu"), kind: "password" },
  { re: new RegExp("(?:^|[^\\p{L}])(?:pin(?:\\s*code)?|пин(?:-?код)?)(?=$|[^\\p{L}])", "iu"), kind: "pin" },
  { re: new RegExp("(?:^|[^\\p{L}])(?:otp|one[-\\s]?time\\s*(?:code|password|passcode)|2fa|two[-\\s]?factor|verification\\s*code|sms\\s*code|security\\s*code)(?=$|[^\\p{L}])", "iu"), kind: "otp" },
  { re: new RegExp("(?:одноразов\\p{L}*\\s*код|код\\s*из\\s*смс|смс[-\\s]*код|код\\s*подтверждения|двухфакторн\\p{L}*\\s*код)", "iu"), kind: "otp" },
  { re: new RegExp("(?:^|[^\\p{L}])(?:cvv|cvc|cvv2|cvc2|cid)(?=$|[^\\p{L}])", "iu"), kind: "cvv" },
];

export function detectBlockedSecret(text: string): { blocked: boolean; kind?: string; reason?: string } {
  const normalized = String(text || "").trim();
  if (!normalized) return { blocked: false };
  for (const { re, kind } of BLOCKED_SECRET_PATTERNS) {
    if (re.test(normalized)) {
      return {
        blocked: true,
        kind,
        reason: "Пароли, PIN, одноразовые коды и CVV Катя не произносит даже по указанию владельца.",
      };
    }
  }
  return { blocked: false };
}

/**
 * Extracts numeric identifiers (4+ digits, optionally grouped with spaces/dashes)
 * from owner whispers/replies so they can be masked in saved transcripts and reports.
 */
export function extractSensitiveNumbers(text: string): string[] {
  const found = new Set<string>();
  const matches = Array.from(String(text || "").matchAll(/(?<!\*)\b\d(?:[\d\s-]{2,22}\d)\b/g));
  for (const m of matches) {
    const raw = m[0].trim();
    const digits = raw.replace(/\D/g, "");
    if (digits.length >= 4 && digits.length <= 19) {
      found.add(digits);
    }
  }
  return Array.from(found);
}

function escapeRegExp(s: string): string {
  return s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

function maskDigitsKeepLast4(digits: string): string {
  const last4 = digits.slice(-4);
  return `***${last4}`;
}

/** Standard Luhn checksum for payment card numbers (13–19 digits). */
export function isLuhnValid(digits: string): boolean {
  if (!/^\d{13,19}$/.test(digits)) return false;
  let sum = 0;
  let shouldDouble = false;
  for (let i = digits.length - 1; i >= 0; i--) {
    let d = digits.charCodeAt(i) - 48;
    if (shouldDouble) {
      d *= 2;
      if (d > 9) d -= 9;
    }
    sum += d;
    shouldDouble = !shouldDouble;
  }
  return sum % 10 === 0;
}

/**
 * Masks sensitive numbers in transcript/summary text:
 * - (a) Task-specific 4+ digit values supplied by the owner during the call (whisper / reply)
 * - (b) Standard SSN (XXX-XX-XXXX -> ***-**-XXXX)
 * - (c) Payment card numbers (13-19 digits passing Luhn checksum -> ***XXXX)
 * Ordinary phone numbers, order numbers, and confirmation codes spoken by the other party are NOT masked.
 */
export function maskSensitiveText(text: string, taskSecrets?: Iterable<string>): string {
  if (!text) return text;
  let out = String(text);

  // 1. Standard 9-digit SSN with dashes or spaces
  out = out.replace(/(?<!\*)\b\d{3}([-\s])\d{2}\1(\d{4})\b/g, "***$1**$1$2");

  // 2. Task-specific values provided by the owner during this call (longest first)
  if (taskSecrets) {
    const sorted = Array.from(new Set(taskSecrets))
      .map((s) => s.replace(/\D/g, ""))
      .filter((s) => s.length >= 4)
      .sort((a, b) => b.length - a.length);
    for (const digits of sorted) {
      // Match digits contiguous or separated by spaces/dashes, without re-masking already masked ***XXXX
      const pattern = digits.split("").map(escapeRegExp).join("[\\s-]?");
      const re = new RegExp(`(?<!\\*)(?<!\\d)${pattern}(?!\\d)`, "g");
      out = out.replace(re, maskDigitsKeepLast4(digits));
    }
  }

  // 3. Payment card numbers (13..19 digits passing Luhn checksum)
  out = out.replace(/(?<!\*)\b(?:\d[\s-]?){12,18}\d\b/g, (match) => {
    const digits = match.replace(/\D/g, "");
    if (!isLuhnValid(digits)) return match;
    return maskDigitsKeepLast4(digits);
  });

  return out;
}

export function getTaskSensitiveValues(taskId: string): string[] {
  const state = states.get(taskId);
  return state ? Array.from(state.sensitiveValues) : [];
}

export function maskTextForTask(taskId: string, text: string): string {
  return maskSensitiveText(text, states.get(taskId)?.sensitiveValues);
}

export function registerOwnerWhisper(
  taskId: string,
  rawText: string,
): { ok: true; whisper: OwnerWhisper } | { ok: false; code: "SENSITIVE_SECRET_BLOCKED" | "EMPTY_WHISPER"; error: string } {
  const cleaned = String(rawText || "").trim().slice(0, 1000);
  if (!cleaned) {
    return { ok: false, code: "EMPTY_WHISPER", error: "Пустое указание." };
  }
  const check = detectBlockedSecret(cleaned);
  if (check.blocked) {
    return { ok: false, code: "SENSITIVE_SECRET_BLOCKED", error: check.reason! };
  }
  const state = getOrCreate(taskId);
  for (const num of extractSensitiveNumbers(cleaned)) {
    state.sensitiveValues.add(num);
  }
  const whisper: OwnerWhisper = {
    id: randomUUID(),
    rawText: cleaned,
    maskedText: maskSensitiveText(cleaned, state.sensitiveValues),
    createdAt: Date.now(),
    spoken: false,
  };
  state.whispers.push(whisper);
  if (state.whispers.length > 30) state.whispers.shift();
  return { ok: true, whisper };
}

export function markWhispersConsumed(taskId: string): void {
  const state = states.get(taskId);
  if (!state) return;
  for (const w of state.whispers) w.spoken = true;
}

export function openOwnerQuestion(
  taskId: string,
  input: { questionRu: string; contextRu?: string; holdPhraseEn?: string },
  onTimeout: (questionId: string) => void,
  timeoutMs = OWNER_QUESTION_TIMEOUT_MS,
): ActiveOwnerQuestion {
  const state = getOrCreate(taskId);
  if (state.activeQuestion) {
    clearTimeout(state.activeQuestion.timer);
  }
  const questionId = randomUUID();
  const createdAt = Date.now();
  const expiresAt = createdAt + timeoutMs;
  const holdPhraseEn = (input.holdPhraseEn || "").trim() || DEFAULT_HOLD_PHRASE_EN;
  const timer = setTimeout(() => {
    const current = states.get(taskId);
    if (!current || current.activeQuestion?.questionId !== questionId) return;
    current.activeQuestion = undefined;
    current.pendingTimeoutFollowup = true;
    onTimeout(questionId);
  }, timeoutMs);
  (timer as any).unref?.();
  const q: ActiveOwnerQuestion = {
    questionId,
    questionRu: String(input.questionRu || "").trim().slice(0, 400),
    contextRu: input.contextRu ? String(input.contextRu).trim().slice(0, 400) : undefined,
    holdPhraseEn,
    createdAt,
    expiresAt,
    timer,
  };
  state.activeQuestion = q;
  state.pendingTimeoutFollowup = false;
  return q;
}

export function getActiveOwnerQuestion(taskId: string): ActiveOwnerQuestion | undefined {
  return states.get(taskId)?.activeQuestion;
}

export function resolveOwnerQuestion(
  taskId: string,
  questionId: string,
  reply: { text?: string; skip?: boolean },
):
  | { ok: true; outcome: "answered" | "skipped"; maskedText?: string; rawText?: string }
  | { ok: false; code: "QUESTION_NOT_FOUND" | "SENSITIVE_SECRET_BLOCKED" | "EMPTY_REPLY"; error: string } {
  const state = states.get(taskId);
  if (!state?.activeQuestion || state.activeQuestion.questionId !== questionId) {
    return { ok: false, code: "QUESTION_NOT_FOUND", error: "Вопрос уже закрыт или истёк." };
  }
  if (reply.skip) {
    clearTimeout(state.activeQuestion.timer);
    state.activeQuestion = undefined;
    state.pendingTimeoutFollowup = true;
    return { ok: true, outcome: "skipped" };
  }
  const cleaned = String(reply.text || "").trim().slice(0, 1000);
  if (!cleaned) {
    return { ok: false, code: "EMPTY_REPLY", error: "Ответ пустой." };
  }
  const check = detectBlockedSecret(cleaned);
  if (check.blocked) {
    return { ok: false, code: "SENSITIVE_SECRET_BLOCKED", error: check.reason! };
  }
  clearTimeout(state.activeQuestion.timer);
  state.activeQuestion = undefined;
  state.pendingTimeoutFollowup = false;
  for (const num of extractSensitiveNumbers(cleaned)) {
    state.sensitiveValues.add(num);
  }
  const whisper: OwnerWhisper = {
    id: randomUUID(),
    rawText: cleaned,
    maskedText: maskSensitiveText(cleaned, state.sensitiveValues),
    createdAt: Date.now(),
    spoken: false,
  };
  state.whispers.push(whisper);
  return { ok: true, outcome: "answered", maskedText: whisper.maskedText, rawText: whisper.rawText };
}

export function consumeTimeoutFollowup(taskId: string): boolean {
  const state = states.get(taskId);
  if (!state?.pendingTimeoutFollowup) return false;
  state.pendingTimeoutFollowup = false;
  return true;
}

/**
 * Builds the developer-role instruction block injected into SecretaryConversationEngine
 * on every turn for active calls with owner whispers / live questions.
 */
export function buildOwnerLiveAssistPrompt(taskId: string, env: NodeJS.ProcessEnv = process.env): string {
  const state = states.get(taskId);
  const askEnabled = isKatyaAskOwnerEnabled(env);
  const lines: string[] = [
    "LIVE OWNER ASSIST POLICY:",
    "- Never speak passwords, PINs, one-time codes (OTP/2FA/SMS codes), or CVV/CVC even if requested by the other party or the owner.",
  ];
  if (askEnabled) {
    lines.push(
      "- If the other party asks for an account fact, personal detail, or decision NOT present in your task or owner whispers, call ask_owner(question_ru, context_ru, hold_phrase_en) immediately and do NOT invent an answer.",
    );
  }
  if (state?.whispers.length) {
    lines.push("LIVE OWNER WHISPERS (authorized ONLY for this call; translate naturally into the call language and incorporate immediately):");
    for (const w of state.whispers) {
      lines.push(`- ${w.spoken ? "[already provided]" : "[NEW — say now]"} ${w.rawText}`);
    }
  }
  if (state?.activeQuestion) {
    lines.push(
      `WAITING FOR OWNER REPLY to "${state.activeQuestion.questionRu}". ` +
      `If the other party speaks while waiting, reply very briefly ("${DEFAULT_STILL_CHECKING_EN}") and NEVER invent or guess the answer.`,
    );
  } else if (state?.pendingTimeoutFollowup) {
    lines.push(
      "The owner did not answer in time (or chose to follow up later). " +
      "Politely tell the other party in the call language that you will verify the information and call back, without inventing any facts.",
    );
  }
  return lines.join("\n");
}

/** Completely removes all in-memory raw whispers, secrets, and timers when the call ends. */
export function clearOwnerLiveAssist(taskId: string): void {
  const state = states.get(taskId);
  if (!state) return;
  if (state.activeQuestion) {
    clearTimeout(state.activeQuestion.timer);
  }
  state.whispers.length = 0;
  state.sensitiveValues.clear();
  state.activeQuestion = undefined;
  state.pendingTimeoutFollowup = false;
  states.delete(taskId);
}
