/** Never serialize provider bodies, credentials, phone numbers or conversation text. */
export function navigationError(error: unknown) {
  const e = error as { code?: unknown; message?: unknown; delivery?: unknown; retryable?: unknown };
  const code = typeof e?.code === "string" && /^[A-Z][A-Z0-9_]{0,79}$/.test(e.code) ? e.code : "NAVIGATION_FAILED";
  const message = typeof e?.message === "string" ? e.message : "Unknown error";
  return { code, message: message
    .replace(/https?:\/\/\S+/gi, "[url]")
    .replace(/(?:bearer\s+|sk-|key[=: ]+|token[=: ]+)\S+/gi, "[credential]")
    .replace(/[\w.+-]+@[\w.-]+\.[a-z]{2,}/gi, "[email]")
    .replace(/(?<!\d)(?:\+?\d[\s().-]*){7,}(?!\d)/g, "[number]").slice(0, 400),
    delivery: e?.delivery === "not_sent" ? "not_sent" as const : "unknown" as const,
    retryable: e?.delivery === "not_sent" && e?.retryable === true };
}
