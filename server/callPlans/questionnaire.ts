import { callPlanSchema, type CallPlan } from "../../shared/callPlan";
import { confirmedHintOwnerFacts, type HintOwnerFact } from "../../shared/hintOwnerFacts";
import { withHintTarget } from "./target";
import { detectTextLanguage } from "./manualSecretary";

type Turn = { role: string; content: string };
export type HintPreparation = {
  goal: string;
  history: Turn[];
  opening: { phraseEn: string; translation: string };
  ownerAnswerFacts?: unknown;
  unknowns?: string[];
};

function extractDeterministicOwnerFacts(userTexts: string[], targetPhone?: string): HintOwnerFact[] {
  const extracted: HintOwnerFact[] = [];
  const targetDigits = targetPhone ? targetPhone.replace(/\D/g, "") : "";
  for (const text of userTexts) {
    // Owner's own phone explicitly marked as theirs
    const phoneMatch = text.match(/(?:мой\s+(?:номер|телефон)|my\s+(?:phone|number)(?:\s+is)?)\s*[:\-]?\s*(\+?1?[\s\-().]?\d{3}[\s\-().]?\d{3}[\s\-().]?\d{4})/i);
    if (phoneMatch) {
      const value = phoneMatch[1].trim();
      const digits = value.replace(/\D/g, "");
      if (!targetDigits || digits !== targetDigits) {
        extracted.push({ kind: "phone", value, sourceQuote: phoneMatch[0].trim(), disclosure: "on_request" });
      }
    }
    // Owner's name
    const nameMatch = text.match(/(?:меня\s+зовут|мо[её]\s+имя|my\s+name\s+is)\s+([A-ZА-ЯЁ][a-zа-яёA-ZА-ЯЁ\-]{1,40})/i);
    if (nameMatch) {
      extracted.push({ kind: "name", value: nameMatch[1].trim(), sourceQuote: nameMatch[0].trim(), disclosure: "on_request" });
    }
    // Phone/device model
    const deviceMatch = text.match(/\b(iPhone(?:\s+\d+(?:\s+(?:Pro|Max|Plus|Mini))*)?|Samsung\s+Galaxy(?:\s+[A-Z0-9]+)?|Google\s+Pixel(?:\s+\d+(?:\s+Pro)?)?)\b/i);
    if (deviceMatch) {
      extracted.push({ kind: "device", value: deviceMatch[1].trim(), sourceQuote: deviceMatch[0].trim(), disclosure: "on_request" });
    }
  }
  return extracted;
}

/** Preserve answers WITH their questions; never silently truncate facts to fit. */
export function questionnairePlan(input: HintPreparation, targetPhone?: string) {
  const userTexts = input.history.filter(t => t.role === "user").map(t => t.content);
  const combinedRawFacts = [
    ...(Array.isArray(input.ownerAnswerFacts) ? input.ownerAnswerFacts : []),
    ...extractDeterministicOwnerFacts(userTexts, targetPhone),
  ];
  const ownerAnswerFacts = confirmedHintOwnerFacts(combinedRawFacts, userTexts);
  const ownerFacts: string[] = [];
  let question = "";
  for (const turn of input.history) {
    if (turn.role === "assistant") {
      try {
        const reply = JSON.parse(turn.content).reply;
        question = typeof reply === "string" ? reply : turn.content;
      } catch { question = turn.content; }
    } else if (turn.role === "user") {
      let fact = `${question ? `Вопрос: ${question}\n` : ""}Ответ владельца: ${turn.content}`;
      while (fact.length > 500) {
        const end = Math.max(fact.lastIndexOf(" ", 500), fact.lastIndexOf("\n", 500), fact.lastIndexOf("\t", 500));
        if (end <= 0) throw Error("HINT_FACT_TOKEN_TOO_LONG");
        ownerFacts.push(fact.slice(0, end)); fact = fact.slice(end + 1);
      }
      if (fact) ownerFacts.push(fact);
    }
  }
  const conversationText = [...userTexts, input.goal].join(" ");
  const ownerLang = detectTextLanguage(conversationText);
  // Language in CallPlan is the CALL language (default "en" for US calls unless explicitly requested otherwise).
  const explicitRu = /(?:говори(?:ть)?\s+по-русски|звон(?:ок|ить)\s+на\s+русском|на\s+русском\s+языке|in\s+russian)/i.test(conversationText);
  const explicitEs = /(?:говори(?:ть)?\s+по-испански|звон(?:ок|ить)\s+на\s+испанском|in\s+spanish|en\s+español)/i.test(conversationText);
  const language: CallPlan["language"] = explicitRu ? "ru" : explicitEs ? "es" : "en";
  const unknowns: string[] = (input.unknowns ?? [])
    .filter((u): u is string => typeof u === "string" && u.trim().length > 0)
    .map(u => u.trim().slice(0, 500))
    .slice(0, 20);
  if (!unknowns.length) {
    const joined = conversationText.toLowerCase();
    const mentionedTried = /(?:пробовал|перезагруж|сбрасыв|проверял|already tried|restarted|checked|reset)/i.test(joined);
    if (!mentionedTried) {
      unknowns.push(ownerLang === "ru"
        ? "Что уже пробовал — чем грозит: собеседник может начать с базовых шагов."
        : "What was already tried — risk: recipient may start with basic troubleshooting.");
    }
  }
  const plan = callPlanSchema.parse({
    goal: input.goal, ownerFacts, ownerAnswerFacts, sayAsk: [input.opening.phraseEn],
    expectedQuestions: [], unknowns, disclosurePolicy: {
      allowed: ["Confirmed owner's phone, name, address, phone model and truck, when asked."],
      forbidden: ["Passwords, PINs, one-time codes, card and financial account numbers must not be disclosed."],
    },
    language, executor: "hint", intakeOrigin: "preparation",
    ...(targetPhone ? { targetPhone } : {}),
  });
  return callPlanSchema.parse(withHintTarget(plan));
}
