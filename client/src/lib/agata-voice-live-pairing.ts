import type { SignalEvent } from "@/lib/agata-voice-measurement";

export type LiveTurnAnchor = {
  turn: string;
  responseId: number;
  epoch: number;
  receivedAtMs: number;
  localEpoch: number | null;
  sessionStartedAtMs?: number | null;
  previousAnchorReceivedAtMs?: number | null;
  nextAnchorReceivedAtMs?: number | null;
};

export type VoiceMeasurementMark = {
  turn: string;
  responseId: number;
  epoch: number;
  point: "T0" | "T5";
  clock: "client";
  milliseconds: number;
  uncertaintyMs: number;
  source: "local_vad" | "output_analyzer";
};

export type UniqueMeasurementPair = {
  marks: VoiceMeasurementMark[];
  localEpoch: number;
};

export const MAX_BUFFERED_SIGNALS = 96;
export const MAX_BUFFERED_TURNS = 32;
const MAX_PAIR_AGE_MS = 30_000;

/** Save T0 even when output is unavailable. Never invent a T5 to complete it. */
export function uniqueSpeechMeasurements(turns: LiveTurnAnchor[], events: SignalEvent[]) {
  const anchors = boundedTurns(turns), signals = boundedSignals(events);
  const candidates = anchors.flatMap(anchor => {
    const ends = signals.filter(event => event.kind === "speech_end" &&
      (anchor.localEpoch === null || event.epoch === anchor.localEpoch) &&
      event.atMs > (anchor.previousAnchorReceivedAtMs ?? anchor.sessionStartedAtMs ?? -Infinity) &&
      event.atMs <= anchor.receivedAtMs + 40);
    return ends.length === 1 ? [{ anchor, event: ends[0] }] : [];
  });
  return candidates.filter(candidate => candidates.filter(other => other.event === candidate.event).length === 1)
    .map(({ anchor, event }): VoiceMeasurementMark => ({
      turn: anchor.turn, responseId: anchor.responseId, epoch: anchor.epoch, point: "T0",
      clock: "client", milliseconds: event.atMs, uncertaintyMs: event.samplingUncertaintyMs, source: "local_vad",
    }));
}

/** Keep only bounded, scalar measurements; conversation content is never accepted. */
export function boundedSignals(events: SignalEvent[]) {
  return events.slice(-MAX_BUFFERED_SIGNALS).filter((event) =>
    Number.isFinite(event.atMs) &&
    Number.isSafeInteger(event.epoch) &&
    Number.isFinite(event.samplingUncertaintyMs) &&
    event.atMs >= 0 &&
    event.samplingUncertaintyMs >= 0 && event.samplingUncertaintyMs <= 10_000 &&
    (event.kind !== "speech_end" || event.inputDuringOutput !== true)
  );
}

export function boundedTurns(turns: LiveTurnAnchor[]) {
  return turns.slice(-MAX_BUFFERED_TURNS).filter((turn) =>
    typeof turn.turn === "string" && turn.turn.length > 0 && turn.turn.length <= 80 &&
    Number.isSafeInteger(turn.responseId) && turn.responseId > 0 &&
    Number.isSafeInteger(turn.epoch) && turn.epoch >= 0 &&
    Number.isFinite(turn.receivedAtMs) && turn.receivedAtMs >= 0 &&
    (turn.localEpoch === null || (Number.isSafeInteger(turn.localEpoch) && turn.localEpoch >= 0)) &&
    (turn.sessionStartedAtMs == null || (Number.isFinite(turn.sessionStartedAtMs) && turn.sessionStartedAtMs >= 0)) &&
    (turn.previousAnchorReceivedAtMs == null || (Number.isFinite(turn.previousAnchorReceivedAtMs) && turn.previousAnchorReceivedAtMs >= 0)) &&
    (turn.nextAnchorReceivedAtMs == null || (Number.isFinite(turn.nextAnchorReceivedAtMs) && turn.nextAnchorReceivedAtMs >= 0))
  );
}

/**
 * Pair a local speech-end estimate and output-analyser onset only when both
 * signals and their server turn assignment are unique. Any ambiguity is omitted.
 */
export function pairUniqueMeasurements(turns: LiveTurnAnchor[], events: SignalEvent[]) {
  const signals = boundedSignals(events);
  const anchors = boundedTurns(turns);
  const pairs: Array<{
    turnIndex: number;
    speechIndex: number;
    outputIndex: number;
  }> = [];

  anchors.forEach((anchor, turnIndex) => {
    const speechLowerBound = anchor.previousAnchorReceivedAtMs ?? anchor.sessionStartedAtMs ?? -Infinity;
    const outputLowerBound = anchor.receivedAtMs - 200;
    const outputUpperBound = anchor.nextAnchorReceivedAtMs ?? Infinity;
    const speechEnds = signals
      .map((event, index) => ({ event, index }))
      .filter(({ event }) =>
        event.kind === "speech_end" &&
        (anchor.localEpoch === null || event.epoch === anchor.localEpoch) &&
        event.atMs > speechLowerBound &&
        event.atMs <= anchor.receivedAtMs + 40
      );
    const outputStarts = signals
      .map((event, index) => ({ event, index }))
      .filter(({ event }) =>
        event.kind === "output_start" &&
        (anchor.localEpoch === null || event.epoch === anchor.localEpoch) &&
        event.atMs >= outputLowerBound &&
        event.atMs < outputUpperBound
      );
    speechEnds.forEach(({ event: speech, index: speechIndex }) => {
      outputStarts.forEach(({ event: output, index: outputIndex }) => {
        if (output.epoch === speech.epoch &&
            output.atMs >= speech.atMs &&
            output.atMs - speech.atMs <= MAX_PAIR_AGE_MS) {
          pairs.push({ turnIndex, speechIndex, outputIndex });
        }
      });
    });
  });

  const pairCountsByTurn = new Map<number, number>();
  const pairCountsBySignal = new Map<number, number>();
  pairs.forEach(({ turnIndex, speechIndex, outputIndex }) => {
    pairCountsByTurn.set(turnIndex, (pairCountsByTurn.get(turnIndex) ?? 0) + 1);
    pairCountsBySignal.set(speechIndex, (pairCountsBySignal.get(speechIndex) ?? 0) + 1);
    pairCountsBySignal.set(outputIndex, (pairCountsBySignal.get(outputIndex) ?? 0) + 1);
  });

  return pairs
    .filter(({ turnIndex, speechIndex, outputIndex }) =>
      pairCountsByTurn.get(turnIndex) === 1 &&
      pairCountsBySignal.get(speechIndex) === 1 &&
      pairCountsBySignal.get(outputIndex) === 1
    )
    .map(({ turnIndex, speechIndex, outputIndex }): UniqueMeasurementPair => {
      const anchor = anchors[turnIndex];
      const speech = signals[speechIndex];
      const output = signals[outputIndex];
      return {
        localEpoch: speech.epoch,
        marks: [
          {
            turn: anchor.turn,
            responseId: anchor.responseId,
            epoch: anchor.epoch,
            point: "T0",
            clock: "client",
            milliseconds: speech.atMs,
            uncertaintyMs: speech.samplingUncertaintyMs,
            source: "local_vad",
          },
          {
            turn: anchor.turn,
            responseId: anchor.responseId,
            epoch: anchor.epoch,
            point: "T5",
            clock: "client",
            milliseconds: output.atMs,
            uncertaintyMs: output.samplingUncertaintyMs,
            source: "output_analyzer",
          },
        ],
      };
    });
}
