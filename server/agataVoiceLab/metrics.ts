import { z } from "zod";

/** Metadata only; text, tokens, audio and arbitrary diagnostic fields are rejected. */
export const voiceMark = z.object({
  turn: z.string().regex(/^[a-zA-Z0-9_-]{1,80}$/),
  responseId: z.number().int().positive(),
  epoch: z.number().int().nonnegative(),
  point: z.enum(["T0", "T1", "T2", "T3", "T4", "T5"]),
  clock: z.enum(["client", "server"]),
  milliseconds: z.number().finite().nonnegative(),
  uncertaintyMs: z.number().finite().min(0).max(10_000),
  source: z.enum(["local_vad", "server_event", "output_analyzer", "manual_audible", "talking_event"]),
}).strict().superRefine((mark, ctx) => {
  const client = mark.point === "T0" || mark.point === "T5";
  const sourceOk = mark.point === "T0" ? mark.source === "local_vad"
    : mark.point === "T5" ? ["output_analyzer", "manual_audible"].includes(mark.source)
    : mark.source === "server_event";
  if (mark.clock !== (client ? "client" : "server") || !sourceOk)
    ctx.addIssue({ code: "custom", message: "Wrong clock/source; talking events are not audible evidence." });
});
export type VoiceMark = z.infer<typeof voiceMark>;
export type VoiceTurn = {
  variant: "A" | "B"; turn: string; responseId: number; epoch: number;
  outcome: "complete" | "cancelled" | "failed" | "incomplete"; warmup: boolean; marks: VoiceMark[];
};
function span(marks: VoiceMark[], from: VoiceMark["point"], to: VoiceMark["point"]) {
  const a = marks.find(m => m.point === from), b = marks.find(m => m.point === to);
  if (!a || !b || a.clock !== b.clock || b.milliseconds < a.milliseconds) return null;
  return { ms: b.milliseconds - a.milliseconds, uncertaintyMs: a.uncertaintyMs + b.uncertaintyMs,
    source: to === "T5" ? b.source : "server_event" };
}
export function turnMetrics(turn: VoiceTurn) {
  const marks = turn.marks.map(m => voiceMark.parse(m));
  if (marks.some(m => m.turn !== turn.turn || m.epoch !== turn.epoch || m.responseId !== turn.responseId))
    throw Error("VOICE_LAB_CROSS_TURN_MARK");
  if (new Set(marks.map(m => m.point)).size !== marks.length) throw Error("VOICE_LAB_DUPLICATE_MARK");
  return {
    // Never turn cancellation/failure into a successful zero-ms observation.
    total: turn.outcome === "complete" ? span(marks, "T0", "T5") : null,
    admission: span(marks, "T1", "T2"), firstToken: span(marks, "T2", "T3"),
    delivery: span(marks, "T3", "T4"),
    retellBeforeServer: null, retellVoice: null,
    missing: (["T0", "T1", "T2", "T3", "T4", "T5"] as const).filter(p => !marks.some(m => m.point === p)),
  };
}
export function summarizeVoiceTurns(turns: VoiceTurn[]) {
  return (["A", "B"] as const).map(variant => {
    const selected = turns.filter(t => t.variant === variant);
    const measured = selected.filter(t => !t.warmup).map(t => ({ turn: t, metrics: turnMetrics(t) }));
    // Different output measurement methods cannot be silently pooled.
    const samples = measured.filter(t => t.metrics.total);
    const methods = Array.from(new Set(samples.map(t => t.metrics.total!.source)));
    const pooled = methods.length <= 1;
    const values = samples.map(t => t.metrics.total!.ms).sort((a, b) => a - b);
    const mid = Math.floor(values.length / 2);
    return {
      variant, attempted: measured.length, measured: samples.length,
      warmups: selected.filter(t => t.warmup).length,
      failed: measured.filter(t => t.turn.outcome !== "complete").length,
      unmeasured: measured.filter(t => t.turn.outcome === "complete" && !t.metrics.total).length,
      methods, mixedMethods: !pooled,
      medianMs: pooled && values.length ? values.length % 2 ? values[mid] : (values[mid - 1] + values[mid]) / 2 : null,
      worstMs: pooled && values.length ? values.at(-1)! : null,
      p95: null, enoughForPlannedSample: values.length >= 5 && values.length <= 10,
    };
  });
}
