import { ChatError, hash } from "./contracts";
import { normalizeChatSpeech } from "./speechText";

export const readAloudEnabled = () => process.env.CHAT_READ_ALOUD_ENABLED !== "false";
export function checkSpeechRange(text: string, offset: number, length: number) {
  const end = offset + length;
  if (!Number.isSafeInteger(offset) || !Number.isSafeInteger(length) || offset < 0 || length < 1 || length > 600 || end > text.length)
    throw new ChatError("VOICE_TEXT_NOT_READY", 409);
  // JavaScript/iOS use UTF-16 wire offsets. Never split a surrogate pair.
  if (/[\uDC00-\uDFFF]/.test(text[offset]) ||
    end < text.length && /[\uDC00-\uDFFF]/.test(text[end])) throw new ChatError("VOICE_INVALID_BOUNDARY", 422);
}
export function speechSegments(text: string) {
  const segments: { offset: number; length: number }[] = [];
  for (let offset = 0; offset < text.length;) {
    let end = Math.min(text.length, offset + 600);
    if (end < text.length) {
      if (/[\uDC00-\uDFFF]/.test(text[end])) end--;
      const slice = text.slice(offset, end);
      const boundary = Math.max(slice.lastIndexOf("\n"), slice.lastIndexOf(". "), slice.lastIndexOf("! "), slice.lastIndexOf("? "));
      if (boundary >= 200) end = offset + boundary + 1;
      else {
        const space = slice.lastIndexOf(" ");
        if (space >= 200) end = offset + space + 1;
      }
    }
    segments.push({ offset, length: end - offset }); offset = end;
  }
  return { revision: 1, offsetEncoding: "utf-16", textHash: hash([text]), segments };
}
export function speechPlainText(text: string) {
  return text.replace(/^```[^\n]*$/gm, "").replace(/\[([^\]]+)\]\(https?:\/\/[^)]+\)/g, "$1")
    .replace(/\*\*|__|`/g, "").replace(/^\s{0,3}#{1,6}\s+/gm, "");
}
export function normalizedReadAloud(text: string, language: "ru" | "es" | "en") {
  const digits = { en:["zero","one","two","three","four","five","six","seven","eight","nine"],
    ru:["ноль","один","два","три","четыре","пять","шесть","семь","восемь","девять"],
    es:["cero","uno","dos","tres","cuatro","cinco","seis","siete","ocho","nueve"] }[language];
  const plain = speechPlainText(text).replace(/((?:^|\s)(?:PO|reference|ref|load|BOL|номер(?: заказа| рейса)?|ключевой номер)\s*[:#]\s*)([A-Z0-9-]+)/gi,
    (_all,prefix: string,id: string) => prefix + Array.from(id).map(c => /\d/.test(c) ? digits[Number(c)] : c).join(" "));
  return normalizeChatSpeech(plain,language);
}
