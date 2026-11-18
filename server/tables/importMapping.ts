import Decimal from "decimal.js";
import { validDate, tableError, type Scalar, type ImportMapping } from "./contracts";
export function convertImported(value: Scalar, mapping: ImportMapping[string][string]): Scalar {
  if (value === null || value === "") return null;
  if (!mapping.type || mapping.type === "text") return mapping.type === "text" ? String(value) : value;
  if (mapping.type === "number") {
    if (typeof value === "number") return value;
    let text = String(value).trim();
    if (mapping.numberFormat) {
      text = text.replace(/^[\$€£]\s*|\s*[\$€£]$/g, "");
      const pattern = mapping.numberFormat === "decimal_dot"
        ? /^[-+]?(?:\d{1,3}(?:,\d{3})+|\d+)(?:\.\d+)?$/
        : /^[-+]?(?:\d{1,3}(?:\.\d{3})+|\d+)(?:,\d+)?$/;
      if (!pattern.test(text)) tableError("TABLE_AMBIGUOUS_NUMBER_FORMAT");
      text = mapping.numberFormat === "decimal_dot" ? text.replace(/,/g, "") : text.replace(/\./g, "").replace(",", ".");
    }
    if (!/^[-+]?\d+(\.\d+)?$/.test(text)) tableError("TABLE_AMBIGUOUS_NUMBER_FORMAT");
    return new Decimal(text).toString();
  }
  if (mapping.type === "date") {
    if (validDate(value)) return value;
    if (mapping.dateFormat === "mdy" || mapping.dateFormat === "dmy") {
      const m = /^(\d{1,2})[/-](\d{1,2})[/-](\d{4})$/.exec(String(value));
      if (m) {
        const result = `${m[3]}-${(mapping.dateFormat === "mdy" ? m[1] : m[2]).padStart(2, "0")}-${(mapping.dateFormat === "mdy" ? m[2] : m[1]).padStart(2, "0")}`;
        if (validDate(result)) return result;
      }
    }
    return tableError("TABLE_AMBIGUOUS_DATE_FORMAT");
  }
  if (typeof value === "boolean") return value;
  if (/^(true|false)$/i.test(String(value))) return String(value).toLowerCase() === "true";
  return tableError("TABLE_AMBIGUOUS_BOOLEAN");
}
