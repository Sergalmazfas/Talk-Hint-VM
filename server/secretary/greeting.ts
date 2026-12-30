import { machineOpening } from "./opening";
type Turn = { role: "agent" | "user"; content: string };
const words = (s: string) => s.toLowerCase().replace(new RegExp("[^\\p{L}\\p{N}]+", "gu"), " ").trim().split(" ").filter(Boolean);
const GREETING = /^(?:hello|hi|hey|yes|yeah|yep|morning|afternoon|evening|алло|ало|да|слушаю|allo|alo|bueno|hola|diga|unintelligible|inaudible)$/;

/** A pickup word such as «Алло», «Hello?» or «CDEK, hello» — not a question, menu or recording. */
export function bareGreeting(text: string): boolean {
  const w = words(text);
  return w.length > 0 && w.length <= 5 && w.some(x => GREETING.test(x)) && !machineOpening(text) &&
    !/\b(?:who|what|why|how|press|dial|thank|thanks|calling|hold|moment|message)\b|кто|что|зачем/i.test(text);
}

/** Only a short beginning of the opening was played and the caller has only greeted. */
export function openingCutOff(phrase: string | undefined, turns: Turn[]): boolean {
  if (!phrase) return false;
  const full = words(phrase);
  const said = words(turns.filter(t => t.role === "agent" && t.content.trim() !== "Hi, hello?")
    .map(t => t.content).join(" "));
  const guest = turns.filter(t => t.role === "user" && t.content.trim()).at(-1)?.content ?? "";
  return said.length > 0 && said.length <= 3 && said.length < full.length &&
    said.every((w, i) => w === full[i]) && bareGreeting(guest);
}
