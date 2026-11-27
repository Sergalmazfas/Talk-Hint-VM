import { z } from "zod";
import { productHash as hash } from "./productHash";
import type { StateStore } from "./store";
import type { SecretaryEvidence } from "./secretaryReview";
import { compactFailures, compactIntakeValidator } from "./secretaryCompact";
import { correctionCandidateSchema, type CorrectionCandidate } from "./correctionCandidate";
import { compactQASchema } from "../../shared/secretaryCompactReview";
import { reportOrigin } from "../callLab/processReport";

const sha = z.string().regex(/^[a-f0-9]{64}$/);
export const correctionReviewSchema = z.object({
  evidenceHash: sha, candidateHash: sha, originalHash: sha,
  qa: compactQASchema, summaryAccepted: z.boolean(),
  // Explain each earlier false/null decision, not just a global "approved".
  resolutions: z.array(z.object({ role: z.enum(["gleb", "leva"]),
    action: z.number().int().min(1).max(4), explanation: z.string().trim().min(20).max(2000),
  }).strict()).max(8),
  note: z.string().trim().min(20).max(4000),
}).strict();
type Review = z.infer<typeof correctionReviewSchema>;
export type ReportCorrection = {
  ownerId: string; environment: string; reportKey: string; callSid: string;
  preparedBy: string; reviewerId: string; at: string;
  original: unknown; originalHash: string; evidence: SecretaryEvidence; evidenceHash: string;
  candidate: CorrectionCandidate; candidateHash: string; validation: string[];
  status: "draft" | "accepted" | "sending" | "sent_confirmed" | "unknown";
  review?: { actor: string; at: string; output: Review };
  revisions?: { candidate: CorrectionCandidate; hash: string; at: string; validation: string[] }[];
  delivery?: { authorizedBy: string; at: string; messageId: string; gmailId?: string; confirmedAt?: string };
};
export type CorrectionScope = { ownerId: string; environment: string; reportKey: string };
export const correctionKey = (scope: CorrectionScope) => hash(["owner-report-correction-v1", scope]);
const failures = (e: SecretaryEvidence, c: CorrectionCandidate) => [
  ...(!compactIntakeValidator(e.intakeSource).safeParse(c.intake).success ? ["GLEB_CANDIDATE_INVALID"] : []),
  ...compactFailures("author", c.author, e).map(x => `author:${x}`),
  ...compactFailures("review", c.review, e).map(x => `review:${x}`),
  ...compactFailures("summary", c.summary, e).map(x => `summary:${x}`),
  ...(c.scopeNotes?.some(note => note.turns.length !== e.transcript.length ||
    new Set(note.turns).size !== e.transcript.length || note.turns.some(t => !e.transcript[t]))
    ? ["SCOPE_NOTE_NEEDS_FULL_TRANSCRIPT"] : []),
];
function assertHashes(r: ReportCorrection) {
  if (hash(r.evidence) !== r.evidenceHash || hash(r.candidate) !== r.candidateHash ||
      hash(r.original) !== r.originalHash) throw Error("CORRECTION_CONTENT_CHANGED");
}
export function correctionAccepted(r: ReportCorrection): boolean {
  try {
    assertHashes(r);
    const review = r.review, output = correctionReviewSchema.parse(review?.output);
    return ["accepted", "sending", "sent_confirmed", "unknown"].includes(r.status) &&
      !!review && review.actor === r.reviewerId && review.actor !== r.ownerId &&
      review.actor !== r.preparedBy && output.candidateHash === r.candidateHash &&
      output.evidenceHash === r.evidenceHash && output.originalHash === r.originalHash &&
      output.summaryAccepted && output.qa.checks.every(c => c.confirmed === true) &&
      failures(r.evidence, r.candidate).length === 0 &&
      compactFailures("review", output.qa, r.evidence).length === 0 &&
      r.candidate.review.checks.filter(c => c.confirmed !== true)
        .every(c => output.resolutions.some(x => x.role === c.role && x.action === c.action));
  } catch { return false; }
}
function scoped(r: ReportCorrection | undefined, scope: CorrectionScope): ReportCorrection {
  if (!r || r.ownerId !== scope.ownerId || r.environment !== scope.environment || r.reportKey !== scope.reportKey)
    throw Error("CORRECTION_NOT_FOUND");
  return r;
}
/** No provider imports and no budget changes. All transitions use the existing
 * locked CrewStore row. Original call/report/outbox remain untouched. */
