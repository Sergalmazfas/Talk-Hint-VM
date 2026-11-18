import { createHash } from "node:crypto";
export function canonical(value: unknown): string {
  if (value instanceof Date) return JSON.stringify(value.toISOString());
  if (Array.isArray(value)) return `[${value.map(canonical).join(",")}]`;
  if (value && typeof value === "object")
    return `{${Object.entries(value).filter(([, v]) => v !== undefined).sort(([a], [b]) => a.localeCompare(b))
      .map(([k, v]) => `${JSON.stringify(k)}:${canonical(v)}`).join(",")}}`;
  return JSON.stringify(value) ?? "null";
}
export const hash = (value: unknown) => createHash("sha256").update(canonical(value)).digest("hex");
export function fail(code: string, status = 409): never { throw Object.assign(Error(code), { status }); }
export function bounded(value: unknown, max = 300_000) {
  if (Buffer.byteLength(JSON.stringify(value)) > max) fail("LAB_PAYLOAD_TOO_LARGE", 413);
}
export const CAP = 5_000_000;
export const MAX_ROUNDS = 10;
export const RUNTIME_VERSION = "chat-lab-v1";
