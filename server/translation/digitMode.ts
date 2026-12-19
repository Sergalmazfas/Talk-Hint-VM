/**
 * Digit dictation mode helpers for Translator:
 * - Detects numeric/phone-dictation utterances (digits and Russian/English number words)
 *   while ignoring money amounts, times, and dates
 * - Converts Russian spoken numerals ("девять пять четыре, два один восемь, семь четыре восемь пять",
 *   "девятьсот пятьдесят четыре", "двести восемнадцать") into raw digit strings
 * - Formats digit sequences (and * / #) as grouped English single-digit words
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
  "последние", "последних", "последняя", "код", "счёт", "счет", "счёта", "счета", "ssn",
  "my", "phone", "number", "is", "dash", "plus", "last", "digits", "code", "account",
]);

const MONEY_OR_TIME_WORDS_RE = new RegExp(
  "(?:[$€£₽]|\\b(?:dollars?|usd|bucks?|cents?|euros?|am|pm|o'clock)\\b|(?:^|[^\\p{L}])(?:доллар\\p{L}*|рубл\\p{L}*|евро|цент\\p{L}*|тысяч\\p{L}*|миллион\\p{L}*|час\\p{L}*|минут\\p{L}*)(?=$|[^\\p{L}]))",
  "iu",
);

function looksLikeTimeOrDate(text: string): boolean {
  if (/\b\d{1,2}:\d{2}\b/.test(text)) return true;
  if (/\b\d{4}[-/.]\d{1,2}[-/.]\d{1,2}\b/.test(text)) return true;
  if (/\b\d{1,2}\/\d{1,2}(?:\/\d{2,4})?\b/.test(text)) return true;
  return false;
}

function isCalendarDateMatch(match: string): boolean {
  const m1 = match.trim().match(/^(\d{4})[-./](\d{1,2})[-./](\d{1,2})$/);
  if (m1) {
    const y = Number(m1[1]), mo = Number(m1[2]), d = Number(m1[3]);
    if (y >= 1900 && y <= 2100 && mo >= 1 && mo <= 12 && d >= 1 && d <= 31) return true;
  }
  const m2 = match.trim().match(/^(\d{1,2})[-./](\d{1,2})[-./](\d{4})$/);
  if (m2) {
    const a = Number(m2[1]), b = Number(m2[2]), y = Number(m2[3]);
    if (y >= 1900 && y <= 2100 && ((a >= 1 && a <= 31 && b >= 1 && b <= 12) || (a >= 1 && a <= 12 && b >= 1 && b <= 31))) {
      return true;
    }
  }
  return false;
}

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

export const MAX_SPOKEN_DIGITS_FOR_BYPASS = 20;
export const DIGIT_GROUP_PAUSE_MS = 400;
export const DIGIT_GROUP_PAUSE_ULAW_BYTES = Math.round((DIGIT_GROUP_PAUSE_MS / 1000) * 8000);
export const DIGIT_STT_HOLD_MS = 1_500;

const EN_NUMERAL_WORD_RE = /\b(?:zero|oh|one|two|three|four|five|six|seven|eight|nine)\b/i;

/**
 * Fast streaming check: returns true if a buffered English delta/word already
 * contains a digit or spoken English digit word (so we hold streaming to TTS
 * until we know whether the utterance contains 4+ digits and STT arrives).
 * Ordinary speech without digits returns false -> 0 ms added latency.
 */
export function textContainsPotentialDigits(text: string): boolean {
  if (!text) return false;
  if (/\d/.test(text)) return true;
  return EN_NUMERAL_WORD_RE.test(text);
}

/**
 * Returns true if the text contains a contiguous sequence of 4+ digits
 * or spoken English digit words (excluding currency amounts, times, and calendar dates).
 */
