import { z } from "zod";

const line = z.string().trim().min(1).max(500);
const date = z.string().regex(/^\d{4}-\d{2}-\d{2}$/).refine(s => {
  const d = new Date(s + "T12:00:00Z");
  return Number.isFinite(+d) && d.toISOString().slice(0, 10) === s;
});
const time = z.string().regex(/^(?:[01]\d|2[0-3]):[0-5]\d$/);
const zone = z.string().max(80).refine(s => {
  try { new Intl.DateTimeFormat("en", { timeZone: s }); return true; } catch { return false; }
});
const preparationSchema = z.object({
  taskEvidence: line,
  essentialFacts: z.array(z.object({
    label: line, state: z.enum(["known", "missing", "owner_unknown", "ambiguous"]),
    evidence: z.string().max(700), question: z.string().max(500),
  }).strict()).max(12),
  // Optional on historical/signed plans; mandatory for new chat readiness.
  recipientFirstQuestions: z.array(z.object({
    question: line, status: z.enum(["known", "asked", "ownerSkip", "notNeeded"]),
    evidence: z.string().max(700), ownerQuestion: z.string().max(500),
  }).strict()).length(3).optional(),
  proceedWithout: z.string().min(1).max(500).nullable(),
}).strict();
/** Optional, signed task DATA; never grants payments, identity access or tool authority. */
export const taskFrameSchema = z.object({
  openingApproval: z.object({
    kind: z.enum(["owner_phrase", "accepted_suggestion", "long_explicit", "card_review"]),
    evidence: line,
  }).strict(),
  visit: z.object({
    kind: z.enum(["none", "information_only", "visit"]),
    dates: z.array(date).max(14),
    localTime: time.nullable(),
    timeZone: zone.nullable(),
    approximate: z.boolean(),
  }).strict(),
  ownerBoundary: z.object({
    mode: z.enum(["report_only", "within_limits"]),
    allowed: z.array(line).max(8),
    reportOnly: z.array(line).max(8),
    evidence: line,
    timeWindows: z.array(z.object({ date, from: time, to: time }).strict()).max(14),
  }).strict(),
  reportBack: z.array(line).min(1).max(8),
  preparation: preparationSchema.optional(),
}).strict();
export type TaskFrame = z.infer<typeof taskFrameSchema>;
const str = { type: "string", minLength: 1, maxLength: 500 };
const arr = { type: "array", maxItems: 8, items: str };
const object = (properties: Record<string, unknown>) => ({
  type: "object", additionalProperties: false, required: Object.keys(properties), properties,
});
export const TASK_FRAME_OPENAPI = object({
  openingApproval: object({ kind: { type: "string", enum: ["owner_phrase", "accepted_suggestion", "long_explicit", "card_review"] }, evidence: str }),
  visit: object({ kind: { type: "string", enum: ["none", "information_only", "visit"] },
    dates: { type: "array", maxItems: 14, items: { type: "string", format: "date" } },
    localTime: { type: ["string", "null"], pattern: "^(?:[01][0-9]|2[0-3]):[0-5][0-9]$" },
    timeZone: { type: ["string", "null"], maxLength: 80 }, approximate: { type: "boolean" } }),
  ownerBoundary: object({ mode: { type: "string", enum: ["report_only", "within_limits"] },
    allowed: arr, reportOnly: arr, evidence: str, timeWindows: { type: "array", maxItems: 14,
      items: object({ date: { type: "string", format: "date" }, from: { type: "string", pattern: "^(?:[01][0-9]|2[0-3]):[0-5][0-9]$" },
        to: { type: "string", pattern: "^(?:[01][0-9]|2[0-3]):[0-5][0-9]$" } }) } }),
  reportBack: { ...arr, minItems: 1 },
  preparation: object({
    taskEvidence: str,
    essentialFacts: { type: "array", maxItems: 12, items: object({
      label: str, state: { type: "string", enum: ["known", "missing", "owner_unknown", "ambiguous"] },
      evidence: { type: "string", maxLength: 700 }, question: { type: "string", maxLength: 500 },
    }) },
    recipientFirstQuestions: { type: "array", minItems: 3, maxItems: 3, items: object({
      question: str, status: { type: "string", enum: ["known", "asked", "ownerSkip", "notNeeded"] },
      evidence: { type: "string", maxLength: 700 }, ownerQuestion: { type: "string", maxLength: 500 },
    }) },
    proceedWithout: { type: ["string", "null"], minLength: 1, maxLength: 500 },
  }),
});

/** Presentation in existing iOS fact rows; unknown time/date never becomes a promise. */
export function taskFrameFacts(f: TaskFrame): string[] {
  const v = f.visit, b = f.ownerBoundary;
  return [
    `Визит: ${v.kind}; ${v.dates.join(", ") || "дата не задана"}; ${v.approximate ? "~" : ""}${v.localTime ?? "время не задано"}; ${v.timeZone ?? "пояс неизвестен"}`,
    `Рамка: ${b.mode === "report_only" ? "только узнать и доложить" : b.allowed.join("; ")}`,
    ...b.timeWindows.map(w => `Разрешённое окно: ${w.date} ${w.from}–${w.to} ${v.timeZone ?? ""}`),
    ...(b.reportOnly.length ? [`Вне рамки — только доложить: ${b.reportOnly.join("; ")}`] : []),
    `Отчёт: ${f.reportBack.join("; ")}`,
  ];
}
