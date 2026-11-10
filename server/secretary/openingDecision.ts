/** Text evidence only: an AI operator can be interactive; recording disclosure
 * and "thanks for calling" do not override a later invitation to answer. */
export type AnsweredBy = "human" | "ai_operator" | "recording" | "ivr" | "voicemail" | "silence" | "unknown";
export type OpeningDecision = { answeredBy: AnsweredBy; action: "speak" | "listen" | "voicemail"; reason: string };
export function voicemailAnnouncement(text: string) {
  return /(?:your call has been forwarded|(?:at|after) the (?:tone|beep)|(?:person|subscriber) (?:you(?:'re| are) trying to reach|you have called).*(?:not available|unavailable)|please (?:record|leave) (?:your |a )?(?:message|name)|(?:mailbox|voice ?mail).*(?:unavailable|message)|после (?:звукового )?сигнала|абонент.*(?:недоступен|сообщени))/i.test(text);
}
function lastIndex(text: string, pattern: RegExp) {
  return Array.from(text.matchAll(pattern)).at(-1)?.index ?? -1;
}
export function openingDecision(raw: string): OpeningDecision {
  const text = raw.trim();
  if (!text) return { answeredBy: "silence", action: "listen", reason: "no_speech" };
  const invite = lastIndex(text, /how (?:can|may) I (?:help|direct)|what can I do for you|who are you calling for|чем (?:могу )?помочь|как (?:я )?могу помочь/gi);
  const keypad = lastIndex(text, /\bpress\b|\bdial\s+(?:\d|one|two|zero)\b|para espa[ñn]ol|нажмите/gi);
  const hold = lastIndex(text, /please (?:hold|wait)|stay on the line|your call is important|оставайтесь на линии/gi);
  const vm = lastIndex(text, /(?:at|after) the (?:tone|beep)|(?:record|leave) (?:your |a )?(?:message|name)|your call has been forwarded|(?:person|subscriber).*(?:not available|unavailable)|после (?:звукового )?сигнала|абонент.*недоступен/gi);
  const control = Math.max(keypad, hold, vm);
  // A question mark on a keypad/voicemail instruction is NOT an invitation.
  const tail = text.split(/[.!]\s+/).at(-1) ?? text;
  const tailQuestion = /[?？]["'”’\s]*$/.test(tail) &&
    !/\bpress\b|please (?:hold|wait)|stay on the line|leave .*message|(?:at|after) the (?:tone|beep)|нажмите/i.test(tail);
  const questionAt = tailQuestion ? text.length - tail.length : -1;
  const addressed = Math.max(invite, questionAt) > control;
  if (addressed) return {
    answeredBy: /\b(?:AI|automated|virtual)\s+(?:agent|assistant|operator)\b|искусственн.*интеллект/i.test(text) ? "ai_operator" : "human",
    action: "speak", reason: "terminal_invitation",
  };
  if (control >= 0) return vm === control
    ? { answeredBy: "voicemail", action: "voicemail", reason: "terminal_voicemail_instruction" }
    : { answeredBy: keypad === control ? "ivr" : "recording", action: "listen", reason: "terminal_wait_or_keypad_instruction" };
  if (voicemailAnnouncement(text)) return { answeredBy: "voicemail", action: "voicemail", reason: "voicemail_evidence" };
  // A completed personal greeting after a generic announcement also wins.
  if (/\bthis is\s+[a-z]+|\bspeaking\b|\bhello\b|\bhi there\b|здравствуйте|слушаю/i.test(tail))
    return { answeredBy: "human", action: "speak", reason: "completed_greeting" };
  // Unaddressed company announcements can still be followed by a menu; no
  // inference from "for calling" survives a terminal invitation above.
  if (/(?:thank you |thanks )?for calling|calls? may be recorded|благодарим за звонок|звонок.*запис/i.test(text))
    return { answeredBy: "recording", action: "listen", reason: "unaddressed_announcement" };
  return { answeredBy: "unknown", action: "speak", reason: "completed_ambiguous_greeting" };
}
