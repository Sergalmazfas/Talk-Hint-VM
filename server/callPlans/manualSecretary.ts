import { callPlanSchema, checklistCallPlan, legacySecretaryTextPlan, secretaryPlanFromInstruction, type CallPlan } from "../../shared/callPlan";

const CYRILLIC_RE = /[А-Яа-яЁё]/;
const UK_RE = /[ЇїІіЄєҐґ]/;
const KK_RE = /[ӘәҒғҚқҢңӨөҰұҮүҺһ]/;
const ES_RE = /[¿¡ñáéíóúü]/i;

export function detectTextLanguage(text: string): CallPlan["language"] {
  if (KK_RE.test(text)) return "kk";
  if (UK_RE.test(text)) return "uk";
  if (CYRILLIC_RE.test(text)) return "ru";
  if (ES_RE.test(text)) return "es";
  return "en";
}

function extractRecipient(text: string): string | null {
  const m = text.match(/(?:позвон[иья]\w*|call|контакт|компани[яию]|в|to)\s+([A-ZА-ЯЁ][A-Za-zА-Яа-яЁё0-9'’.\- ]{1,60})/);
  if (m && m[1].trim().length >= 2) return m[1].trim().replace(/[.,;:!?]+$/, "");
  return null;
}

function extractContactName(text: string): string | null {
  const m = text.match(/(?:спроси(?:ть)?|попроси(?:ть)?|связ\w*\s+с|ask for|speak (?:to|with)|contact)\s+([A-ZА-ЯЁ][A-Za-zА-Яа-яЁё\-]{1,40}(?:\s+[A-ZА-ЯЁ][A-Za-zА-Яа-яЁё\-]{1,40})?)/);
  return m ? m[1].trim() : null;
}

function isLatinOnly(s: string): boolean {
  return !CYRILLIC_RE.test(s) && /[A-Za-z]/.test(s);
}

function composeFirstPhrase(goal: string, recipient: string | null, contactName: string | null, callLang: CallPlan["language"]): string {
  const cleanGoal = goal.trim().replace(/[.\s]+$/, "");
  if (callLang === "ru") {
    const who = contactName ? `Можно поговорить с ${contactName}? ` : "";
    return `${who}Здравствуйте, звоню по поводу: ${cleanGoal}.`.slice(0, 500);
  }
  if (callLang === "es") {
    const who = contactName ? `¿Puedo hablar con ${contactName}? ` : "";
    return `Hola, ${who}llamo sobre: ${cleanGoal}.`.slice(0, 500);
  }
  // English call (US): NEVER mix Russian/Cyrillic words into the spoken English first phrase.
  const enContact = contactName && isLatinOnly(contactName) ? contactName : null;
  const who = enContact ? `May I speak with ${enContact}? ` : "";
  if (isLatinOnly(cleanGoal)) {
    return `Hello, ${who}I'm calling regarding: ${cleanGoal}.`.slice(0, 500);
  }
  const enRecipient = recipient && isLatinOnly(recipient) ? recipient : null;
  if (enRecipient) {
    return `Hello, is this ${enRecipient}? ${who}I'm calling on behalf of my client with a quick question.`.slice(0, 500);
  }
  return `Hello, ${who}I'm calling on behalf of my client with a quick question.`.slice(0, 500);
}

/**
 * Turns manual free-text input from the Secretary screen into a full structured CallPlan
 * compatible with the unified ChatGPT/Katya socket (`secretaryInstruction`).
 * Used ONLY before signing (e.g., `/api/secretary/prepare-card`), NEVER to rewrite a signed instruction.
 */
export function manualSecretaryPlan(rawInstruction: string, targetPhone: string): CallPlan {
  const existing = secretaryPlanFromInstruction(rawInstruction, targetPhone);
  if (existing) return checklistCallPlan(existing);
  const base = legacySecretaryTextPlan(rawInstruction);
  const text = rawInstruction.trim();
  const recipient = extractRecipient(text);
  const contactName = extractContactName(text);
  const textLang = detectTextLanguage(text);
  // US numbers default to English on the line unless the user explicitly asks to speak Russian/Spanish.
  const explicitRu = /(?:говори(?:ть)?\s+по-русски|на\s+русском|in\s+russian)/i.test(text);
  const explicitEs = /(?:по-испански|на\s+испанском|in\s+spanish|en\s+español)/i.test(text);
  const callLang: CallPlan["language"] = explicitRu ? "ru" : explicitEs ? "es" : /^\+1/.test(targetPhone) ? "en" : textLang;

  const firstPhrase = composeFirstPhrase(base.goal, recipient, contactName, callLang);
  const hasBoundary = base.disclosurePolicy.forbidden.length > 0 ||
    /(?:не\s+плат|не\s+бронир|не\s+обещ|только\s+узна|без\s+предоплат|do not pay|no payment|report only|just ask)/i.test(text);
  const hasFamiliarity = /(?:уже\s+знаем|знаком|постоянн|новый\s+контакт|впервые|never called|existing client|we know)/i.test(text);

  const unknowns: string[] = [];
  if (!recipient) {
    unknowns.push("Адресат (кому звоним) — чем грозит: Катя не сможет назвать компанию или имя при приветствии.");
  }
  if (!contactName) {
    unknowns.push("Имя контактного лица — чем грозит: Катя будет говорить с тем, кто снимет трубку.");
  }
  if (!hasFamiliarity) {
    unknowns.push("Знаем ли человека/компанию — чем грозит: Катя представится нейтрально как новый звонок.");
  }
  if (!hasBoundary) {
    unknowns.push("Границы обещаний — чем грозит: Катя ничего не обещает и не бронирует, только узнаёт и передаёт итог.");
  }

  const ownerFacts = [
    ...(recipient ? [`Адресат: ${recipient}`] : []),
    ...(contactName ? [`Контактное лицо: ${contactName}`] : []),
    ...(!hasBoundary ? ["Граница по умолчанию: ничего не оплачивать и не бронировать без владельца (report_only)."] : []),
  ];

  const sayAsk = [firstPhrase, ...base.sayAsk.filter(s => s !== firstPhrase)].slice(0, 15);
  const forbidden = base.disclosurePolicy.forbidden.length
    ? base.disclosurePolicy.forbidden
    : ["Не оплачивать, не вносить предоплату и не давать платёжные данные без владельца."];

  return callPlanSchema.parse({
    ...base,
    targetPhone,
    language: callLang,
    intakeOrigin: "direct_call",
    ownerFacts,
    sayAsk,
    unknowns,
    disclosurePolicy: {
      allowed: base.disclosurePolicy.allowed,
      forbidden,
    },
    secretaryOpening: {
      firstPhrase,
      recipient: recipient ?? "",
      address: null,
      phoneSource: "manual_secretary_screen",
    },
  });
}
