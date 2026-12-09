// ---------------------------------------------------------------------------
// Hint usage analysis (Task: "which hints does the owner actually speak?").
//
// Matches each DELIVERED hint (sent suggestion with its English text) against
// the Owner utterances that follow it, using normalization + token/bigram
// overlap. Produces a per-call metric persisted into calls.metadata.hintUsage
// at call finalization, shown in the call diagnostics next to the latency
// stages. This is the primary quality metric for the Brain model.
//
// Honest by construction:
//  - a hint with no recorded text (old calls / pre-text telemetry) is counted
//    as "unknown", never guessed;
//  - only owner turns AFTER the hint was sent (and before the next sent hint,
//    within a bounded window) are candidates — the owner cannot have used a
//    hint before receiving it.
// ---------------------------------------------------------------------------

export interface UsageHint {
  utteranceId: number;
  text?: string;
  sentAt?: number;
  outcome: "sent" | "dropped";
}

export interface OwnerTurn {
  text: string;
  ts: number; // epoch ms when the owner finished the utterance
}

export type HintUsageVerdict = "full" | "partial" | "ignored" | "unknown";
export type HintUsageStatus = "verbatim" | "semantic" | "unused" | "unknown";

export interface HintUsageEntry {
  utteranceId: number;
  verdict: HintUsageVerdict;
  /** Three-state Russian-aligned label: verbatim (дословно), semantic (по смыслу), unused (не использована), unknown. */
  status: HintUsageStatus;
  score: number; // best coverage score in [0..1]; 0 for unknown
  /** Number of [...] bracket placeholders in this hint. */
  bracketsCount: number;
  /** The owner utterance that best matched (truncated), absent when ignored/unknown. */
  matchedOwnerText?: string;
}

export interface HintUsageSummary {
  delivered: number; // hints actually sent to the UI
  usedFull: number;
  usedPartial: number;
  ignored: number;
  unknown: number; // sent hints with no recorded text — cannot be matched
  /** Explicit three-state aliases: дословно / по смыслу / не использована. */
  usedVerbatim: number;
  usedSemantic: number;
  unused: number;
  /** (full + partial) / (delivered - unknown), % — null when nothing measurable. */
  usageRatePct: number | null;
  entries: HintUsageEntry[];
}

export interface HintBracketsSummary {
  totalHints: number;
  hintsWithBrackets: number;
  totalBracketGaps: number;
  perHint: { utteranceId: number; bracketsCount: number }[];
}

// Thresholds for the share of hint tokens found in an owner turn.
export const USAGE_FULL_THRESHOLD = 0.75;
export const USAGE_PARTIAL_THRESHOLD = 0.35;
// An owner turn later than this after the hint is never attributed to it.
export const USAGE_MATCH_WINDOW_MS = 120_000;

const STOP_WORDS = new Set([
  "the", "is", "am", "are", "was", "were", "be", "been", "to", "of", "in", "on", "at", "for",
  "it", "my", "me", "you", "your", "we", "our", "they", "this", "that", "and", "or", "but",
  "so", "just", "with", "about", "from", "have", "has", "had", "do", "does", "did", "can",
  "could", "would", "will", "please", "hi", "hello", "okay", "ok", "oh", "uh", "um", "man",
]);

const DIGIT_WORDS: Record<string, string> = {
  zero: "0", oh: "0", one: "1", two: "2", three: "3", four: "4",
  five: "5", six: "6", seven: "7", eight: "8", nine: "9",
};

const NEGATION_RE = /\b(not|n't|no|never|nothing|none|didn't|don't|can't|couldn't|haven't|isn't|aren't|wasn't|weren't)\b/i;

