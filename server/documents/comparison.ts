import type { Extraction } from "./contracts";

// Literal field labels, not executable prompts or profession conditions.
const aliases: Record<string, string[]> = {
  pickup_address: ["pickup", "pickup address", "погрузка", "адрес погрузки"],
  delivery_address: ["delivery", "delivery address", "доставка", "адрес доставки"],
  po: ["PO", "PO number", "reference", "PO/Reference"],
  appointment: ["appointment", "окно", "время", "cita"],
  seal: ["seal", "seal number", "пломба"],
  pallets: ["pallets", "паллеты"], address: ["address", "адрес", "dirección"],
};
function fact(result: Extraction, key: string) {
  const direct = result.fields[key];
  if (direct) return !direct.needsReview && direct.value != null ? { value: String(direct.value),
    source: { field: key, page: direct.page, evidence: direct.evidence } } : null;
  const names = aliases[key];
  if (!names) return null;
  for (const [field, item] of Object.entries(result.fields)) {
    if (item.needsReview || item.value == null) continue;
    for (const line of String(item.value).split(/[\n;]/)) {
      const colon = line.indexOf(":");
      if (colon < 1 || !names.some(n => n.toLowerCase() === line.slice(0, colon).trim().toLowerCase())) continue;
      const value = line.slice(colon + 1).trim();
      if (value) return { value, source: { field, page: item.page, evidence: item.evidence } };
    }
  }
  return null;
}
export function compareDocuments(left: Extraction, right: Extraction, keys: string[]) {
  return keys.map(field => {
    const a = fact(left, field), b = fact(right, field);
    const normalize = (value: string) => value.toLowerCase().replace(/\s+/g, " ").trim();
    return { field, left: a, right: b, status: !a || !b ? "unknown"
      : normalize(a.value) === normalize(b.value) ? "same_text" : "different_text",
      note: "Different text needs checking; it is not proof of a semantic contradiction. Unknown is not agreement." };
  });
}
