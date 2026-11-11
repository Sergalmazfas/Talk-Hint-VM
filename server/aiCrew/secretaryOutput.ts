import { z } from "zod";
import { authorJsonSchema, qaJsonSchema, letterJsonSchema } from "../../shared/teamReview";

const str = { type: "string" }, integer = { type: "integer" };
const object = (properties: Record<string, unknown>) => ({
  type: "object", properties, required: Object.keys(properties), additionalProperties: false,
});
const array = (items: unknown) => ({ type: "array", items });
const strings = array(str);
export const mannerKinds = ["repeat_questions", "multi_questions", "repeat_intro", "recap_words", "thank_you", "got_it"] as const;
const manner = object({ kind: { type: "string", enum: mannerKinds },
  value: { type: ["integer", "null"] }, quote: str, turn: integer, reason: str });
const kind = { type: "string", enum: ["say", "ask", "prohibition", "unknown"] };
const opening = object({
  answeredBy: { type: "string", enum: ["human", "ai_operator", "recording", "ivr", "recording_ivr", "voicemail", "silence", "unknown"] },
  katyaDecision: { type: "string", enum: ["spoke", "listened", "voicemail_policy", "unknown"] },
  firstSpeaker: { type: "string", enum: ["secretary", "guest", "unknown"] },
  spokeOverRecording: { type: ["boolean", "null"] },
  quote: str, turn: integer, reason: str,
});
const row = { index: integer, kind, quote: str, turn: integer, reason: str };
const expectationChecks = array(object({ entryId: str, metric: str, actual: { type: ["number", "null"] },
  status: { type: "string", enum: ["сошлось", "не сошлось", "не проверено"] }, reason: str }));
const proposal = object({ status: { type: "string", const: "proposed" }, acceptor: { type: "string", const: "owner" },
  target: { type: "string", enum: ["katya_checklist", "preparation"] }, rule: str, before: str, after: str });
const dialogue = object({
  checklist: array(object({ index: integer, kind, answer: str, closed: { type: "boolean" }, quote: str, turn: integer })),
  katyaTurns: integer, excessTurns: integer,
  hypothetical: { type: "boolean", const: true },
  ideal: array(object({ speaker: { type: "string", enum: ["secretary", "guest"] }, text: str, sourceTurns: array(integer) })),
});
export function secretaryOutputContract(stage: string, teamContract = false) {
  const schema = stage === "author" ? object({
    points: array(object({ ...row, status: { type: "string", enum: ["выполнено", "частично", "нет", "не спрошен", "не проверено", "не применимо"] } })),
    openingLanguage: { type: "string", enum: ["en", "ru", "es", "unknown"] },
    opening, recognitionIssues: strings, unverified: strings, manners: array(manner), dialogue, proposals: array(proposal), expectationChecks,
  }) : stage === "review" ? object({
    verdict: { type: "string", enum: ["confirmed", "not_confirmed"] },
    opening, checks: array(object(row)), disagreements: strings, unverified: strings, manners: array(manner), dialogue, expectationChecks,
  }) : object({ outcome: str, agreed: strings, remaining: strings, unverified: strings,
    learned: str, wentWrong: str, nextAction: str, proposals: array(proposal) });
  if (teamContract) {
    schema.properties.teamReview = stage === "author" ? authorJsonSchema : stage === "review" ? qaJsonSchema : letterJsonSchema;
    schema.required.push("teamReview");
  }
  return schema;
}
/** Two small native responses: legacy facts first, team duties separately. */
export function secretaryOutputSchema(stage: string, teamContract = false) {
  const schema = secretaryOutputContract(stage);
  if (!teamContract) return schema;
  // Enum cross-products made the combined grammar explode. Preserve exact local
  // validators; use descriptive allowed values in the smaller native wire schema.
  const simplify = (v: any): any => {
    if (Array.isArray(v)) return v.map(simplify);
    if (!v || typeof v !== "object") return v;
    const { enum: values, const: constant, ...rest } = v;
    return { ...Object.fromEntries(Object.entries(rest).map(([k, x]) => [k, simplify(x)])),
      ...(values || constant !== undefined ? { description: `Allowed values: ${JSON.stringify(values ?? [constant])}` } : {}) };
  };
  return simplify(schema);
}
export const secretaryTeamSchema = (stage: string) =>
  stage === "author" ? authorJsonSchema : stage === "review" ? qaJsonSchema : letterJsonSchema;