function expandContractions(text: string): string {
  return text
    .replace(/[’‘`]/g, "'")
    .replace(/\bisn't\b/gi, "is not")
    .replace(/\baren't\b/gi, "are not")
    .replace(/\bdon't\b/gi, "do not")
    .replace(/\bdoesn't\b/gi, "does not")
    .replace(/\bdidn't\b/gi, "did not")
    .replace(/\bcan't\b/gi, "can not")
    .replace(/\bcannot\b/gi, "can not")
    .replace(/\bhaven't\b/gi, "have not")
    .replace(/\bhasn't\b/gi, "has not")
    .replace(/\bwon't\b/gi, "will not")
    .replace(/\bi'm\b/gi, "i am")
    .replace(/\bit's\b/gi, "it is")
    .replace(/\bthat's\b/gi, "that is");
}

function stemToken(t: string): string {
  if (t.length <= 3 || /^\d+$/.test(t)) return t;
  if (t.endsWith("ing") && t.length > 5) return t.slice(0, -3);
  if (t.endsWith("ed") && t.length > 4) return t.slice(0, -2);
  if (t.endsWith("es") && t.length > 4) return t.slice(0, -2);
  if (t.endsWith("s") && !t.endsWith("ss") && t.length > 3) return t.slice(0, -1);
  return t;
}

/** Collapse consecutive spoken digit words ("nine five four") into digit strings ("954") so phone numbers match. */
function normalizeSpokenDigits(text: string): string {
  const words = text.split(/\s+/);
  const out: string[] = [];
  let buf = "";
  for (const w of words) {
    const clean = w.toLowerCase().replace(/[^a-z0-9]/g, "");
    if (clean in DIGIT_WORDS && (buf.length > 0 || clean !== "oh")) {
      buf += DIGIT_WORDS[clean];
    } else {
      if (buf) { out.push(buf); buf = ""; }
      out.push(w);
    }
  }
  if (buf) out.push(buf);
  return out.join(" ");
}

/** Count [...] bracket placeholders in a hint text. */
export function countBracketGaps(text: string | undefined): number {
  if (!text) return 0;
  return (text.match(/\[[^\[\]]+\]/g) ?? []).length;
}

/** Expand choice brackets like `[after a change / without changes]` into concrete branches; strip fill-in gaps like `[your ZIP]`. */
function expandHintBranches(hintText: string): { branches: string[]; hasFillInGap: boolean } {
  let hasFillInGap = false;
  let variants = [hintText];
  const re = /\[([^\[\]]+)\]/g;
  let match: RegExpExecArray | null;
  const matches: { full: string; inner: string }[] = [];
  while ((match = re.exec(hintText)) !== null) matches.push({ full: match[0], inner: match[1] });
  for (const m of matches) {
    if (m.inner.includes("/")) {
      const opts = m.inner.split("/").map(s => s.trim()).filter(Boolean);
      const next: string[] = [];
      for (const v of variants) {
        for (const opt of opts) {
          next.push(v.replace(m.full, opt));
          if (next.length >= 16) break;
        }
        if (next.length >= 16) break;
      }
      variants = next.length ? next : variants;
    } else {
      hasFillInGap = true;
      variants = variants.map(v => v.replace(m.full, " "));
    }
  }
  return { branches: variants, hasFillInGap };
}

/** Lowercase, strip punctuation/diacritics noise, collapse whitespace, tokenize. */
export function normalizeTokens(text: string): string[] {
  return normalizeSpokenDigits(expandContractions(text))
    .toLowerCase()
    .normalize("NFKD")
    .replace(/[\u0300-\u036f]/g, "")
    .replace(/[^a-z0-9\u00c0-\u024f\u0400-\u04ff\s']/g, " ") // keep latin (+accents) & cyrillic letters, digits
    .split(/\s+/)
    .filter((t) => t.length > 1);
}

function bigrams(tokens: string[]): string[] {
  const out: string[] = [];
  for (let i = 0; i + 1 < tokens.length; i++) out.push(`${tokens[i]} ${tokens[i + 1]}`);
  return out;
}

function rawBranchScore(branchText: string, ownerText: string): { exact: number; semantic: number; polarityMismatch: boolean } {
  const h = normalizeTokens(branchText);
  if (h.length === 0) return { exact: 0, semantic: 0, polarityMismatch: false };
  const oList = normalizeTokens(ownerText);
  const o = new Set(oList);
  const uniCovered = h.filter((t) => o.has(t)).length / h.length;
  const hb = bigrams(h);
  const ob = new Set(bigrams(oList));
  const biCovered = hb.length > 0 ? hb.filter((b) => ob.has(b)).length / hb.length : uniCovered;
  const exact = 0.6 * uniCovered + 0.4 * biCovered;

  // Content-token semantic match (stems, excluding stop words), checking both the full branch
  // and individual sentences (for multi-sentence hints like "I restarted it. Data works.").
  const oStems = new Set(oList.map(stemToken));
  const sentenceCoverage = (txt: string) => {
    const hc = normalizeTokens(txt).filter(t => !STOP_WORDS.has(t)).map(stemToken);
    return hc.length > 0 ? hc.filter(t => oStems.has(t)).length / hc.length : 0;
  };
  let contentCovered = sentenceCoverage(branchText);
  const parts = branchText.split(/[.!?]+/).map(s => s.trim()).filter(Boolean);
  if (parts.length > 1) {
    for (const part of parts) {
      const pc = sentenceCoverage(part);
      if (pc > contentCovered) contentCovered = pc;
    }
  }
  if (h.filter(t => !STOP_WORDS.has(t)).length === 0) contentCovered = uniCovered;

  // Polarity guard: only for fill-in gap hints (e.g. "The ZIP code is [ZIP code]"), where
  // owner negating ("I didn't see any ZIP code") echoes the noun with opposite meaning.
  const branchNeg = NEGATION_RE.test(expandContractions(branchText));
  const ownerNeg = NEGATION_RE.test(expandContractions(ownerText));
  const polarityMismatch = !branchNeg && ownerNeg && exact < USAGE_FULL_THRESHOLD;

  return { exact, semantic: Math.max(exact, contentCovered), polarityMismatch };
}

/**
 * Score how much of the HINT the owner turn covers, in [0..1].
 * Handles choice brackets `[A / B]` by evaluating each branch (owner picks one),
 * expands contractions, normalizes spoken digits, and checks polarity so
 * negating a fill-in hint ("I didn't see any ZIP code" vs "The ZIP code is [ZIP code]")
 * is never falsely counted as used.
 */
export function usageScore(hintText: string, ownerText: string): number {
  const { branches, hasFillInGap } = expandHintBranches(hintText);
  let best = 0;
  for (const branch of branches) {
    const r = rawBranchScore(branch, ownerText);
    if (hasFillInGap && r.polarityMismatch) continue;
    const score = Math.max(r.exact, r.semantic * 0.72);
    if (score > best) best = score;
  }
  return Math.min(1, best);
}

function classifyTurnMatch(hintText: string, ownerText: string): { verdict: HintUsageVerdict; status: HintUsageStatus; score: number } {
  const { branches, hasFillInGap } = expandHintBranches(hintText);
  let bestExact = 0;
  let bestSemantic = 0;
  let validFound = false;
  for (const branch of branches) {
    const r = rawBranchScore(branch, ownerText);
    if (hasFillInGap && r.polarityMismatch) continue;
    validFound = true;
    if (r.exact > bestExact) bestExact = r.exact;
    if (r.semantic > bestSemantic) bestSemantic = r.semantic;
  }
  if (!validFound && bestExact < USAGE_FULL_THRESHOLD) {
    return { verdict: "ignored", status: "unused", score: 0 };
  }
  if (bestExact >= USAGE_FULL_THRESHOLD) {
    return { verdict: "full", status: "verbatim", score: bestExact };
  }
  // If hint has fill-in gap (like "My ZIP code is [your ZIP]"), require stronger match so
  // unrelated filler words do not count as supplying the missing fact.
  const effectiveSemantic = hasFillInGap ? bestExact : bestSemantic;
  if (bestExact >= USAGE_PARTIAL_THRESHOLD || effectiveSemantic >= 0.45) {
    return { verdict: "partial", status: "semantic", score: Math.max(bestExact, effectiveSemantic * 0.72) };
  }
  return { verdict: "ignored", status: "unused", score: bestExact };
}

export function computeHintBrackets(hints: UsageHint[]): HintBracketsSummary {
  const sent = hints.filter((h) => h.outcome === "sent");
  const perHint = sent.slice(0, 200).map((h) => ({
    utteranceId: h.utteranceId,
    bracketsCount: countBracketGaps(h.text),
  }));
  return {
    totalHints: sent.length,
    hintsWithBrackets: perHint.filter((x) => x.bracketsCount > 0).length,
    totalBracketGaps: perHint.reduce((sum, x) => sum + x.bracketsCount, 0),
    perHint,
  };
}

export function computeHintUsage(hints: UsageHint[], ownerTurns: OwnerTurn[]): HintUsageSummary {
  const sent = hints
    .filter((h) => h.outcome === "sent" && h.sentAt != null)
    .sort((a, b) => a.sentAt! - b.sentAt!);
  const turns = [...ownerTurns].sort((a, b) => a.ts - b.ts);

  const entries: HintUsageEntry[] = [];
  let usedFull = 0, usedPartial = 0, ignored = 0, unknown = 0;

  for (let i = 0; i < sent.length; i++) {
    const hint = sent[i];
    const bracketsCount = countBracketGaps(hint.text);
    if (!hint.text || normalizeTokens(hint.text).length === 0) {
      unknown++;
      entries.push({ utteranceId: hint.utteranceId, verdict: "unknown", status: "unknown", score: 0, bracketsCount });
      continue;
    }
    // Attribution window: after this hint was sent, before the next sent hint
    // (an owner line spoken after a NEWER hint belongs to that hint), bounded.
    const windowStart = hint.sentAt!;
    const nextSentAt = i + 1 < sent.length ? sent[i + 1].sentAt! : Infinity;
    const windowEnd = Math.min(nextSentAt, windowStart + USAGE_MATCH_WINDOW_MS);

    let bestMatch: { verdict: HintUsageVerdict; status: HintUsageStatus; score: number } = {
      verdict: "ignored", status: "unused", score: 0,
    };
    let bestText: string | undefined;
    const rank = (v: HintUsageVerdict) => (v === "full" ? 3 : v === "partial" ? 2 : 1);
    for (const turn of turns) {
      if (turn.ts < windowStart) continue;
      if (turn.ts >= windowEnd) break;
      const m = classifyTurnMatch(hint.text, turn.text);
      if (rank(m.verdict) > rank(bestMatch.verdict) || (rank(m.verdict) === rank(bestMatch.verdict) && m.score > bestMatch.score)) {
        bestMatch = m;
        bestText = turn.text;
      }
    }

    if (bestMatch.verdict === "full") usedFull++;
    else if (bestMatch.verdict === "partial") usedPartial++;
    else ignored++;

    entries.push({
      utteranceId: hint.utteranceId,
      verdict: bestMatch.verdict,
      status: bestMatch.status,
      score: Math.round(bestMatch.score * 100) / 100,
      bracketsCount,
      ...(bestMatch.verdict !== "ignored" && bestText ? { matchedOwnerText: bestText.slice(0, 200) } : {}),
    });
  }

  const measurable = sent.length - unknown;
  return {
    delivered: sent.length,
    usedFull,
    usedPartial,
    ignored,
    unknown,
    usedVerbatim: usedFull,
    usedSemantic: usedPartial,
    unused: ignored,
    usageRatePct: measurable > 0 ? Math.round(((usedFull + usedPartial) / measurable) * 100) : null,
    entries: entries.slice(0, 200), // metadata stays bounded, same cap as hintLatency
  };
}
