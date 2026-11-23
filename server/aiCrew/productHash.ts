import { createHash } from "node:crypto";
/** v2 only. Do not change legacy packet/receipt hashes already in storage. */
export function productHash(value: unknown): string {
  const text = JSON.stringify(value, (_key, item) =>
    item && typeof item === "object" && !Array.isArray(item) ?
      Object.fromEntries(Object.keys(item).sort().map(k => [k, item[k]])) : item);
  if (text === undefined) throw Error("PRODUCT_HASH_VALUE_REQUIRED");
  return createHash("sha256").update(text).digest("hex");
}
