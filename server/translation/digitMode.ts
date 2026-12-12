/**
 * Digit dictation mode helpers for Translator:
 * - Detects numeric/phone-dictation utterances (digits and Russian/English number words)
 * - Converts Russian spoken numerals ("девятьсот пятьдесят четыре", "двести восемнадцать",
 *   "семьдесят четыре, восемьдесят пять") into raw digit strings
 * - Formats digit sequences as grouped English digit words
 *   ("nine five four, two one eight, seven four eight five") so TTS / IVR bots
 *   never swallow or slur digits.
 */

const DIGIT_WORDS_EN = ["zero", "one", "two", "three", "four", "five", "six", "seven", "eight", "nine"] as const;

const RU_UNITS: Record<string, number> = {
  "ноль": 0, "нуль": 0, "нолик": 0,
  "один": 1, "одна": 1, "одно": 1, "раз": 1, "единица": 1,
  "два": 2, "две": 2, "двойка": 2,
  "три": 3, "тройка": 3,
  "четыре": 4, "четвёрка": 4, "четверка": 4,
  "пять": 5, "пятёрка": 5, "пятерка": 5,
  "шесть": 6, "шестёрка": 6, "шестерка": 6,
  "семь": 7, "семёрка": 7, "семерка": 7,
  "восемь": 8, "восьмёрка": 8, "восьмерка": 8,
  "девять": 9, "девятка": 9,
};

const RU_TEENS: Record<string, number> = {
  "десять": 10, "одиннадцать": 11, "двенадцать": 12, "тринадцать": 13,
  "четырнадцать": 14, "пятнадцать": 15, "шестнадцать": 16,
  "семнадцать": 17, "восемнадцать": 18, "девятнадцать": 19,
};

const RU_TENS: Record<string, number> = {
  "двадцать": 20, "тридцать": 30, "сорок": 40, "пятьдесят": 50,
  "шестьдесят": 60, "семьдесят": 70, "восемьдесят": 80, "девяносто": 90,
};

const RU_HUNDREDS: Record<string, number> = {
  "сто": 100, "двести": 200, "триста": 300, "четыреста": 400,
  "пятьсот": 500, "шестьсот": 600, "семьсот": 700, "восемьсот": 800, "девятьсот": 900,
};

const EN_UNITS: Record<string, number> = {
  zero: 0, oh: 0, one: 1, two: 2, three: 3, four: 4,
  five: 5, six: 6, seven: 7, eight: 8, nine: 9,
};

const FILLER_WORDS = new Set([
  "мой", "номер", "телефон", "телефона", "цифры", "это", "и", "тире", "дефис", "плюс",
  "my", "phone", "number", "is", "dash", "plus",
]);