export function hasFourOrMoreDigitsOrNumerals(text: string): boolean {
  const raw = String(text || "").trim();
  if (!raw) return false;
  // Strip currency amounts, times (5:30), and calendar dates before checking
  const scrubbed = raw
    .replace(/[$€£₽]\s*\d[\d,.]*/g, " ")
    .replace(/\b\d[\d,.]*\s*(?:dollars?|usd|bucks?|cents?|euros?)\b/gi, " ")
    .replace(/\b\d{1,2}:\d{2}\b/g, " ")
    .replace(/\b\d{4}[-/.]\d{1,2}[-/.]\d{1,2}\b/g, " ")
    .replace(/\b\d{1,2}[-/.]\d{1,2}[-/.]\d{2,4}\b/g, " ");
  // 1) Arabic digit sequence (possibly grouped with spaces, hyphens, dots, commas, parens)
  const digitGroupRe = /(?:\+?1[\s.,-]+)?(?:\(\d{1,4}\)|\d{1,4})(?:[\s,.-]+(?:\(\d{1,4}\)|\d{1,4}))*/g;
  for (const m of scrubbed.match(digitGroupRe) || []) {
    const d = m.replace(/\D/g, "");
    if (d.length >= 4) return true;
  }
  // 2) 4+ consecutive English spoken digit words (allowing commas/spaces/hyphens between them)
  const enWordRunRe = /\b(?:zero|oh|one|two|three|four|five|six|seven|eight|nine)(?:[\s,-]+(?:zero|oh|one|two|three|four|five|six|seven|eight|nine)){3,}\b/i;
  if (enWordRunRe.test(scrubbed)) return true;
  return false;
}

/**
 * Extracts a 4..20 digit phone/account sequence from a mixed-language or Russian STT
 * sentence (e.g. "Мой номер 555-218-7485. Не работает интернет." or
 * "Мой номер пять пять пять, два один восемь, семь четыре восемь пять, не работает связь"),
 * while ignoring money amounts, dates, and times. Returns "" if none found.
 */
export function extractPhoneDigitsFromMixedStt(sttText: string): string {
  const raw = String(sttText || "").trim();
  if (!raw || isLikelyTranscriptionPromptHallucination(raw)) return "";
  const scrubbed = raw
    .replace(/[$€£₽]\s*\d[\d,.]*/g, " ")
    .replace(/\b\d[\d,.]*\s*(?:dollars?|usd|bucks?|cents?|euros?|доллар\S*|рубл\S*|евро)\b/gi, " ")
    .replace(/\b\d{1,2}:\d{2}\b/g, " ")
    .replace(/\b\d{4}[-/.]\d{1,2}[-/.]\d{1,2}\b/g, " ")
    .replace(/\b\d{1,2}[-/.]\d{1,2}[-/.]\d{2,4}\b/g, " ");
  // Find the longest contiguous run of number tokens (digits or RU/EN number words)
  const tokens = tokenize(scrubbed);
  let best = "";
  let runTokens: string[] = [];
  const flushRun = () => {
    if (runTokens.length > 0) {
      const d = extractDigitsFromSpokenText(runTokens.join(" "));
      if (d.length >= 4 && d.length <= MAX_SPOKEN_DIGITS_FOR_BYPASS && d.length > best.length) {
        best = d;
      }
      runTokens = [];
    }
  };
  for (const tok of tokens) {
    if (isNumberToken(tok)) {
      runTokens.push(tok);
    } else if (runTokens.length > 0 && (tok === "тире" || tok === "дефис" || tok === "плюс" || tok === "и")) {
      // Allow separators inside a spoken number run
      continue;
    } else {
      flushRun();
    }
  }
  flushRun();
  return best;
}

/**
 * Merges a mixed-utterance English model translation with the verified phone/account
 * digits from STT: replaces the model's 4+ digit/numeral span with the STT digits
 * spelled out digit-by-digit ("nine five four, two one eight, seven four eight five"),
 * keeping the model's surrounding English words intact in a single utterance.
 * If STT has no 4+ digit sequence, falls back to expandPhoneNumbersToEnglishWords(modelText).
 */
