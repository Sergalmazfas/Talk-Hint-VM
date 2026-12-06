import { secretarySpeechWords } from "./secretarySpeech";

/** Saved text only; neither proof of playback nor a complete recording. No text is returned. */
export function secretaryTurnLengths(transcript: unknown, context = "") {
  const turns = Array.isArray(transcript) ? transcript.filter(t => t &&
    t.speaker === "secretary" && typeof t.text === "string" && t.text.trim()) : [];
  const adjusted = turns.map(t => secretarySpeechWords(t.text, context));
  const raw = turns.map(t => (t.text.match(new RegExp("[\\p{L}\\p{N}]+(?:['’][\\p{L}]+)*", "gu")) ?? []).length);
  const average = (a: number[]) => a.length ? Math.round(100 * a.reduce((x, y) => x + y, 0) / a.length) / 100 : null;
  return { turns: turns.length, average: average(adjusted), maximum: adjusted.length ? Math.max(...adjusted) : null,
    rawAverage: average(raw), rawMaximum: raw.length ? Math.max(...raw) : null,
    basis: "saved_text_only", exclusions: "numbers/codes/amounts/addresses/email; names heuristic, not verified",
    namesAreHeuristic: true };
}

export function secretaryLengthLine(m: ReturnType<typeof secretaryTurnLengths> | undefined) {
  return !m?.turns ? "Длина реплик Кати: не измерено — нет сохранённого текста."
    : `Длина реплик Кати: средняя ${m.average}, макс. ${m.maximum} слов без значений; ` +
      `полная: ${m.rawAverage}/${m.rawMaximum}; ${m.turns} реплик. Текст, не звук; исключение имён приблизительное.`;
}
