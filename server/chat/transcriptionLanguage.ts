/** Optional hint only; no provider/model switch and no speech/text logging. */
export function transcriptionLanguage(value: unknown): string | undefined {
  if (value == null) return undefined;
  if (typeof value !== "string" || !/^(ru|en|es|uk|kk)([-_][a-z]{2})?$/i.test(value))
    throw new Error("INVALID_TRANSCRIPTION_LANGUAGE");
  return value.toLowerCase().split(/[-_]/)[0];
}
