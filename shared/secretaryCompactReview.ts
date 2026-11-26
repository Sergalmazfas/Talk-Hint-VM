import { z } from "zod";

const text = z.string().trim().min(1).max(600);
const quote = z.string().max(3000);
const citation = { turn: z.number().int().min(-1), quote };
const point = z.object({
  index: z.number().int().nonnegative(), kind: z.enum(["say", "ask", "prohibition", "unknown"]),
  status: z.enum(["выполнено", "частично", "нет", "не спрошен", "не проверено", "не применимо"]),
  ...citation, reason: text,
}).strict();
export const compactAuthorSchema = z.object({
  version: z.literal(3), points: z.array(point).max(40),
  naturalness: z.object({ verdict: z.enum(["естественно", "нудно", "не проверено"]), ...citation, reason: text }).strict(),
  boundary: z.array(z.object({
    boundaryQuote: quote, ...citation, precedingQuestionTurn: z.number().int().min(-1),
    status: z.enum(["нарушено", "допустимый ответ", "не проверено"]), reason: text,
  }).strict()).max(4),
  rapport: text,
}).strict();
export const compactQASchema = z.object({
  version: z.literal(3),
  checks: z.array(z.object({
    role: z.enum(["gleb", "leva"]),
    action: z.union([z.literal(1), z.literal(2), z.literal(3), z.literal(4)]),
    confirmed: z.boolean().nullable(), ...citation,
    planPath: z.string().max(200).nullable(), planQuote: quote.nullable(),
    metric: z.object({ turn: z.number().int().nonnegative(), words: z.number().int().nonnegative() }).strict().nullable(),
    reason: text,
  }).strict()).length(8).refine(rows => new Set(rows.map(r => `${r.role}:${r.action}`)).size === 8),
  rapport: text,
}).strict();
export const compactLetterSchema = z.object({
  version: z.literal(3),
  learned: z.array(z.object({ text, ...citation }).strict()).length(3),
  broken: z.object({ text, ...citation }).strict(),
  improvement: z.object({ id: z.string().trim().toUpperCase().regex(/^[A-Z0-9_.-]{1,80}$/), text, ...citation }).strict().nullable(),
  planFact: z.array(z.object({
    expectation: text, fact: text, status: z.enum(["сработало", "не сработало", "не проверено"]),
    ...citation,
  }).strict()).min(1).max(4),
}).strict();
export const compactSchema = (stage: string) =>
  stage === "author" ? compactAuthorSchema : stage === "review" ? compactQASchema : compactLetterSchema;

// Same Zod contract generates the provider shape; local refinements remain mandatory.
export function nativeShape(zod: z.ZodTypeAny): any {
  const d = zod._def;
  if (d.typeName === "ZodEffects") return nativeShape(d.schema);
  if (d.typeName === "ZodNullable") return { anyOf: [nativeShape(d.innerType), { type: "null" }] };
  if (d.typeName === "ZodObject") {
    const props = Object.fromEntries(Object.entries(d.shape()).map(([k, v]) => [k, nativeShape(v as z.ZodTypeAny)]));
    return { type: "object", properties: props, required: Object.keys(props), additionalProperties: false };
  }
  if (d.typeName === "ZodUnion") {
    const options = d.options.map(nativeShape);
    if (options.every((o: any) => o.type === options[0].type && o.enum?.length === 1))
      return { type: options[0].type, enum: options.flatMap((o: any) => o.enum) };
    return { anyOf: options };
  }
  // Anthropic native wire rejects array bounds beyond 0/1. Cardinality is
  // still enforced by the original Zod contract after the actual paid response.
  if (d.typeName === "ZodArray") return { type: "array", items: nativeShape(d.type) };
  if (d.typeName === "ZodLiteral") return { type: typeof d.value === "number" ? "integer" : typeof d.value, enum: [d.value] };
  if (d.typeName === "ZodEnum") return { type: "string", enum: d.values };
  if (d.typeName === "ZodBoolean") return { type: "boolean" };
  if (d.typeName === "ZodNumber") return { type: "integer" };
  if (d.typeName === "ZodString") return { type: "string" };
  throw Error("UNSUPPORTED_NATIVE_SCHEMA");
}

export function compactMailLines(t: any): string[] {
  const parsed = compactLetterSchema.safeParse(t?.letter);
  if (!parsed.success) return [
    "Что узнали: не проверено — сводка не прошла проверку.",
    "Что узнали: не проверено — откройте полный разбор.",
    "Что узнали: не проверено — это не успешная приёмка.",
    "Где сломалось: формат или доказательства сводки.",
    "Одно улучшение: не предложено без доказательств.",
  ];
  const s = parsed.data, line = (v: string) => v.replace(/[\r\n]+/g, " ");
  return [...s.learned.map(r => `Что узнали: ${line(r.text)}${t.confirmed ? "" : " (не подтверждено проверкой)"}`),
    `Где сломалось: ${t.confirmed ? "" : "QA не подтвердила; "}${line(s.broken.text)}`,
    `Одно улучшение: ${s.improvement ? `${s.improvement.id} — да/нет: ${line(s.improvement.text)}` : "нового нет"}`];
}
