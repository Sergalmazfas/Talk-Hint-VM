import { afterEach, expect, it, vi } from "vitest";
import { StableTurnGate } from "./stableTurn";
import { prepareCandidate, DEFAULT_SWITCHES } from "./candidate";
import { COMPACT_VOICE_INSTRUCTIONS } from "./voiceInstructions";
afterEach(() => vi.useRealTimers());
const response = (id: number, text = "Позвони на погрузку") => ({
  interaction_type: "response_required", response_id: id, transcript: [{ role: "user", content: text }],
});
it("starts only the latest stable response, never the earlier fragment", () => {
  vi.useFakeTimers(); const deliver = vi.fn(), observe = vi.fn();
  const gate = new StableTurnGate(deliver, observe);
  gate.push(response(1, "Позвони")); vi.advanceTimersByTime(200);
  gate.push(response(2)); vi.advanceTimersByTime(349);
  expect(deliver).not.toHaveBeenCalled();
  vi.advanceTimersByTime(1);
  expect(deliver.mock.calls.map(([e]) => e.response_id)).toEqual([2]);
  expect(observe).toHaveBeenCalledWith("pending_response_revised");
  gate.dispose();
});
it("a transcript correction waits for another final response_required, but ping passes immediately", () => {
  vi.useFakeTimers(); const deliver = vi.fn();
  const gate = new StableTurnGate(deliver, vi.fn());
  gate.push(response(1, "Груз"));
  gate.push({ interaction_type: "update_only", transcript: response(2, "Груз GAF").transcript });
  gate.push({ interaction_type: "ping_pong", timestamp: 1 });
  vi.advanceTimersByTime(1000);
  expect(deliver.mock.calls.some(([e]) => e.interaction_type === "response_required")).toBe(false);
  expect(deliver.mock.calls.some(([e]) => e.interaction_type === "ping_pong")).toBe(true);
  gate.push(response(2, "Груз GAF")); vi.advanceTimersByTime(350);
  expect(deliver.mock.calls.at(-1)?.[0].response_id).toBe(2);
});
it("resumed speech and close cancel pending work; stale response ids cannot restart it", () => {
  vi.useFakeTimers(); const deliver = vi.fn(), gate = new StableTurnGate(deliver, vi.fn());
  gate.push(response(2)); gate.push({ interaction_type: "update_only", turntaking: "user_turn" });
  gate.push(response(1)); vi.advanceTimersByTime(400);
  expect(deliver).toHaveBeenCalledTimes(1);
  gate.push(response(3)); gate.dispose(); vi.advanceTimersByTime(400);
  expect(deliver).toHaveBeenCalledTimes(1);
});
it("uses a short prompt and reduced tools on substantive B speech, full brain only for requested actions", () => {
  const input = { variant: "B" as const, switches: DEFAULT_SWITCHES, text: "Где погрузка GAF?",
    pendingCard: false, previousUserTurns: 2, instructions: "x".repeat(25000),
    tools: [{ name: "read_user_document" }, { name: "export_user_table" }, { name: "propose_call_plan" }],
    supportedEfforts: [] };
  const b = prepareCandidate(input);
  expect(b.instructions).toBe(COMPACT_VOICE_INSTRUCTIONS);
  expect(b.instructions.length).toBeLessThan(25000 / 3);
  expect(b.tools.map(t => t.name)).toEqual(["read_user_document", "propose_call_plan"]);
  expect(b.evidence.route).toBe("compact_voice");
  for (const text of ["экспортируй таблицу", "исправь сумму", "save my profile", "guardar mis datos"]) {
    const routed = prepareCandidate({ ...input, text });
    expect(routed.instructions).toBe(input.instructions);
    expect(routed.tools).toEqual(input.tools);
    expect(routed.evidence.route).toBe("text_brain");
  }
  expect(prepareCandidate({ ...input, variant: "A" }).instructions).toBe(input.instructions);
});
