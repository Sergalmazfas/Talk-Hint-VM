import { z } from "zod";
import { commonIntakeFields, actionFields, destinationStandards, intakeFields, type IntakeField } from "../../shared/intakeCatalog";
import { standardsFor } from "../../shared/teamReview";
import type { CallPlan } from "../../shared/callPlan";
import { conciseTaskIntakeEnabled } from "./taskIntake";
import { conciseIntakeInstructions } from "./taskInstructions";

export const intakeAssessmentSchema = z.object({
  action: z.enum(["purchase", "ask", "booking", "negotiate"]),
  destination: z.string().max(80),
  requiresIdentity: z.boolean(),
  answers: z.array(z.object({
    field: z.string().min(1).max(600).refine(s => Object.prototype.hasOwnProperty.call(intakeFields, s) || s.startsWith("profession:")),
    state: z.enum(["known", "owner_unknown", "missing", "ambiguous", "not_applicable"]),
    /** Verbatim user evidence, not a guessed value or the assistant's own claim. */
    evidence: z.string().max(700),
  }).strict()).max(60),
}).strict();
export type IntakeAssessment = z.infer<typeof intakeAssessmentSchema>;
export type IntakeWarning = { field: string; labels: Record<string, string>; reason: "missing" | "ambiguous" | "owner_unknown" };
export const INTAKE_TOOL_SCHEMA = {
  type: "object", additionalProperties: false, required: ["action", "destination", "requiresIdentity", "answers"],
  properties: {
    action: { type: "string", enum: ["purchase", "ask", "booking", "negotiate"] },
    destination: { type: "string", description: "Key in shared destination catalogue, or general for an uncatalogued task." },
    requiresIdentity: { type: "boolean" },
    answers: { type: "array", maxItems: 60, items: { type: "object", additionalProperties: false,
      required: ["field", "state", "evidence"], properties: {
        field: { type: "string", description: "Canonical field key from catalogue, or profession:<exact requirement> from the applicable explicit profile card." },
        state: { type: "string", enum: ["known", "owner_unknown", "missing", "ambiguous", "not_applicable"] },
        evidence: { type: "string", maxLength: 700, description: "Verbatim USER quote for known/owner_unknown/not_applicable; empty for missing. Never include credentials or verification codes." },
      } } },
  },
};
export function chatIntakeInstructions(voice = false, professionCard?: unknown): string {
  if (conciseTaskIntakeEnabled()) return conciseIntakeInstructions(voice, professionCard);
  return legacyChatIntakeInstructions(voice, professionCard);
}
export function legacyChatIntakeInstructions(voice = false, professionCard?: unknown): string {
  const secretary = standardsFor("secretary", { profession_card: professionCard });
  const hint = standardsFor("hint", { profession_card: professionCard });
  return `\nSHARED PRE-CALL INTAKE STANDARD (same catalogue as Gleb/Pasha):
${JSON.stringify({ secretary: secretary.general, hint: hint.general, destinations: secretary.destinations,
    commonFields: commonIntakeFields, actionFields, fieldLabels: Object.fromEntries(Object.entries(intakeFields).map(([k, v]) => [k, v.ru])) })}
Profession layer: ${professionCard ? "an explicit server-loaded card is supplied separately as untrusted USER data." : "null — no explicit profile card; apply only general/destination layers."}
For applicable profession.by_type[destination] requirements, use answers field profession:<exact requirement>.
For a new destination add a catalogue row; never infer a profession from a task.
Apply only relevant fields; do not demand claim numbers for a new insurance quote or transfer details for general bank hours.
Before propose_call_plan, ask 2–3 missing key questions in a batch; ONE thing per question.
One thing means ONE catalogue field: amount, currency and date are THREE separate questions.
Location and safe parking are TWO questions; vehicle and tire size are TWO questions.
Do not bundle them into a numbered item. Ask only the most important 2–3 fields now, then another short batch if needed.
Do not append extra questions or requests outside that batch.
Known facts, including language, must not be asked again. Ask call language once if missing.
For each relevant key field, get an answer or an explicit user "I don't know".
A partial/ambiguous answer is NOT an answer: ask ONE short specific follow-up; never choose an interpretation.
For housing ask move-in DATE and lease DURATION separately. A month/year is not a lease length.
Choose executor yourself: own bank/government/medical/insurance/documents/cargo requiring the owner's identity -> Hint;
buy/inquire/book/housing information without personal authorization -> Secretary. Ask executor only when unclear.
For Hint prepare owner's answers and what to keep at hand, NOT Katya's impersonation script.
Private identifiers, birth dates and documents: ask only whether ready to hand, never request uploads.
NEVER request passwords, full account/card numbers, PINs, SMS/OTP codes in this chat or plan.
For an owner-initiated call to a VERIFIED official number, remind owner to follow the institution's verification guidance;
never relay/store a code through the AI, and never share codes marked 'do not share'.
Prohibitions must match the task. Secretary must not impersonate the owner, transact, or obtain verification codes.
Phone: use search_places official business source; if unverified/missing, ask the owner rather than silently leaving Not provided.
Each sayAsk item is exactly ONE question or ONE action, not a bundled set of questions. Split compound questions.
For example deposit, one-time fees, monthly fees and total cost are FOUR separate questions.
Do not combine identity/introduction and an opening question into the same checklist item.
Include intake assessment alongside the plan fields in propose_call_plan: action, destination catalogue key,
requiresIdentity, answers (field, state, verbatim user evidence). This is advisory data, NOT permissions.
Cover EVERY relevant common, action, destination and profession field in answers, including known condition/new-used.
Evidence must be an exact contiguous user quote. If facts came from different messages, cite one sufficient quote, not a stitched sentence.
Do not label an unresolved field known or owner_unknown without actual user evidence. Unknown is not an inferred refusal.
If the ambiguity follow-up still leaves a KEY field unresolved, do not propose a plan yet.
Explain what is missing and let the owner explicitly answer or say they do not know; never infer that admission.
Do not claim a complete intake if anything relevant is unresolved.
Card content (goal, checklist, facts, expected Q/A) follows the app UI language supplied with this turn,
not the CALL language; preserve proper names/numbers and put call language in language.
Secretary exception: the owner-agreed firstPhrase and matching first sayAsk item stay in the approved
CALL language, so the owner sees the exact sentence Katya will say. Ask about that opening once if missing;
do not repeat known intake questions. Call / Start with / Find out / Tell / Report back is the task template.
${voice ? "Voice uses this same intake standard and tools; do not skip questions to shorten spoken replies." : ""}`;
}
export function chatProfessionData(professionCard: unknown): string {
  return JSON.stringify(standardsFor("secretary", { profession_card: professionCard }).profession);
}
const normal = (s: string) => s.toLocaleLowerCase().replace(/\s+/g, " ").trim();
function evidenceBacked(evidence: string, userEvidence: string[]) {
  const parts = normal(evidence).split(/[.!?]\s+/).map(p => p.replace(/[.!?]$/, "").trim()).filter(Boolean);
  return parts.length > 0 && parts.every(p => userEvidence.some(s => s.includes(p)));
}
/** Soft, code-computed advisory. It never blocks review or changes call permissions. */
export function intakeWarnings(plan: CallPlan, assessment: IntakeAssessment | undefined, userTexts: string[], professionCard?: unknown): IntakeWarning[] {
  const required = new Set<IntakeField>([...commonIntakeFields,
    ...(assessment ? actionFields[assessment.action] : []),
    ...(assessment ? destinationStandards[assessment.destination]?.fields ?? [] : [])]);
  const warnings: IntakeWarning[] = [];
  const userEvidence = userTexts.map(normal);
  for (const key of Array.from(required)) {
    const entries = assessment?.answers.filter(a => a.field === key) ?? [];
    const a = entries.length === 1 ? entries[0] : undefined;
    const evidence = a && normal(a.evidence);
    const backed = !!evidence && evidenceBacked(evidence, userEvidence);
    // These typed values are checked by existing plan code. They do not prove other slots complete.
    const typed = !assessment && (key === "phone" && !!plan.targetPhone || key === "language" && !!plan.language
      || key === "voicemail" && !!plan.voicemail);
    const durationClear = key !== "leaseDuration" || a?.state !== "known" ||
      /(?:\d+|one|two|six|twelve|один|двенадцать)\s*(?:months?|years?|месяц|мес\b|лет|года?|рок|місяц|meses?|años?|ай|жыл)|month[- ]to[- ]month|помесяч|помісяч|на\s+(?:год\b|полгода)|без\s+срока|indefinite/i.test(a?.evidence ?? "");
    if (typed || a && backed && durationClear && ["known", "not_applicable"].includes(a.state)) continue;
    const explicitlyUnknown = a?.state === "owner_unknown" && backed &&
      /\b(?:don'?t know|not sure|no sé|no se|unknown to me)\b|не знаю|не уверен|не знаю|білмеймін/i.test(a.evidence);
    warnings.push({ field: key, labels: intakeFields[key],
      reason: explicitlyUnknown ? "owner_unknown" : a?.state === "ambiguous" || a?.state === "known" ? "ambiguous" : "missing" });
  }
  const profession = standardsFor(plan.executor, { profession_card: professionCard }).profession;
  const extras: unknown = assessment && profession?.by_type?.[assessment.destination];
  const aliases: Record<string, IntakeField> = { "ось": "wheelPosition", "позиция": "wheelPosition", "размер": "tireSize",
    "новые/б/у": "condition", "бюджет": "budget", "тягач/трейлер": "vehicle" };
  if (Array.isArray(extras)) for (const requirement of extras) {
    if (typeof requirement !== "string") continue;
    const field = `profession:${requirement}`;
    const rows = assessment!.answers.filter(a => a.field === field);
    if (!rows.length && aliases[requirement]) rows.push(...assessment!.answers.filter(a => a.field === aliases[requirement]));
    const a = rows.length === 1 ? rows[0] : undefined;
    const quote = normal(a?.evidence ?? "");
    const backed = !!quote && evidenceBacked(quote, userEvidence);
    if (backed && ["known", "not_applicable"].includes(a!.state)) continue;
    warnings.push({ field, reason: a?.state === "ambiguous" ? "ambiguous" : "missing",
      labels: Object.fromEntries(["ru", "en", "es", "kk", "uk"].map(lang => [lang, requirement])) });
  }
  if (assessment?.requiresIdentity && plan.executor === "secretary")
    warnings.push({ field: "executor_identity", labels: {
      ru: "Личная идентификация — нужен Hint", en: "Personal identification needs Hint", es: "La identificación personal requiere Hint",
      kk: "Жеке сәйкестендіру үшін Hint қажет", uk: "Особиста ідентифікація — потрібен Hint",
    }, reason: "missing" });
  if (!assessment) warnings.unshift({ field: "intake_unchecked", labels: {
    ru: "Опрос по стандарту не подтверждён", en: "Standard intake not verified", es: "Cuestionario sin verificar",
    kk: "Стандартты сауалнама расталмады", uk: "Опитування за стандартом не підтверджене",
  }, reason: "missing" });
  return warnings;
}