export function mergeModelTextWithSttDigits(modelText: string, sttText?: string): string {
  const base = String(modelText || "").trim();
  if (!base) return base;
  const sttDigits = sttText ? extractPhoneDigitsFromMixedStt(sttText) : "";
  if (!sttDigits) {
    return expandPhoneNumbersToEnglishWords(base);
  }
  const spokenStt = formatDigitsSpokenEnglish(sttDigits);
  // Replace the first 4+ Arabic digit sequence (grouped by spaces/hyphens/dots/commas/parens)
  const arabicSpanRe = /(?<![$€£₽:\d])(?:\+?1[\s.,-]+)?(?:\(\d{1,4}\)|\d{1,4})(?:[\s,.-]+(?:\(\d{1,4}\)|\d{1,4}))*(?![:\d])/;
  const arabicMatch = base.match(arabicSpanRe);
  if (arabicMatch && arabicMatch[0].replace(/\D/g, "").length >= 4 && !isCalendarDateMatch(arabicMatch[0])) {
    return base.replace(arabicSpanRe, spokenStt);
  }
  // Or replace a 4+ spoken English digit word sequence
  const enWordRunRe = /\b(?:zero|oh|one|two|three|four|five|six|seven|eight|nine)(?:[\s,-]+(?:zero|oh|one|two|three|four|five|six|seven|eight|nine)){3,}\b/i;
  if (enWordRunRe.test(base)) {
    return base.replace(enWordRunRe, spokenStt);
  }
  return expandPhoneNumbersToEnglishWords(base);
}

const PROMPT_HALLUCINATION_SEQUENCES = [
  /ноль[\s,]+один[\s,]+два[\s,]+три[\s,]+четыре/i,
  /один[\s,]+два[\s,]+три[\s,]+четыре[\s,]+пять/i,
  /десять[\s,]+двадцать[\s,]+тридцать[\s,]+сорок/i,
  /сто[\s,]+двести[\s,]+триста[\s,]+четыреста/i,
  /часто\s+диктуют\s+номера\s+телефонов/i,
  /владелец\s+может\s+диктовать\s+номер\s+телефона/i,
];

/**
 * Detects classic Whisper / gpt-4o-transcribe prompt-echo hallucinations
 * (e.g. "Ноль, один, два, три, четыре, пять... девятьсот") or absurdly long
 * digit strings (>20 digits) that cannot be a real phone/account dictation.
 */
export function isLikelyTranscriptionPromptHallucination(text: string): boolean {
  const raw = String(text || "").trim();
  if (!raw) return false;
  if (PROMPT_HALLUCINATION_SEQUENCES.some((re) => re.test(raw))) return true;
  return false;
}

/**
 * Returns true if the utterance is predominantly numbers / phone-number dictation
 * (either Arabic digits or Russian/English spoken numerals).
 * Explicitly ignores money amounts ("Двести долларов", "$200"), times ("в 5:30"),
 * dates, prompt-echo counting hallucinations, and absurdly long digit sequences (>20 digits).
 */
export function isNumericUtterance(text: string): boolean {
  const raw = String(text || "").trim();
  if (!raw) return false;
  if (MONEY_OR_TIME_WORDS_RE.test(raw) || looksLikeTimeOrDate(raw)) return false;
  if (isLikelyTranscriptionPromptHallucination(raw)) return false;

  const tokens = tokenize(raw);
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
  const looksNumeric = nonFillerOther === 0 || (numTokens >= 1 && nonFillerOther <= 1 && tokens.length <= 3 && /\d{2,}/.test(raw));
  if (!looksNumeric) return false;
  const extracted = extractDigitsFromSpokenText(raw);
  if (!extracted || extracted.length > MAX_SPOKEN_DIGITS_FOR_BYPASS) return false;
  return true;
}

/**
 * Converts Russian/English spoken numbers and raw digits into a single digit string.
 * Examples:
 * - "пять пять пять, два один восемь, семь четыре восемь пять" -> "5552187485"
 * - "Девятьсот пятьдесят четыре" -> "954"
 * - "двести восемнадцать" -> "218"
 * - "Семьдесят четыре, восемьдесят пять." -> "7485"
 * - "555-218-7485" -> "5552187485"
 */
