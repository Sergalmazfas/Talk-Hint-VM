/** Text metric, never a hard length limit/truncator. Values remain intact for slow repeat. */
export function secretarySpeechWords(text: string, context = "", confirmedOnly = false): number {
  const names = new Set(Array.from((text + " " + context).matchAll(new RegExp(
    "(?:\\bfor|\\bnamed|\\bname is|Имя(?: владельца)?:|для|зовут)\\s+([\\p{Lu}][\\p{L}'’-]+)", "gu")), m => m[1].toLowerCase()));
  const withoutValues = text
    .replace(/[\w.+-]+@[\w.-]+\.[a-z]{2,}/gi, " ")
    .replace(/\b(?=[a-z\d-]*[a-z])(?=[a-z\d-]*\d)[a-z\d-]{3,}\b/gi, " ")
    // US street address (including city/state/ZIP); don't discard arbitrary text after a number.
    .replace(new RegExp("\\b\\d+\\s+(?:[\\p{L}.'-]+\\s+){1,5}(?:Rd|Road|St|Street|Ave|Avenue|Blvd|Drive|Dr|Lane|Ln)\\b\\.?(?:,\\s*[\\p{L} .'-]+,\\s*[A-Z]{2}\\s+\\d{5}(?:-\\d{4})?)?", "gu"), " ")
    .replace(/[$€£]?\+?\d[\d.,:/()+-]*(?:\s?(?:a\.?m\.?|p\.?m\.?|USD|EUR))?/gi, " ");
  return (withoutValues.match(new RegExp("[\\p{L}]+(?:['’][\\p{L}]+)*", "gu")) ?? []).filter(word => {
    const lower = word.toLowerCase().replace(/’/g, "'");
    // Proper names/brands are lexical hints only, not permission or source verification.
    // A capitalized ordinary sentence is NOT a list of names.
    if (!confirmedOnly && (names.has(lower) || new RegExp("\\p{Ll}\\p{Lu}", "u").test(word) ||
        /^(?:USD|EUR|CDL|USDOT|MC|BOL|POD|GAF)$/.test(word))) return false;
    return true;
  }).length;
}
