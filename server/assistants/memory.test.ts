import { describe, it, expect, vi } from "vitest";
import { randomUUID } from "node:crypto";
import { MemoryAssistant } from "./memory";

const id = randomUUID(), task: any = { id: randomUUID(), user: "u", conversation: "c", generation: 2,
  text: "user: Запомни номер трака 802", assistant: "memory" };
function setup(result: any) {
  const memory: any = { list: vi.fn(async () => ({ nextOffset: null, cards: [], profile: { content: { raw: "truck 101" } } })),
    propose: vi.fn(async () => ({ id: "p", status: "proposed" })) };
  const api: any = { responses: { create: vi.fn(async () => ({ output_text: JSON.stringify(result), status: "completed",
    usage: { input_tokens: 10, output_tokens: 10 } })) } };
  const meter = { reserve: vi.fn(async () => "r"), settle: vi.fn(async () => {}) };
  const reader: any = { read: vi.fn(async () => ({ profile: "truck 101" })) };
  const helper = new MemoryAssistant(memory, api);
  return { memory, api, meter, reader, helper, run: () => helper.run(task, reader, meter, new AbortController().signal,
    [{ id, role: "user", text: "Запомни номер трака 802" }]) };
}
const proposal = () => ({ operation: "set_description", description: "truck 802",
  source: { kind: "user", id, quote: "номер трака 802", certainty: "confirmed" } });
describe("memory helper has no save capability", () => {
  it("reads saved sources without making any proposal", async () => {
    const f = setup({ text: "Из профиля: truck 101", sourceMessage: null, proposal: null });
    expect((await f.run()).text).toContain("101"); expect(f.memory.propose).not.toHaveBeenCalled();
    expect(f.meter.settle).toHaveBeenCalledTimes(1);
  });
  it("only creates a source-backed proposal for the exact live case generation", async () => {
    const f = setup({ text: "ok", sourceMessage: id, proposal: proposal() });
    expect((await f.run()).memoryAction?.status).toBe("proposed");
    expect(f.memory.propose).toHaveBeenCalledWith("u", "c", task.id, id, expect.anything(), 2);
  });
  it("rejects invented or assistant source quotes", async () => {
    const p = proposal(); p.source.quote = "truck 999";
    const f = setup({ text: "ok", sourceMessage: id, proposal: p });
    await expect(f.run()).rejects.toThrow("MEMORY_OWNER_SOURCE_REQUIRED"); expect(f.memory.propose).not.toHaveBeenCalled();
  });
  it("refuses a destructive operation even if the model returns one", async () => {
    const p = { ...proposal(), operation: "forget", kind: "profile" };
    const f = setup({ text: "ok", sourceMessage: id, proposal: p });
    await expect(f.run()).rejects.toThrow("MEMORY_PROPOSAL_SCOPE");
  });
  it("updates only the current same-template fields and preserves unrelated fields", async () => {
    const card = "11111111-1111-4111-8111-111111111111";
    const f = setup({ text: "review", sourceMessage: id, proposal: { ...proposal(),
      operation: "switch_profession", id: card, templateId: "fixture", fields: { unit: "802" } } });
    f.memory.list.mockResolvedValue({ nextOffset: null, profile: { state: { professionCardId: card } },
      cards: [{ id: card, content: { title: "Existing" }, state: { status: "active", templateId: "fixture",
        profession: { requirements: { unit: ["101"], other: ["KEEP"] } } } }] });
    await f.run();
    expect(f.memory.propose.mock.calls[0][4].fields).toEqual({ unit: "802", other: "KEEP" });
  });
  it("rejects switching to a different profession or activating an unrelated template", async () => {
    const f = setup({ text: "review", sourceMessage: id, proposal: { ...proposal(), operation: "switch_profession",
      id: "11111111-1111-4111-8111-111111111111", templateId: "different", fields: { unit: "802" } } });
    await expect(f.run()).rejects.toThrow("MEMORY_PROPOSAL_SCOPE");
    expect(f.memory.propose).not.toHaveBeenCalled();
  });
  it("reads the next cards page instead of claiming page1 is all saved facts", async () => {
    const f = setup({ text: "known", sourceMessage: null, proposal: null });
    f.memory.list.mockResolvedValueOnce({ nextOffset: 20, cards: [] })
      .mockResolvedValueOnce({ nextOffset: null, cards: [{ id: "c2" }] });
    await f.run(); expect(f.memory.list).toHaveBeenLastCalledWith("u", "c", { offset: 20 });
    expect(JSON.stringify(f.api.responses.create.mock.calls[0])).toContain("c2");
  });
  it("settles provider failure once, never auto-retries or saves", async () => {
    const f = setup({}); f.api.responses.create.mockRejectedValue(Error("network"));
    await expect(f.run()).rejects.toThrow("network");
    expect(f.meter.settle).toHaveBeenCalledTimes(1); expect(f.memory.propose).not.toHaveBeenCalled();
  });
});