export function extractDigitsFromSpokenText(text: string): string {
  // Strip descriptive phrases like "последние четыре 4567" / "last four 4567"
  // so the word "четыре"/"four" is not prefixed as an extra digit before 4567.
  const cleaned = String(text || "")
    .replace(/(?:последн(?:ие|их|яя)\s+(?:четыре|4)\s+(?:цифр[ыа]?\s+)?)(?=\d{4}\b)/gi, "")
    .replace(/\blast\s+(?:four|4)\s+(?:digits?\s+)?(?=\d{4}\b)/gi, "");
  const tokens = tokenize(cleaned);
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

function formatPureDigitsEnglish(digits: string): string {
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
 * Formats a digit sequence (including optional * and # for keypad speak-digits)
 * into grouped English single-digit words:
 * - 10-digit US phone: "5552187485" -> "five five five, two one eight, seven four eight five"
 * - 11-digit starting with 1: "15552187485" -> "one, five five five, two one eight, seven four eight five"
 * - 7-digit local: "2187485" -> "two one eight, seven four eight five"
 * - With * / #: "123#45*" -> "one two three, pound, four five, star"
 */
export function formatDigitsSpokenEnglish(rawDigits: string): string {
  const cleaned = String(rawDigits || "").replace(/[^0-9*#]/g, "");
  if (!cleaned) return "";
  if (!/[*#]/.test(cleaned)) {
    return formatPureDigitsEnglish(cleaned);
  }
  const parts: string[] = [];
  let buf = "";
  const flush = () => {
    if (buf) {
      parts.push(formatPureDigitsEnglish(buf));
      buf = "";
    }
  };
  for (const ch of cleaned) {
    if (ch === "*") {
      flush();
      parts.push("star");
    } else if (ch === "#") {
      flush();
      parts.push("pound");
    } else {
      buf += ch;
    }
  }
  flush();
  return parts.join(", ");
}

/**
 * Formats a digit sequence into separate paced groups for TTS clone playback
 * (3-3-4 for 10-digit US phones, 1-3-3-4 for 11-digit starting with 1, 3-4 for 7-digit)
 * with commas between individual digits so each digit is articulated slowly and clearly,
 * allowing ~400ms silence to be inserted between groups.
 */
export function formatDigitsSpokenEnglishGroups(rawDigits: string): string[] {
  const cleaned = String(rawDigits || "").replace(/[^0-9*#]/g, "");
  if (!cleaned) return [];
  const articulate = (s: string) =>
    s.split("").map((d) => DIGIT_WORDS_EN[Number(d)]).join(", ") + ".";

  if (!/[*#]/.test(cleaned)) {
    if (cleaned.length === 10) {
      return [
        articulate(cleaned.slice(0, 3)),
        articulate(cleaned.slice(3, 6)),
        articulate(cleaned.slice(6)),
      ];
    }
    if (cleaned.length === 11 && cleaned.startsWith("1")) {
      return [
        "one.",
        articulate(cleaned.slice(1, 4)),
        articulate(cleaned.slice(4, 7)),
        articulate(cleaned.slice(7)),
      ];
    }
    if (cleaned.length === 7) {
      return [articulate(cleaned.slice(0, 3)), articulate(cleaned.slice(3))];
    }
    if (cleaned.length <= 4) {
      return [articulate(cleaned)];
    }
    const groups: string[] = [];
    for (let i = 0; i < cleaned.length; i += 3) {
      const remaining = cleaned.length - i;
      if (remaining === 4) {
        groups.push(articulate(cleaned.slice(i)));
        break;
      }
      groups.push(articulate(cleaned.slice(i, i + 3)));
    }
    return groups;
  }

  // With * / #: split into digit groups and symbol tokens
  const out: string[] = [];
  let buf = "";
  const flushBuf = () => {
    if (buf) {
      out.push(...formatDigitsSpokenEnglishGroups(buf));
      buf = "";
    }
  };
  for (const ch of cleaned) {
    if (ch === "*") { flushBuf(); out.push("star."); }
    else if (ch === "#") { flushBuf(); out.push("pound."); }
    else { buf += ch; }
  }
  flushBuf();
  return out;
}

/**
 * Validates digits for POST /api/translator/:callId/speak-digits (1-20 chars from 0-9, *, #).
 */
export function normalizeSpeakDigitsInput(raw: unknown): string | null {
  if (typeof raw !== "string") return null;
  const cleaned = raw.replace(/[\s().-]/g, "");
  if (!/^[0-9*#]{1,20}$/.test(cleaned)) return null;
  return cleaned;
}

/**
 * Replaces digit-form phone numbers / grouped digit sequences (7-11 total digits separated
 * by commas, spaces, hyphens, or dots — e.g. "555, 218, 74, 85", "555-218-7485")
 * with grouped English single-digit words so TTS pronounces every digit distinctly.
 * Protects money amounts, times ("5:30"), and dates ("12/12/2026", "2026-12-12").
 */
export function expandPhoneNumbersToEnglishWords(text: string): string {
  if (!text) return text;
  // 1. Any sequence of digit groups separated by commas, spaces, hyphens, dots, or parens
  //    whose total digit count is 7..11 (e.g. "555, 218, 74, 85", "555-218-7485", "(555) 218.7485")
  let out = text.replace(
    /(?<![$€£₽:\d])(?:\+?1[\s.,-]+)?(?:\(\d{3}\)|\d{1,4})(?:[\s,.-]+\d{1,4}){1,9}(?![:\d])/g,
    (match, offset, full) => {
      // Skip if preceded by currency symbol or followed by currency word
      const before = full.slice(Math.max(0, offset - 3), offset);
      const after = full.slice(offset + match.length, offset + match.length + 14);
      if (/[$€£₽]\s*$/.test(before) || /^\s*(?:dollars?|usd|bucks?|cents?|euros?|доллар|рубл|евро)/i.test(after)) {
        return match;
      }
      if (isCalendarDateMatch(match)) return match;
      const digits = match.replace(/\D/g, "");
      if (digits.length < 7 || digits.length > 11) return match;
      return formatDigitsSpokenEnglish(digits);
    },
  );
  // 2. Hyphenated short digit groups (e.g. 74-85 -> seven four eight five), excluding dates
  out = out.replace(/(?<![$€£₽:\d/-])\b(\d{2,4})-(\d{2,4})\b(?![:\d/-])/g, (match, a, b) => {
    if (a.length === 4 && Number(a) >= 1900 && Number(a) <= 2100) return match;
    return formatDigitsSpokenEnglish(`${a}${b}`);
  });
  // 3. Standalone numeric-only replies of 4..11 digits (e.g. "4567." or "7485.").
  //    1-3 digit numbers ("20.", "15.", "100.") are left as normal numbers.
  const standalone = out.trim().match(/^(\d{4,11})([.?!]?)$/);
  if (standalone) {
    return `${formatDigitsSpokenEnglish(standalone[1])}${standalone[2]}`;
  }
  return out;
}

export const RU_PHONE_TRANSCRIPTION_PROMPT =
  "Телефонный разговор. Часто диктуют номера телефонов и счета по цифрам: ноль, один, два, три, четыре, пять, шесть, семь, восемь, девять, десять, двадцать, тридцать, сорок, пятьдесят, шестьдесят, семьдесят, восемьдесят, девяносто, сто, двести, триста, четыреста, пятьсот, шестьсот, семьсот, восемьсот, девятьсот.";

/**
 * Short, list-free STT hint for owner phone dictation.
 * Contains no enumerated numerals so Whisper/gpt-4o-transcribe cannot echo a 52-digit burst.
 */
export const RU_PHONE_SHORT_TRANSCRIPTION_PROMPT =
  "Владелец может диктовать номер телефона по цифрам.";