export function decodeSecretaryOutput(text: string): string {
  try {
    const parsed = JSON.parse(text);
    if (parsed && typeof parsed.payload_json === "string" && Object.keys(parsed).length === 1)
      return JSON.stringify(JSON.parse(parsed.payload_json));
  } catch { /* Preserve invalid raw response; normal validation rejects it after cost settlement. */ }
  return text; // Historical output; existing validators still apply.
}
const text = z.string().max(6000);
const itemKind = z.enum(["say", "ask", "prohibition", "unknown"]);
// Optional only to read historical stored reports; new evidence explicitly requires it.
const openingCheck = z.object({
  answeredBy: z.enum(["human", "ai_operator", "recording", "ivr", "recording_ivr", "voicemail", "silence", "unknown"]),
  katyaDecision: z.enum(["spoke", "listened", "voicemail_policy", "unknown"]).optional(),
  firstSpeaker: z.enum(["secretary", "guest", "unknown"]),
  spokeOverRecording: z.boolean().nullable(), quote: text, turn: z.number().int(), reason: text.min(1),
}).strict().optional();
const rows = { index: z.number().int(), kind: itemKind, quote: text, turn: z.number().int(), reason: text };
const expectationCheckRows = z.array(z.object({ entryId: text, metric: text, actual: z.number().finite().nonnegative().nullable(),
  status: z.enum(["сошлось", "не сошлось", "не проверено"]), reason: text.min(1) }).strict()).max(16);
const manners = z.array(z.object({ kind: z.enum(mannerKinds), value: z.number().int().nonnegative().nullable(),
  quote: text, turn: z.number().int(), reason: text }).strict()).length(mannerKinds.length)
  .refine(a => new Set(a.map(m => m.kind)).size === mannerKinds.length);
const proposals = z.array(z.object({ status: z.literal("proposed"), acceptor: z.literal("owner"),
  target: z.enum(["katya_checklist", "preparation"]), rule: text, before: text, after: text }).strict()).max(5);
const dialogueCheck = z.object({
  checklist: z.array(z.object({ index: z.number().int(), kind: itemKind, answer: text, closed: z.boolean(), quote: text, turn: z.number().int() }).strict()).max(40),
  katyaTurns: z.number().int().nonnegative(), excessTurns: z.number().int().nonnegative(), hypothetical: z.literal(true),
  ideal: z.array(z.object({ speaker: z.enum(["secretary", "guest"]), text, sourceTurns: z.array(z.number().int()).max(150) }).strict()).max(150),
}).strict();
export function validSecretaryOutput(stage: string, value: unknown) {
  // Supplemental contract is validated separately; historical strict schemas stay intact.
  if (value && typeof value === "object" && "teamReview" in value) {
    const { teamReview: _contract, ...legacy } = value as Record<string, unknown>;
    value = legacy;
  }
  const schema = stage === "author" ? z.object({
    points: z.array(z.object({ ...rows, status: z.enum(["выполнено", "частично", "нет", "не спрошен", "не проверено", "не применимо"]) }).strict()).max(40),
    opening: openingCheck, openingLanguage: z.enum(["en", "ru", "es", "unknown"]), recognitionIssues: z.array(text),
    unverified: z.array(text), manners, dialogue: dialogueCheck, proposals, expectationChecks: expectationCheckRows,
  }).strict() : stage === "review" ? z.object({ opening: openingCheck, verdict: z.enum(["confirmed", "not_confirmed"]),
    checks: z.array(z.object(rows).strict()).max(40), disagreements: z.array(text), unverified: z.array(text), manners, dialogue: dialogueCheck, expectationChecks: expectationCheckRows }).strict() :
    z.object({ outcome: text, agreed: z.array(text), remaining: z.array(text), unverified: z.array(text),
      learned: text, wentWrong: text, nextAction: text, proposals }).strict();
  return schema.safeParse(value).success;
}
