/** Presentation only: never changes stored text, grants tools, or executes a link. */
export type CopyItem = { kind: "address" | "phone" | "email" | "reference" | "code"; value: string };
export function copyableValues(text: string): CopyItem[] {
  const found: CopyItem[] = [], seen = new Set<string>();
  const add = (kind: CopyItem["kind"], value: string) => {
    const key = `${kind}:${value}`;
    if (value.trim() && value.length <= 8000 && !seen.has(key) && found.length < 60) {
      seen.add(key); found.push({ kind, value });
    }
  };
  for (const block of Array.from(text.matchAll(/```[^\n]*\n([\s\S]*?)```/g))) add("code", block[1]);
  for (const match of Array.from(text.matchAll(/[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}/gi))) add("email", match[0]);
  for (const match of Array.from(text.matchAll(/\+\d[\d ()-]{7,20}\d|\(\d{3}\)[ .-]*\d{3}[ .-]\d{4}|\b\d{3}[-.]\d{3}[-.]\d{4}\b/g))) add("phone", match[0]);
  for (const line of text.split("\n")) {
    const clean = line.replace(/^\s*(?:[-*]\s+)?/, "").replace(/\*\*/g, "");
    const address = clean.match(/^(?:адрес(?:а|\s+[^:]{1,35})?|погрузка|доставка|address(?:es)?|pickup(?: address)?|delivery(?: address)?|direcci[oó]n)\s*:\s*(.+)$/i);
    if (address) add("address", address[1]);
    const reference = clean.match(/^(?:PO|reference|ref|load(?: number)?|номер(?:\s+[^:]{1,30})?|ключевой номер|заказ|BOL)\s*[:#]\s*(.+)$/i);
    if (reference) add("reference", reference[1]);
  }
  return found;
}
export const readableAnswersEnabled = () => process.env.CHAT_READABLE_ANSWERS_ENABLED !== "false";
export function answerPresentation(text: string, documentIds: unknown = []) {
  return { revision: 1, copyItems: copyableValues(text), format: "markdown" as const,
    documentIds: Array.isArray(documentIds) ? documentIds.filter((id): id is string =>
      typeof id === "string" && /^[0-9a-f-]{36}$/i.test(id)).slice(0,10) : [] };
}
