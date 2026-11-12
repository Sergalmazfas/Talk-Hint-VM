/** Flash's built-in normalizer is Enterprise-only. Local, deterministic, no LLM calls.
 * Changes ONLY the TTS input, never chat messages/plans or their numbers.
 */
export type SpeechLanguage = "en" | "es" | "ru";
const small = {
  en: ["zero","one","two","three","four","five","six","seven","eight","nine","ten","eleven","twelve","thirteen","fourteen","fifteen","sixteen","seventeen","eighteen","nineteen"],
  es: ["cero","uno","dos","tres","cuatro","cinco","seis","siete","ocho","nueve","diez","once","doce","trece","catorce","quince","dieciséis","diecisiete","dieciocho","diecinueve","veinte","veintiuno","veintidós","veintitrés","veinticuatro","veinticinco","veintiséis","veintisiete","veintiocho","veintinueve"],
  ru: ["ноль","один","два","три","четыре","пять","шесть","семь","восемь","девять","десять","одиннадцать","двенадцать","тринадцать","четырнадцать","пятнадцать","шестнадцать","семнадцать","восемнадцать","девятнадцать"],
};
const tens = {
  en: ["","","twenty","thirty","forty","fifty","sixty","seventy","eighty","ninety"],
  es: ["","","veinte","treinta","cuarenta","cincuenta","sesenta","setenta","ochenta","noventa"],
  ru: ["","","двадцать","тридцать","сорок","пятьдесят","шестьдесят","семьдесят","восемьдесят","девяносто"],
};
function ruForm(n: number, forms: string[]) {
  const a = n % 100, b = n % 10;
  return forms[a >= 11 && a <= 14 ? 2 : b === 1 ? 0 : b >= 2 && b <= 4 ? 1 : 2];
}
function digits(value: string, language: SpeechLanguage) {
  return Array.from(value).filter(c => /\d/.test(c)).map(c => small[language][Number(c)]).join(" ");
}
function cardinal(n: number, language: SpeechLanguage, feminine = false): string {
  if (!Number.isSafeInteger(n) || n < 0 || n > 999999999) return digits(String(n), language);
  if (n < small[language].length) {
    if (language === "ru" && feminine && n === 1) return "одна";
    if (language === "ru" && feminine && n === 2) return "две";
    return small[language][n];
  }
  if (n < 100) return `${tens[language][Math.floor(n / 10)]}${n % 10 ? (language === "es" ? " y " : " ") + cardinal(n % 10, language, feminine) : ""}`;
  if (n < 1000) {
    let head: string;
    if (language === "en") head = `${cardinal(Math.floor(n / 100), language)} hundred`;
    else if (language === "es") head = ["","ciento","doscientos","trescientos","cuatrocientos","quinientos","seiscientos","setecientos","ochocientos","novecientos"][Math.floor(n / 100)];
    else head = ["","сто","двести","триста","четыреста","пятьсот","шестьсот","семьсот","восемьсот","девятьсот"][Math.floor(n / 100)];
    if (language === "es" && n === 100) return "cien";
    return head + (n % 100 ? " " + cardinal(n % 100, language, feminine) : "");
  }
  const scale = n >= 1000000 ? 1000000 : 1000;
  const count = Math.floor(n / scale), remainder = n % scale;
  let prefix: string;
  if (language === "ru") prefix = `${cardinal(count, language, scale === 1000)} ${ruForm(count,
    scale === 1000 ? ["тысяча","тысячи","тысяч"] : ["миллион","миллиона","миллионов"])}`;
  else if (language === "es") prefix = scale === 1000
    ? (count === 1 ? "mil" : `${cardinal(count, language).replace(/uno$/, "un")} mil`)
    : (count === 1 ? "un millón" : `${cardinal(count, language).replace(/uno$/, "un")} millones`);
  else prefix = `${cardinal(count, language)} ${scale === 1000 ? "thousand" : "million"}`;
  return prefix + (remainder ? " " + cardinal(remainder, language, feminine) : "");
}
function masculineSpanish(value: string) { return value.replace(/veintiuno$/, "veintiún").replace(/uno$/, "un"); }
export function speechLanguage(text: string): SpeechLanguage {
  if (/[а-яё]/i.test(text)) return "ru";
  if (/[¿¡ñáéíóúü]/i.test(text)) return "es";
  const spanish = text.match(/\b(?:precio|cuesta|hola|capacidad|telefono|direccion|puedo|claro|gracias|pies|costo|quiero|necesito)\b/gi)?.length ?? 0;
  return spanish > 0 ? "es" : "en";
}
function decimal(whole: string, fraction: string, language: SpeechLanguage) {
  const n = Number(whole);
  if (!Number.isSafeInteger(n)) return `${digits(whole, language)} ${language === "es" ? "coma" : language === "ru" ? "запятая" : "point"} ${digits(fraction, language)}`;
  if (language === "ru" && fraction.length <= 3) {
    const labels = [[], ["десятая","десятых","десятых"], ["сотая","сотых","сотых"], ["тысячная","тысячных","тысячных"]];
    return `${cardinal(n, language, true)} ${ruForm(n, ["целая","целых","целых"])} `
      + `${cardinal(Number(fraction), language, true)} ${ruForm(Number(fraction), labels[fraction.length])}`;
  }
  return `${cardinal(n, language)} ${language === "en" ? "point" : language === "es" ? "coma" : "запятая"} ${digits(fraction, language)}`;
}
function dollars(value: string, language: SpeechLanguage) {
  const last = Math.max(value.lastIndexOf("."), value.lastIndexOf(","));
  const hasCents = last >= 0 && value.length - last - 1 <= 2;
  const wholeText = (hasCents ? value.slice(0, last) : value).replace(/[.,]/g, "");
  const whole = Number(wholeText);
  if (!Number.isSafeInteger(whole)) return `${digits(wholeText, language)} ${language === "ru" ? "долларов" : language === "es" ? "dólares" : "dollars"}`;
  const cents = hasCents ? Number(value.slice(last + 1).padEnd(2, "0")) : 0;
  if (language === "ru") return `${cardinal(whole, language)} ${ruForm(whole, ["доллар","доллара","долларов"])}`
    + (cents ? ` ${cardinal(cents, language)} ${ruForm(cents, ["цент","цента","центов"])}` : "");
  if (language === "es") return `${masculineSpanish(cardinal(whole, language))} ${whole === 1 ? "dólar" : "dólares"}`
    + (cents ? ` y ${masculineSpanish(cardinal(cents, language))} ${cents === 1 ? "centavo" : "centavos"}` : "");
  return `${cardinal(whole, language)} ${whole === 1 ? "dollar" : "dollars"}`
    + (cents ? ` and ${cardinal(cents, language)} ${cents === 1 ? "cent" : "cents"}` : "");
}
export function normalizeChatSpeech(source: string, language: SpeechLanguage) {
  let text = source;
  // Phones first: digit-by-digit, not a huge integer. Prices are not phones.
  text = text.replace(/\+1[\s.-]*(?:\(\d{3}\)|\d{3})[\s.-]*\d{3}[\s.-]*\d{4}(?!\d)|\+\d{8,15}(?!\d)|(?<![\d$])(?:\(\d{3}\)|\d{3})[ .-]\d{3}[ .-]\d{4}(?!\d)|(?<![\d$])\d{10,11}(?!\d)/g,
    value => (value.startsWith("+") ? ({ en: "plus ", es: "más ", ru: "плюс " })[language] : "") + digits(value, language));
  text = text.replace(/\$\s*(\d(?:[\d.,]*\d)?)/g, (_, value) => dollars(value, language));
  text = text.replace(/\b(?:ZIP(?: code)?|postal code|código postal|индекс)\s*:?\s*(\d{5}(?:-\d{4})?)/gi,
    (value, code) => value.replace(code, digits(code, language)));
  // State+ZIP is an address, not a cardinal quantity.
  text = text.replace(/\b([A-Z]{2})\s+(\d{5}(?:-\d{4})?)\b/g, (_, state, code) => {
    const names: Record<string, Record<SpeechLanguage, string>> = {
      MO: { en: "Missouri", es: "Misuri", ru: "Миссури" }, IL: { en: "Illinois", es: "Illinois", ru: "Иллинойс" },
      TX: { en: "Texas", es: "Texas", ru: "Техас" }, FL: { en: "Florida", es: "Florida", ru: "Флорида" },
    };
    return `${names[state]?.[language] ?? state.split("").join(" ")} ${digits(code, language)}`;
  });
  text = text.replace(new RegExp(String.raw`(?<![\p{L}\d])(\d+)[.,](\d{1,4})(?!\d)`, "gu"),
    (_, whole, fraction) => decimal(whole, fraction, language));
  text = text.replace(new RegExp(String.raw`(?<![\p{L}\d])\d+(?![\p{L}\d])`, "gu"), value =>
    Number.isSafeInteger(Number(value)) ? cardinal(Number(value), language) : digits(value, language));
  text = text.replace(/\bRd\b\.?/g, language === "ru" ? "роуд" : "Road");
  text = text.replace(/\bAve\b\.?/g, language === "ru" ? "авеню" : "Avenue");
  return text;
}
