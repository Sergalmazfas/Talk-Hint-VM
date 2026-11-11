import type { RehearsalResult } from "./rehearsal";

/** A view of saved Leva findings, NOT a fresh model or acoustic measurement. */
export function rehearsalMetrics(result: RehearsalResult) {
  const leva = result.rehearsal.review.leva as any;
  const hasSpeech = result.turns.some(t => t.role === "secretary" && t.text.trim());
  const metric = (kind: string) => {
    const value = leva?.manners?.find((m: any) => m.kind === kind)?.value;
    return hasSpeech && Number.isSafeInteger(value) && value >= 0 ? value as number : null;
  };
  const total = result.rehearsal.scene.plan.sayAsk.length;
  // New structured evidence keeps plan items first; extra prohibitions follow.
  const checklist = leva?.dialogue?.checklist;
  const validCoverage = result.rehearsal.version.id === "manners-v1" && Array.isArray(checklist) &&
    Array.from({ length: total }, (_, i) => checklist.filter((r: any) => r.index === i)).every(rows => rows.length === 1);
  const last = result.turns.at(-1);
  return {
    repeated_introductions: metric("repeat_intro"),
    repeat_questions: metric("repeat_questions"),
    closed: validCoverage ? checklist.filter((r: any) => r.index < total && r.index >= 0 && r.closed === true).length : null,
    total,
    reviewStatus: result.rehearsal.review.status,
    qaVerdict: (result.rehearsal.review.toma as any)?.verdict ?? null,
    endReason: result.reason ?? null,
    lastTurn: last ? { role: last.role, text: last.text, atMs: last.atMs } : null,
  };
}
