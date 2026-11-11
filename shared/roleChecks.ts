import { z } from "zod";
import { strictObject } from "./teamReview";
export const roleChecksSchema = z.object({ checks: z.array(z.object({
  action: z.number().int().min(1).max(4),
  verdict: z.enum(["верно", "неверно", "недоказуемо"]),
  reason: z.string().min(1).max(400), quote: z.string().max(600).nullable(),
}).strict().refine(r => r.verdict === "недоказуемо" || !!r.quote?.trim())
  .refine(r => !/(?:схем[аыуе]|schema|имена? полей|названи[ея] пол[яе]|пол[ея].{0,30}\b(?:done|confirmed|duties_done|intake_checks|author_checks)\b)/i.test(r.reason),
    "Reviewer must assess facts, not field names or schemas")).length(4)
  .refine(rows => new Set(rows.map(r => r.action)).size === 4) }).strict();
export type RoleChecks = z.infer<typeof roleChecksSchema>;
export const roleChecksJsonSchema = strictObject({ checks: { type: "array",
  description: "Exactly four actions, 1..4, once each. One short reason and exact quote per action.",
  items: strictObject({ action: { type: "integer", enum: [1, 2, 3, 4] },
    verdict: { type: "string", enum: ["верно", "неверно", "недоказуемо"] },
    reason: { type: "string" }, quote: { type: ["string", "null"] } }) } });
export function aggregateRoleChecks(receiver: RoleChecks, controller: RoleChecks,
  author: any = {}) {
  const map = (r: RoleChecks) => r.checks.map(c => ({
    duty: c.action, confirmed: c.verdict === "верно" ? true : c.verdict === "неверно" ? false : null,
    evidence: c.quote, note: c.reason,
  }));
  const both = [...receiver.checks, ...controller.checks];
  return { intake_checks: map(receiver), author_checks: map(controller),
    missed: both.filter(c => c.verdict === "недоказуемо").map(c => c.reason).slice(0, 5),
    issues: both.filter(c => c.verdict === "неверно").map(c => c.reason).slice(0, 5),
    execution: author?.execution ?? null, broken_at: author?.broken_at ?? null,
    note: "Итог собран кодом из двух отдельных проверок; форма не оценивалась моделью." };
}
