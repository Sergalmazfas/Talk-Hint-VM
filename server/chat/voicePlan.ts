import type { ChatPlanAction } from "./plans";

/** Keep place names verbatim; spell contact identifiers instead of reading them as numbers/prose. */
export function speakPlanText(text: string, language = "en") {
  const lang = language === "ru" || language === "es" ? language : "en";
  const digits = {
    en: ["zero", "one", "two", "three", "four", "five", "six", "seven", "eight", "nine"],
    ru: ["ноль", "один", "два", "три", "четыре", "пять", "шесть", "семь", "восемь", "девять"],
    es: ["cero", "uno", "dos", "tres", "cuatro", "cinco", "seis", "siete", "ocho", "nueve"],
  }[lang];
  const symbols: Record<string, string> = {
    "@": { en: "at", ru: "собака", es: "arroba" }[lang],
    ".": { en: "dot", ru: "точка", es: "punto" }[lang],
    "-": { en: "dash", ru: "дефис", es: "guion" }[lang],
    "_": { en: "underscore", ru: "нижнее подчёркивание", es: "guion bajo" }[lang],
    "+": { en: "plus", ru: "плюс", es: "más" }[lang],
  };
  const alphabet = {
    en: "ay|bee|cee|dee|ee|eff|gee|aitch|eye|jay|kay|ell|em|en|oh|pee|cue|ar|ess|tee|you|vee|double you|ex|why|zee",
    ru: "эй|би|си|ди|и|эф|джи|эйч|ай|джей|кей|эл|эм|эн|оу|пи|кью|ар|эс|ти|ю|ви|дабл ю|экс|уай|зед",
    es: "a|be|ce|de|e|efe|ge|hache|i|jota|ka|ele|eme|ene|o|pe|cu|erre|ese|te|u|uve|doble u|equis|ye|zeta",
  }[lang].split("|");
  const spell = (value: string) => Array.from(value).map(c => {
    if (/\d/.test(c)) return digits[Number(c)];
    if (/[a-z]/i.test(c)) {
      const letter = alphabet[c.toLowerCase().charCodeAt(0) - 97];
      return c === c.toUpperCase() ? `${{en:"capital",ru:"заглавная",es:"mayúscula"}[lang]} ${letter}` : letter;
    }
    return symbols[c] ?? c;
  }).join(" ");
  return text.replace(/[a-z0-9.!#$%&'*+/=?^_`{|}~-]+@[a-z0-9-]+(?:\.[a-z0-9-]+)+|\+\d[\d ()-]{5,}\d/gi,
    value => spell(value.replace(value.includes("@") ? /[ ()]/g : /[ ()-]/g, "")));
}

/** Deterministic readback of stored data, never model authority to dial. */
export function voicePlanReadback(action: ChatPlanAction, language = "en") {
  const recipient = action.plan.targetPhone || ({ ru: "получателю", es: "el destinatario" }[language] ?? "the recipient");
  const p = action.plan;
  const labels = language === "ru"
    ? ["Цель", "Известные факты", "Сказать и спросить", "Возможные вопросы", "Неизвестно", "Можно раскрыть", "Нельзя раскрывать", "Язык звонка", "Автоответчик", "оставить сообщение", "не оставлять сообщение", "ответ неизвестен"]
    : language === "es"
    ? ["Objetivo", "Datos conocidos", "Decir y preguntar", "Posibles preguntas", "Desconocido", "Se permite revelar", "No revelar", "Idioma de la llamada", "Buzón de voz", "dejar mensaje", "no dejar mensaje", "respuesta desconocida"]
    : ["Goal", "Known facts", "Say and ask", "Expected questions", "Unknown", "May disclose", "Must not disclose", "Call language", "Voicemail", "leave a message", "do not leave a message", "answer unknown"];
  const languages: Record<string, string[]> = {
    en: ["English", "Russian", "Spanish", "Kazakh", "Ukrainian"],
    ru: ["английский", "русский", "испанский", "казахский", "украинский"],
    es: ["inglés", "ruso", "español", "kazajo", "ucraniano"],
  };
  const values = [p.goal, p.ownerFacts.join("; "), p.sayAsk.join("; "),
    p.expectedQuestions.map(q => `${q.q}: ${q.answer ?? labels[11]}`).join("; "),
    p.unknowns.join("; "), p.disclosurePolicy.allowed.join("; "), p.disclosurePolicy.forbidden.join("; "),
    (languages[language] ?? languages.en)[["en", "ru", "es", "kk", "uk"].indexOf(p.language)],
    p.voicemail ? labels[p.voicemail === "leave" ? 9 : 10] : ""];
  const details = values.map((v, i) => v ? `${labels[i]}: ${v}.` : "").filter(Boolean).join(" ");
  const hint = action.plan.executor === "hint";
  const text = language === "ru" ? (hint
    ? `Вы звоните ${recipient}. ${details} Сохранить план подсказок?`
    : `Катя позвонит ${recipient}. ${details} Звонить?`)
    : language === "es" ? (hint
    ? `Usted llamará a ${recipient}. ${details} ¿Guardar el plan de Hint?`
    : `Katya llamará a ${recipient}. ${details} ¿Llamamos?`)
    : hint ? `You will call ${recipient}. ${details} Save the Hint plan?`
    : `Katya will call ${recipient}. ${details} Shall we call?`;
  return speakPlanText(text, language);
}
export function explicitVoiceApproval(text: string): boolean {
  return ["yes", "yes, call", "call", "да", "звони", "да, звони", "sí", "si", "llama", "так", "иә"]
    .includes(text.trim().toLowerCase().replace(/[.!]+$/, ""));
}