function tokenize(text: string): string[] {
  return String(text || "")
    .toLowerCase()
    .replace(/[.,!?;:()"""'']/g, " ")
    .replace(/[-–—]/g, " ")
    .split(/\s+/)
    .filter(Boolean);
}

function isNumberToken(tok: string): boolean {
  if (/^\d+$/.test(tok)) return true;
  return (
    tok in RU_UNITS ||
    tok in RU_TEENS ||
    tok in RU_TENS ||
    tok in RU_HUNDREDS ||
    tok in EN_UNITS
  );
}

/**
 * Returns true if the utterance is predominantly numbers / phone-number dictation
 * (either Arabic digits or Russian/English spoken numerals).
 */
export function isNumericUtterance(text: string): boolean {
  const tokens = tokenize(text);
  if (!tokens.length) return false;
  let numTokens = 0;
  let nonFillerOther = 0;
  for (const tok of tokens) {
    if (isNumberToken(tok)) {
      numTokens++;
    } else if (!FILLER_WORDS.has(tok)) {
      nonFillerOther++;
    }
  }
  if (numTokens === 0) return false;
  // Purely numeric or number + at most 1 ASR slip (e.g. "Дверь 54" -> 1 slip + 1 number)
  return nonFillerOther === 0 || (numTokens >= 1 && nonFillerOther <= 1 && tokens.length <= 3 && /\d{2,}/.test(text));
}

/**
 * Converts Russian/English spoken numbers and raw digits into a single digit string.
 * Examples:
 * - "Девятьсот пятьдесят четыре" -> "954"
 * - "двести восемнадцать" -> "218"
 * - "Семьдесят четыре, восемьдесят пять." -> "7485"
 * - "семь четыре восемь пять" -> "7485"
 * - "555-218-7485" -> "5552187485"
 */
export function extractDigitsFromSpokenText(text: string): string {
  const tokens = tokenize(text);
  const parts: string[] = [];
  let acc: number | null = null;
  let lastMagnitude = 1000; // 1000 = none, 100 = hundred, 10 = ten, 1 = unit

  const flush = () => {
    if (acc !== null) {
      parts.push(String(acc));
      acc = null;
      lastMagnitude = 1000;
    }
  };

  for (const tok of tokens) {
    if (/^\d+$/.test(tok)) {
      flush();
      parts.push(tok);
      continue;
    }
    if (tok in RU_HUNDREDS) {
      flush();
      acc = RU_HUNDREDS[tok];
      lastMagnitude = 100;
      continue;
    }
    if (tok in RU_TENS) {
      if (acc !== null && lastMagnitude === 100) {
        acc += RU_TENS[tok];
        lastMagnitude = 10;
      } else {
        flush();
        acc = RU_TENS[tok];
        lastMagnitude = 10;
      }
      continue;
    }
    if (tok in RU_TEENS) {
      if (acc !== null && lastMagnitude === 100) {
        acc += RU_TEENS[tok];
        flush();
      } else {
        flush();
        parts.push(String(RU_TEENS[tok]));
      }
      continue;
    }
    if (tok in RU_UNITS) {
      const val = RU_UNITS[tok];
      if (acc !== null && (lastMagnitude === 100 || lastMagnitude === 10) && val > 0) {
        acc += val;
        flush();
      } else {
        flush();
        parts.push(String(val));
      }
      continue;
    }
    if (tok in EN_UNITS) {
      flush();
      parts.push(String(EN_UNITS[tok]));
      continue;
    }
    flush();
  }
  flush();
  return parts.join("");
}

/**
 * Formats a digit sequence into grouped English single-digit words:
 * - 10-digit US phone: "5552187485" -> "five five five, two one eight, seven four eight five"
 * - 11-digit starting with 1: "15552187485" -> "one, five five five, two one eight, seven four eight five"
 * - 7-digit local: "2187485" -> "two one eight, seven four eight five"
 * - 4-digit group: "7485" -> "seven four eight five"
 * - 3-digit group: "954" -> "nine five four"
 */
export function formatDigitsSpokenEnglish(rawDigits: string): string {
  const digits = String(rawDigits || "").replace(/\D/g, "");
  if (!digits) return "";
  const toWords = (s: string) => s.split("").map((d) => DIGIT_WORDS_EN[Number(d)]).join(" ");

  if (digits.length === 10) {
    return `${toWords(digits.slice(0, 3))}, ${toWords(digits.slice(3, 6))}, ${toWords(digits.slice(6))}`;
  }
  if (digits.length === 11 && digits.startsWith("1")) {
    return `one, ${toWords(digits.slice(1, 4))}, ${toWords(digits.slice(4, 7))}, ${toWords(digits.slice(7))}`;
  }
  if (digits.length === 7) {
    return `${toWords(digits.slice(0, 3))}, ${toWords(digits.slice(3))}`;
  }
  if (digits.length <= 4) {
    return toWords(digits);
  }
  const groups: string[] = [];
  for (let i = 0; i < digits.length; i += 3) {
    const remaining = digits.length - i;
    if (remaining === 4) {
      groups.push(toWords(digits.slice(i)));
      break;
    }
    groups.push(toWords(digits.slice(i, i + 3)));
  }
  return groups.join(", ");
}

/**
 * Replaces digit-form phone numbers / digit groups inside an English translation
 * (e.g. "555-218-7485", "74-85", "218") with grouped English single-digit words
 * so TTS pronounces every digit distinctly.
 */
export function expandPhoneNumbersToEnglishWords(text: string): string {
  if (!text) return text;
  // 1. Formatted 10/11-digit phone numbers (e.g. 555-218-7485, (555) 218-7485, 1-555-218-7485)
  let out = text.replace(
    /(?:\+?1[\s.-]?)?\(?(\d{3})\)?[\s.-]?(\d{3})[\s.-]?(\d{4})\b/g,
    (match, a, b, c) => {
      const hasLeadingOne = /^\+?1[\s.-]/.test(match);
      return formatDigitsSpokenEnglish(`${hasLeadingOne ? "1" : ""}${a}${b}${c}`);
    },
  );
  // 2. Hyphenated short digit groups (e.g. 74-85 -> seven four eight five)
  out = out.replace(/\b(\d{2,4})-(\d{2,4})\b/g, (_m, a, b) => formatDigitsSpokenEnglish(`${a}${b}`));
  // 3. Standalone numeric-only replies (e.g. "954." or "218." or "7485.")
  const standalone = out.trim().match(/^(\d{2,11})([.?!]?)$/);
  if (standalone) {
    return `${formatDigitsSpokenEnglish(standalone[1])}${standalone[2]}`;
  }
  return out;
}

export const RU_PHONE_TRANSCRIPTION_PROMPT =
  "Телефонный разговор. Часто диктуют номера телефонов и счета по цифрам: ноль, один, два, три, четыре, пять, шесть, семь, восемь, девять, десять, двадцать, тридцать, сорок, пятьдесят, шестьдесят, семьдесят, восемьдесят, девяносто, сто, двести, триста, четыреста, пятьсот, шестьсот, семьсот, восемьсот, девятьсот.";
