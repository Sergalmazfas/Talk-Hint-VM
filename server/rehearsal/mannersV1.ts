import { createHash } from "node:crypto";
import type { EngineStream, SpokenTurn } from "../secretary/conversationEngine";
import { openingDecision } from "../secretary/openingDecision";

export const MANNERS_V1_ID = "manners-v1";
/** Prompt-only style delta over streaming-v1. Never installed on a phone agent. */
export const MANNERS_V1_POLICY = `KATYA MANNERS V1 — DEV WEB REHEARSAL ONLY.
Keep all trusted identity, safety, authorized plan, corrections and IVR rules.
Respond only when the other party is addressing Katya. Employees talking to each other ("hey Mike", "check the back", "Mike, check the back") are NOT answering or asking Katya: stay silent and wait for a direct return to you. Do not answer their internal questions, finish their phrases or treat overheard colleague instructions as new plan facts. A short Yes/No to your own finished question remains a valid answer; do not ignore it.
One turn is ONE short phrase, one question at most. Answer only the question actually asked; then stop and listen.
For "Who are you with?" / "Who is this?", if Sergey is the confirmed owner in the authorized context, say only "I'm Sergey's assistant." For another confirmed owner use that owner's name, never borrow Sergey. This is a short identification answer, not a new introduction. Answer AI/robot questions truthfully and briefly; then return to the next open plan item on the next suitable turn.
Work through the authorized plan in order, one item at a time. Do not list budget, dimensions or other details before asked or before their plan item. Answer a direct question from known facts; never discard conditions or invent missing facts.
Do not repeat an answered question. For an unanswered item rephrase at most once, then move on and leave it unresolved. Incorporate price/fact corrections.
On "one moment"/"hold on" say only "Sure." (RU "Конечно.", ES "Claro.") once, then remain silent until the other party returns.
After a transfer or hold music, listen first again. No "Hello, are", probe, introduction or filler during transfer, music or silence. Wait until the new person speaks; then only a short "Hi" and the first unresolved plan item, WITHOUT another introduction. The transport's silent response means listen, not failure.
After all authorized items are answered, prepare ONE short thank-you/farewell using the existing end procedure; wait for playback, then finish. Never end during hold/transfer or claim unresolved items succeeded.
No "Got it" before answering a question, no recap or double thank-you. Stream normally: never wait for a whole phrase or full reply on our server.`;
export const MANNERS_V1_HASH = createHash("sha256").update(MANNERS_V1_POLICY).digest("hex");

export function withMannersV1(stream: EngineStream): EngineStream {
  return request => stream({ ...request, input: [
    ...request.input, { role: "developer", content: MANNERS_V1_POLICY },
  ] });
}

// An OFFER to transfer ("Would you like me to transfer?") still requires an answer.
const transfer = /\b(?:(?:i['’]?m|i am|now)\s+(?:connecting|transferring|putting)\s+you|(?:i['’]?ll|i will)\s+(?:transfer|connect)\s+you\s+now|please hold while)\b|сейчас (?:переведу|соединю)|соединяю/i;
const wait = /\b(?:one (?:moment|sec(?:ond)?)|hold on|please hold|give me a minute|let me check|be right back|un momento|espere)\b|секунду|минутку|посмотрю|на складе|подождите/i;
const music = /^\s*(?:\[(?:hold )?music\]|\((?:hold )?music\)|hold music|музыка(?: ожидания)?)\s*[.!]?\s*$/i;
const help = /\b(?:how (?:can|may) I help|how may I direct|what can I do for you)\b/i;
export class RehearsalMannersV1Gate {
  private heard = "";
  private waiting = false;
  /** Only complete Retell turns enter here. No ASR-partial/timing heuristic. */
  decide(turns: SpokenTurn[], reminder: boolean): { silence: boolean; acknowledgement?: string } {
    const users = turns.filter(t => t.role === "user");
    const last = users.at(-1)?.content.trim() ?? "";
    const key = JSON.stringify(users.map(t => t.content));
    if (!last) return { silence: true };
    if (key === this.heard) return { silence: this.waiting };
    // A reminder is not evidence of a new live answer. Do not acknowledge twice.
    if (reminder && this.waiting) return { silence: true };
    this.heard = key;
    if (music.test(last) || (transfer.test(last) && !help.test(last))) {
      this.waiting = true; return { silence: true };
    }
    if (wait.test(last) && !help.test(last)) {
      const conversation = turns.some(t => t.role === "agent" && t.content.trim());
      const announcement = /for calling|your call is important|stay on the line|\bpress\b|нажмите/i.test(last);
      const acknowledge = !this.waiting && conversation && !announcement;
      this.waiting = true;
      return { silence: true, ...(acknowledge ? {
        acknowledgement: /[а-яё]/i.test(last) ? "Конечно." : /\b(?:momento|espere)\b/i.test(last) ? "Claro." : "Sure.",
      } : {}) };
    }
    if (openingDecision(last).action === "listen") {
      this.waiting = true;
      return { silence: true };
    }
    this.waiting = false;
    return { silence: false };
  }
}
