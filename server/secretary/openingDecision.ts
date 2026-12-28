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
const DEPARTMENT = /\b(?:electronics|pharmacy|deli|bakery|automotive|auto (?:care|center)|photo|garden center|toys|customer service|service desk|front desk|shipping|receiving|parts department|hardware|jewelry|optical|vision center|tire (?:center|shop|and lube))\b/i;
/** A short answer naming a department is a person picking up, not a recording or menu. */
export function departmentGreeting(text: string) {
  return text.trim().split(/\s+/).length <= 10 && DEPARTMENT.test(text) &&
    !/\b(?:press|dial|say|message|tone|beep|connect\w*|transfer\w*|unavailable|unable|closed|hours?|holding|associates?|currently|while|check\w*|if|for (?!calling))\b|\bhold for\b/i.test(text);
}
export function openingDecision(raw: string, context: { ivr?: boolean; later?: boolean } = {}): OpeningDecision {
  const text = raw.trim();
  if (!text) return { answeredBy: "silence", action: "listen", reason: "no_speech" };
  // Only after a transfer/hold: as the very first phrase it can still be a recording.
  if (!context.ivr && context.later && departmentGreeting(text))
    return { answeredBy: "human", action: "speak", reason: "department_greeting" };
  const invite = lastIndex(text, /how (?:can|may) I (?:help|direct)|what can I do for you|who are you calling for|чем (?:могу )?помочь|как (?:я )?могу помочь/gi);
  const keypad = lastIndex(text, /\bpress\b|\bdial\s+(?:\d|one|two|zero)\b|para espa[ñn]ol|нажмите/gi);
  const hold = lastIndex(text, /please (?:hold|wait)|\b(?:one|a) moment\b|stay on the line|your call is important|оставайтесь на линии/gi);
  const vm = lastIndex(text, /(?:at|after) the (?:tone|beep)|(?:record|leave) (?:your |a )?(?:message|name)|your call has been forwarded|(?:person|subscriber).*(?:not available|unavailable)|\bis not available\b|\bmailbox\b|после (?:звукового )?сигнала|абонент.*недоступен/gi);
  // A mailbox OPTION is not entry into a mailbox. Wait for the rest of
  // fragmented ASR; never let a trailing menu label override press N.
  const strongVm = /(?:at|after) the (?:tone|beep)|\b(?:is |currently )?(?:not available|unavailable)\b|\bmailbox\b|your call has been forwarded|после (?:звукового )?сигнала|абонент.*недоступен/i.test(text);
  const menuVm = vm >= 0 && (keypad >= 0 || context.ivr) && !strongVm;
  const control = Math.max(keypad, hold, menuVm ? -1 : vm);
  // A question mark on a keypad/voicemail instruction is NOT an invitation.
  const tail = text.split(/[.!]\s+/).at(-1) ?? text;
  const tailQuestion = /[?？]["'”’\s]*$/.test(tail) &&
    !/\bpress\b|please (?:hold|wait)|\b(?:one|a) moment\b|stay on the line|leave .*message|(?:at|after) the (?:tone|beep)|нажмите/i.test(tail);
  const questionAt = tailQuestion ? text.length - tail.length : -1;
  const addressed = Math.max(invite, questionAt) > control;
  if (addressed) return {
    answeredBy: /\b(?:AI|automated|virtual)\s+(?:agent|assistant|operator)\b|искусственн.*интеллект/i.test(text) ? "ai_operator" : "human",
    action: "speak", reason: "terminal_invitation",
  };
  if (vm >= 0 && (keypad >= 0 || menuVm))
    return { answeredBy: "ivr", action: "listen", reason: "voicemail_option_not_mailbox" };
  if (vm >= 0 && !strongVm)
    return { answeredBy: "unknown", action: "listen", reason: "ambiguous_message_instruction" };
  if (control >= 0) return vm === control
    ? { answeredBy: "voicemail", action: "voicemail", reason: "terminal_voicemail_instruction" }
    : { answeredBy: keypad === control ? "ivr" : "recording", action: "listen", reason: "terminal_wait_or_keypad_instruction" };
  if (strongVm && voicemailAnnouncement(text)) return { answeredBy: "voicemail", action: "voicemail", reason: "voicemail_evidence" };
  if (/\b(?:will|may|can)\s+be\s+recorded\b|quality assurance|quality and product improvement/i.test(text))
    return { answeredBy: "recording", action: "listen", reason: "recording_disclosure" };
  // A completed personal greeting after a generic announcement also wins.
  if (/\bthis is\s+[a-z]+|\bspeaking\b|\bhello\b|\bhi there\b|здравствуйте|слушаю/i.test(tail))
    return { answeredBy: "human", action: "speak", reason: "completed_greeting" };
  // Unaddressed company announcements can still be followed by a menu; no
  // inference from "for calling" survives a terminal invitation above.
  if (/(?:thank you |thanks )?for calling|calls? may be recorded|благодарим за звонок|звонок.*запис/i.test(text))
    return { answeredBy: "recording", action: "listen", reason: "unaddressed_announcement" };
  return { answeredBy: "unknown", action: "speak", reason: "completed_ambiguous_greeting" };
}
