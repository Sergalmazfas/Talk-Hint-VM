import type { DocumentDefinition, Extraction } from "./contracts";

export function defaultDocumentSummaryRequest(text: string) {
  return !text.trim() || /^(?:вот\s+документ|распознай\s+документ|прочитай\s+документ|summarize\s+(?:this\s+)?document|read\s+(?:this\s+)?document)[.!?\s]*$/i.test(text.trim());
}
/** Short DEFAULT view. Full values/evidence remain unchanged in the saved document. */
export function shortDocumentSummary(type: DocumentDefinition, result: Extraction, saved: boolean) {
  const key = type.fields.find(f => f.id === "number");
  const number = result.fields.number;
  const heading = saved ? `Сохранил: ${type.title}${key && key.sensitivity !== "sensitive" && number?.value != null && !number.needsReview ? ` ${number.value}` : ""}`
    : `Документ: ${type.title}. Личная память ещё не сохранена. Карточка в чате — нажмите «Сохранить».`;
  const lines: string[] = [], warnings: string[] = [];
  const priority = ["summary", "parties", "dates", "addresses", "amounts", "deadlines", "penalties", "obligations"];
  const ordered = [...type.fields].sort((a,b) => {
    const rank = (id: string) => priority.includes(id) ? priority.indexOf(id) : priority.length;
    return rank(a.id) - rank(b.id);
  });
  for (const field of ordered) {
    const item = result.fields[field.id];
    if (!item || item.value === null) continue;
    if (field.id === "number" && saved && !item.needsReview) continue;
    const value = field.sensitivity === "sensitive" ? `••••${String(item.value).slice(-4)}` : String(item.value);
    const important = /deadline|penalt|obligation|expires/i.test(field.id);
    const target = important ? warnings : lines;
    // Keep separate addresses/contacts on separate copyable lines; never slice a number/address.
    const parts = value.split(/\r?\n/).filter(Boolean);
    target.push(...parts.map(v => `${item.needsReview ? "Проверь: " : important ? "⚠ " : ""}${field.label}: ${
      important && v.length > 280 ? "есть дополнительные условия — см. «подробнее»." : v}`));
  }
  if (result.warnings.length || Object.values(result.fields).some(f => f.needsReview && f.value === null))
    warnings.push("Проверь: есть неуверенные или непрочитанные сведения.");
  // Reserve the last line for explicit disclosure, not silent truncation of clauses.
  const candidates = [...warnings, ...lines];
  const visible: string[] = [];
  let hidden = candidates.some(s => s.includes("есть дополнительные условия"));
  for (const line of candidates) {
    if (visible.length < 8 && line.length <= 360) visible.push(line);
    else hidden = true;
  }
  // Even a short view must offer access to the complete sources and conditions.
  return [heading, ...visible, hidden
    ? "Есть дополнительные условия. Напишите «подробнее» — покажу все поля и источники."
    : "Все поля и источники — по запросу «подробнее»."].join("\n");
}
