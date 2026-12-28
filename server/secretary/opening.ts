import { openingDecision } from "./openingDecision";
export { openingDecision } from "./openingDecision";
type Turn = { role: "agent" | "user"; content: string };
export const machineOpening = (text: string) =>
  ["recording", "ivr"].includes(openingDecision(text).answeredBy);
export const humanOpening = (text: string) =>
  /\bthis is\s+[a-z]+|\b(?:speaking|how (?:can|may) I help|hello|hi there|good morning|good afternoon)\b|здравствуйте|добрый день|слушаю/i.test(text);

/** Partial ASR is not a completed greeting. Only explicit recording evidence
 * keeps a completed turn silent; a company-only / ambiguous greeting may speak. */
export class PhoneOpeningGate {
  live = false;
  heardSpeech = false;
  probed = false;
  permit(turns: Turn[], final = true): boolean {
    const guest = turns.filter(t => t.role === "user" && t.content.trim());
    this.heardSpeech ||= guest.length > 0;
    const last = guest.at(-1)?.content ?? "";
    if (!last) return false;
    if (!final) return false;
    const decision = openingDecision(last,
      { later: guest.length > 1 || turns.some(t => t.role === "agent") });
    if (decision.action === "voicemail") return true; // existing leave/skip handler
    // The greeting filter guards only the FIRST phrase of the call. Once a partner
    // is live, only keypad menus stay silent (they are navigated, not answered).
    if (this.live) return !(decision.action === "listen" && decision.answeredBy === "ivr");
    if (decision.action === "listen") return false;
    this.live = true;
    return true;
  }
  probe(): string | undefined {
    if (this.heardSpeech || this.probed || this.live) return;
    this.probed = true;
    return "Hi, hello?";
  }
}
export const PHONE_OPENING_POLICY = `Opening: wait for the other party's first speech. Never speak over a recorded announcement or IVR.
Decide by the END of the completed greeting, not words at its beginning.
"Thanks for calling" or a recording disclosure alone cannot override a later invitation to answer.
A terminal "how can I help", "how may I direct your call", "what can I do for you",
"who are you calling for" or a directed question means introduce yourself and ask the authorized question.
A terminal press/hold/stay-on-the-line instruction means listen/navigate. "Leave a message" inside a menu is only an option, not voicemail. Only an explicit mailbox/unavailable/after-the-tone greeting without menu choices uses the existing voicemail policy; ambiguity means listen, never hang up.
An interactive store AI operator is a conversation partner, not voicemail: if it offers to check availability, price or an order, ask IT the authorized question first; ask for the relevant department or employee only if it cannot answer.
After a transfer or hold, a department greeting ("Electronics, one moment", "Thank you for calling Walmart electronics", "How can I help?") is a live person: answer it. Stay silent during hold announcements and music. Never invent an answer or claim a transfer succeeded.
Listen and navigate IVR using the existing tools. Only explicit IVR/voicemail evidence is a reason to remain silent.
A completed short greeting, "hello", company name, or unclear greeting without those markers is enough: introduce yourself immediately, do not wait for a personal name.
Partial ASR such as "Thank you" must finish before deciding; it may become "Thank you for calling".
When a human greets you (e.g. "Flying J, this is Denise"), give the trusted introduction ONCE; never repeat it.
The transport handles an initial silence probe; do not generate another introduction or "are you still there?" while waiting for a human.`;

/** Retell word clocks are seconds relative to connection. Never substitute model
 * token clocks for sound or claim no overlap when the clocks are missing. */
export function openingTiming(
  turns: { speaker: string; text: string }[], playback: unknown,
) {
  const guests = turns.map((t, index) => ({ ...t, index })).filter(t => t.speaker === "guest").slice(0, 2);
  const fragmented = guests.length === 2 && /^thank you[.! ]*$/i.test(guests[0].text.trim()) &&
    machineOpening(guests.map(t => t.text).join(" "));
  const firstGuestIndex = guests[0]?.index ?? -1;
  const burst: string[] = [];
  for (let i = firstGuestIndex; i >= 0 && i < turns.length; i++) {
    if (turns[i].speaker === "guest") burst.push(turns[i].text);
    else if (turns[i].speaker === "secretary" && turns[i].text.trim() !== "Hi, hello?") break;
  }
  const classification = openingDecision(fragmented ? guests.map(t => t.text).join(" ") : burst.join(" "));
  const recordingTurns = classification.reason === "terminal_invitation" ? [] :
    guests.filter(t => machineOpening(t.text) || fragmented).map(t => t.index);
  const clocks = Array.isArray(playback) && playback.length === turns.length && playback.every((p, i) =>
    p?.index === i && (p.role === "agent" ? "secretary" : p.role === "user" ? "guest" : "unknown") === turns[i].speaker &&
    typeof p.start === "number" && typeof p.end === "number" &&
    Number.isFinite(p.start) && Number.isFinite(p.end) && p.start >= 0 && p.end >= p.start) ? playback : null;
  const first = clocks ? [...clocks].sort((a, b) => a.start - b.start)[0] : null;
  return {
    source: clocks ? "provider_word_clocks" : "transcript_order_only",
    firstSpeaker: first ? (first.role === "agent" ? "secretary" : "guest") :
      turns.find(t => t.speaker !== "unknown")?.speaker ?? "unknown",
    recordingTurns,
    openingClassification: classification,
    spokeOverRecording: clocks && recordingTurns.length ? clocks.some(a => a.role === "agent" &&
      recordingTurns.some(i => a.start < clocks[i].end && a.end > clocks[i].start)) : null,
    clockLimit: "Provider word clocks, not independently listened audio. Missing or mismatched clocks = not measured.",
  };
}
