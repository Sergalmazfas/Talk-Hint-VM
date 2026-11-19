export const AGATA_LIVE_BASE = "/api/admin/agata-voice-lab/live";
export const SERIES_CAP_USD = 2;
// Default only, not a spending authorization or a fixed owner allowance.
export const MAX_LAB_CAP_USD = 1_000_000;
export const LAB_MAX_SECONDS = 3600;
export type LiveVariant = "A" | "B";
export type LiveTurn = {
  turn: string; responseId: number; epoch: number; variant: LiveVariant;
  outcome: "incomplete" | "complete" | "cancelled" | "failed"; warmup: boolean;
  marks: import("../server/agataVoiceLab/metrics").VoiceMark[];
  tools: { names: string[]; bytes: number; instructionsHash: string; instructionCharacters: number; effort: string }[];
  failure?: string; replay?: boolean;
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
};
