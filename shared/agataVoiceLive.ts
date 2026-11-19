export const AGATA_LIVE_BASE = "/api/admin/agata-voice-lab/live";
export const SERIES_CAP_USD = 10;
// Default only, not a spending authorization or a fixed owner allowance.
export const MAX_LAB_CAP_USD = 1_000_000;
export const LAB_MAX_SECONDS = 600;
export function liveEndReason(reason: string | null): string | undefined {
  const reasons: Record<string, string> = {
    daily_budget_reached: "Остановлено защитой бюджета: расходы и удержанные резервы не оставляют места для следующего ответа. Это не означает, что весь лимит уже списан.",
    silence_30s: "Разговор завершён после 30 секунд тишины.",
    silence_10m: "Разговор завершён после 10 минут тишины.",
    session_limit: "Достигнута максимальная длительность этой пробы, рассчитанная из бюджета. Можно начать новую, если остатка достаточно.",
    user_closed: "Разговор остановлен.",
    lab_runtime_restarted: "Разговор остановлен при перезапуске Dev-стенда. Автоматического платного повтора нет.",
  };
  return reason ? reasons[reason] ?? `Причина завершения: ${reason}` : undefined;
}
export type LiveVariant = "A" | "B";
export type LiveTurn = {
  turn: string; responseId: number; epoch: number; variant: LiveVariant;
  outcome: "incomplete" | "complete" | "cancelled" | "failed"; warmup: boolean;
  marks: import("../server/agataVoiceLab/metrics").VoiceMark[];
  tools: { names: string[]; bytes: number; instructionsHash: string; instructionCharacters: number; effort: string; route?: string }[];
  failure?: string; replay?: boolean;
  userTurnCount?: number; cancellationReason?: string;
};
export type LiveStatus = {
  ready: boolean; error?: string; baselineCommit: string; model: string; voice: string;
  seriesCapUsd: number; dailyLimitUsd: number;
  series?: { id: string; capUsd: number; committedUsd: number; availableUsd: number };
  commonBudget?: { availableUsd: number; committedUsd: number; limitUsd: number };
  agents?: { A: string; B: string };
  session?: LiveSessionReport;
  scene: string[];
};
export type LiveSessionReport = {
  id: string; variant: LiveVariant; state: string; endReason: string | null;
  callId: string | null; maxSeconds: number; committedUsd: number; modelUnknownUsd: number;
  turns: LiveTurn[]; statistics: unknown; activeTurn: { turn: string; responseId: number; epoch: number } | null;
  lastReply?: string; requestOutcomeUnknown?: boolean;
  seriesBudget?: LiveStatus["series"];
  budgetReservation?: { policy: string; voiceReservedUsd: number; modelRoomAtStartUsd: number };
  stabilization?: Record<string, number>;
};
