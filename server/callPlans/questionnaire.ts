import { callPlanSchema } from "../../shared/callPlan";
import { confirmedHintOwnerFacts } from "../../shared/hintOwnerFacts";

type Turn = { role: string; content: string };
export type HintPreparation = {
  goal: string; history: Turn[]; opening: { phraseEn: string; translation: string };
  ownerAnswerFacts?: unknown;
};
/** Preserve answers WITH their questions; never silently truncate facts to fit. */
export function questionnairePlan(input: HintPreparation, targetPhone?: string) {
  const ownerAnswerFacts = confirmedHintOwnerFacts(input.ownerAnswerFacts,
    input.history.filter(t => t.role === "user").map(t => t.content));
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
  const phones = Array.from(new Set(input.history.filter(t => t.role === "user")
    .flatMap(t => t.content.match(/\+[1-9]\d{6,14}(?!\d)/g) ?? [])));
  const phone = targetPhone || (phones.length === 1 ? phones[0] : undefined);
  return callPlanSchema.parse({
    goal: input.goal, ownerFacts, ownerAnswerFacts, sayAsk: [input.opening.phraseEn],
    expectedQuestions: [], unknowns: [], disclosurePolicy: {
      allowed: ["Confirmed owner's phone, name, address, phone model and truck, when asked."],
      forbidden: ["Passwords, PINs, one-time codes, card and financial account numbers must not be disclosed."],
    },
    language: "en", executor: "hint", intakeOrigin: "preparation",
    ...(phone ? { targetPhone: phone } : {}),
  });
}