export class ReportCorrectionService {
  constructor(private store: StateStore, private scope: CorrectionScope,
    private now: () => Date = () => new Date()) {}
  async status() {
    const s = await this.store.read();
    return structuredClone(scoped(s.reportCorrections?.[correctionKey(this.scope)], this.scope));
  }
  async prepare(actor: string, input: {
    reviewerId: string; callSid: string; original: unknown; evidence: SecretaryEvidence; candidate: unknown;
  }) {
    if (actor !== this.scope.ownerId) throw Error("CORRECTION_OWNER_REQUIRED");
    if (!input.reviewerId || input.reviewerId === actor) throw Error("INDEPENDENT_REVIEWER_REQUIRED");
    const candidate = correctionCandidateSchema.parse(input.candidate);
    const r: ReportCorrection = { ...this.scope, preparedBy: actor, reviewerId: input.reviewerId,
      callSid: input.callSid, at: this.now().toISOString(), original: structuredClone(input.original),
      originalHash: hash(input.original), evidence: structuredClone(input.evidence), evidenceHash: hash(input.evidence),
      candidate, candidateHash: hash(candidate), validation: failures(input.evidence, candidate), status: "draft" };
    return this.store.change(s => {
      const records = s.reportCorrections ??= {}, key = correctionKey(this.scope), old = records[key];
      if (old) {
        assertHashes(old);
        if (old.candidateHash === r.candidateHash && old.originalHash === r.originalHash &&
            old.evidenceHash === r.evidenceHash && old.reviewerId === r.reviewerId)
          return structuredClone(old);
        if (old.status === "draft" && old.originalHash === r.originalHash &&
            old.evidenceHash === r.evidenceHash && old.reviewerId === r.reviewerId) {
          r.revisions = [...(old.revisions ?? []), { candidate: old.candidate, hash: old.candidateHash,
            at: old.at, validation: old.validation }];
          records[key] = r;
          return structuredClone(r);
        }
        // No reset after acceptance, especially after an ambiguous send.
        throw Error("CORRECTION_ALREADY_EXISTS");
      }
      records[key] = r;
      return structuredClone(r);
    });
  }
  async review(actor: string, value: unknown) {
    const output = correctionReviewSchema.parse(value);
    return this.store.change(s => {
      const r = scoped(s.reportCorrections?.[correctionKey(this.scope)], this.scope);
      assertHashes(r);
      if (actor !== r.reviewerId || actor === r.preparedBy || actor === r.ownerId)
        throw Error("INDEPENDENT_REVIEWER_REQUIRED");
      if (r.status !== "draft") throw Error("CORRECTION_REVIEW_ALREADY_FINAL");
      if (output.evidenceHash !== r.evidenceHash || output.candidateHash !== r.candidateHash ||
          output.originalHash !== r.originalHash) throw Error("CORRECTION_REVIEW_STALE");
      const errors = failures(r.evidence, r.candidate);
      errors.push(...compactFailures("review", output.qa, r.evidence));
      // Review is a NEW independently authenticated assessment, not an edit to
      // the old flags. Keep both assessments, including all original negatives.
      const unresolved = r.candidate.review.checks.filter(c => c.confirmed !== true);
      const ids = output.resolutions.map(c => `${c.role}:${c.action}`);
      if (new Set(ids).size !== ids.length || unresolved.some(c => !ids.includes(`${c.role}:${c.action}`)))
        errors.push("PREVIOUS_QA_UNRESOLVED");
      if (!output.summaryAccepted || output.qa.checks.some(c => c.confirmed !== true))
        errors.push("INDEPENDENT_QA_NOT_CONFIRMED");
      if (errors.length) throw Error(`CORRECTION_QA_REJECTED:${Array.from(new Set(errors)).join(",")}`);
      r.review = { actor, at: this.now().toISOString(), output };
      r.status = "accepted";
      return structuredClone(r);
    });
  }
  /** Explicit owner authorization of this exact version; transport verifies
   * Gmail binding, SENT id and runtime permission. A lost acknowledgement is
   * UNKNOWN, never a permission to retry sending. */
  async deliver(actor: string, candidateHash: string, transport: {
    send: (messageId: string, letter: { subject: string; body: string }) => Promise<string>;
    confirm: (messageId: string, gmailId: string) => Promise<boolean>;
  }) {
    if (actor !== this.scope.ownerId) throw Error("CORRECTION_OWNER_REQUIRED");
    const claim = await this.store.change(s => {
      const r = scoped(s.reportCorrections?.[correctionKey(this.scope)], this.scope);
      assertHashes(r);
      if (r.candidateHash !== candidateHash) throw Error("CORRECTION_VERSION_NOT_APPROVED");
      if (["sending", "sent_confirmed", "unknown"].includes(r.status)) return null;
      if (r.status !== "accepted" || !correctionAccepted(r)) throw Error("CORRECTION_QA_REQUIRED");
      r.status = "sending";
      r.delivery = { authorizedBy: actor, at: this.now().toISOString(),
        messageId: `${correctionKey(this.scope)}@talkhint-lab.invalid` };
      return structuredClone(r);
    });
    if (!claim) return this.status();
    try {
      const gmailId = await transport.send(claim.delivery!.messageId, correctionLetter(claim));
      if (!/^[A-Za-z0-9_-]{1,128}$/.test(gmailId)) throw Error("CORRECTION_SEND_UNKNOWN");
      await this.store.change(s => {
        const r = scoped(s.reportCorrections?.[correctionKey(this.scope)], this.scope);
        r.delivery!.gmailId = gmailId;
      });
      const confirmed = await transport.confirm(claim.delivery!.messageId, gmailId);
      await this.store.change(s => {
        const r = scoped(s.reportCorrections?.[correctionKey(this.scope)], this.scope);
        r.status = confirmed ? "sent_confirmed" : "unknown";
        if (confirmed) r.delivery!.confirmedAt = this.now().toISOString();
      });
    } catch {
      await this.store.change(s => {
        scoped(s.reportCorrections?.[correctionKey(this.scope)], this.scope).status = "unknown";
      });
    }
    return this.status();
  }
  /** After restart, never resend an in-flight attempt. Confirm only an already
   * saved Gmail id. Missing acknowledgement requires manual investigation. */
  async reconcile(confirm: (messageId: string, gmailId: string) => Promise<boolean>) {
    const r = await this.status();
    if (!["sending", "unknown"].includes(r.status)) return r;
    const sent = r.delivery?.gmailId
      ? await confirm(r.delivery.messageId, r.delivery.gmailId) : false;
    await this.store.change(s => {
      const live = scoped(s.reportCorrections?.[correctionKey(this.scope)], this.scope);
      if (!["sending", "unknown"].includes(live.status)) return;
      live.status = sent ? "sent_confirmed" : "unknown";
      if (sent) live.delivery!.confirmedAt = this.now().toISOString();
    });
    return this.status();
  }
}
export function correctionLetter(r: ReportCorrection) {
  const summary = r.candidate.summary;
  const accepted = correctionAccepted(r);
  return { subject: `${accepted ? "" : "ЧЕРНОВИК · "}Катя · исправленный итог сохранённого звонка`,
    body: [
      `Цель: ${(r.evidence.intakeSource?.plan as any)?.goal ?? "нет данных"}`,
      ...summary.learned.map(f => f.text),
      ...(r.candidate.scopeNotes ?? []).map(note => `${note.text} (оценка всего сохранённого разговора; не одной прощальной фразы)`),
      "Выводы команды:", summary.broken.text,
      ...summary.planFact.map(f => `${f.expectation}: ${f.fact} (${f.status})`),
      accepted ? "Исправлен формат разбора и выполнена отдельная независимая проверка; новый звонок не выполнялся." :
        "Независимая приёмка не получена. Это черновик, не разрешение на отправку; новый звонок не выполнялся.",
      "Подтверждения по сохранённому разговору:",
      ...summary.learned.flatMap(f => {
        const context = r.evidence.transcript.map((t, turn) => ({ ...t, turn }))
          .slice(0, Math.max(0, f.turn)).reverse().find(t => t.speaker === "secretary" &&
            !r.evidence.speechAudit?.controlTurns?.includes(t.turn));
        return [...(context ? [`Предшествующая реплика ${context.turn}: ${context.text}`] : []),
          `Реплика ${f.turn}: ${f.quote || "нет подтверждённой цитаты"}`];
      }),
      `Полный исходный разбор: ${reportOrigin(r.environment)}/api/admin/call-lab/reports/${r.reportKey}`,
      `Версия исправления: ${r.candidateHash}; независимая проверка: ${r.review?.at ?? "не принята"}`,
      "Цена относится к моменту исходного звонка. Действия вне сохранённого разговора не проверялись.",
    ].join("\n") };
}
