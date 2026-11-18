import { afterEach, describe, expect, it, vi } from "vitest";
const mock = vi.hoisted(() => ({ create: vi.fn() }));
vi.mock("openai", () => ({ default: class { responses = { create: mock.create }; } }));
import { ResponsesChatProvider } from "../chat/provider";

function response(tool?: string) {
  const item = { type: "function_call", name: tool, call_id: "d", arguments: JSON.stringify({ attachmentIds: ["synthetic"] }) };
  return { withResponse: async () => ({ data: (async function* () {
    if (tool) yield { type: "response.output_item.done", item };
    else yield { type: "response.output_text.delta", delta: "Карточка в чате, нажми Сохранить." };
    yield { type: "response.completed", response: { output: tool ? [item] : [], usage: { input_tokens: 1, output_tokens: 1 } } };
  })() }) };
}
afterEach(() => { vi.unstubAllEnvs(); mock.create.mockReset(); });
describe("document tools are bounded and do not replace call/memory tools", () => {
  it.each([false, true])("same read tools for text and voice=%s; one paid document operation", async voice => {
    vi.stubEnv("OPENAI_API_KEY", "synthetic-no-network");
    mock.create.mockReturnValueOnce(response("recognize_user_documents")).mockReturnValueOnce(response());
    const read = vi.fn(async () => ({ results: [{ status: "pending" }], saved: false }));
    const start = vi.fn(async () => {});
    const events = [];
    for await (const event of new ResponsesChatProvider({ available: () => false } as any).generate(
      [], [], new AbortController().signal, undefined, undefined, voice,
      { language: "ru", personalHistory: { read }, documentTools: true, onDocumentStart: start })) events.push(event);
    const first = mock.create.mock.calls[0][0], second = mock.create.mock.calls[1][0];
    expect(first.model).toBe("gpt-6-sol");
    expect(first.tools.map((t: any) => t.name)).toEqual(expect.arrayContaining([
      "propose_call_plan", "propose_memory_change", "recognize_user_documents", "read_user_document",
    ]));
    expect(second.tools.map((t: any) => t.name)).not.toContain("recognize_user_documents");
    expect(second.tools.map((t: any) => t.name)).not.toContain("choose_document_type");
    expect(second.tools.map((t: any) => t.name)).toContain("propose_memory_change");
    expect(read).toHaveBeenCalledOnce(); expect(start).toHaveBeenCalledOnce();
    expect(events.some(e => e.complete)).toBe(true);
  });
  it("a live Agata meter cannot be bypassed through unmetered vision", async () => {
    vi.stubEnv("OPENAI_API_KEY", "synthetic-no-network");
    mock.create.mockReturnValueOnce(response());
    const meter = { reserve: vi.fn(async () => "r"), settle: vi.fn(async () => {}) };
    for await (const _ of new ResponsesChatProvider({ available: () => false } as any).generate(
      [], [], new AbortController().signal, undefined, undefined, true,
      { language: "ru", personalHistory: { read: vi.fn() }, documentTools: true }, meter)) {}
    const names = mock.create.mock.calls[0][0].tools.map((t: any) => t.name);
    expect(names).not.toContain("recognize_user_documents");
    expect(names).not.toContain("choose_document_type");
    expect(names).toContain("list_user_documents");
    expect(names).toContain("forget_user_document");
  });
  it("the existing memory kill switch also forbids document proposals", async () => {
    vi.stubEnv("OPENAI_API_KEY", "synthetic-no-network"); vi.stubEnv("CHAT_MEMORY_WRITES_ENABLED", "false");
    mock.create.mockReturnValueOnce(response());
    for await (const _ of new ResponsesChatProvider({ available: () => false } as any).generate(
      [], [], new AbortController().signal, undefined, undefined, false,
      { language: "ru", personalHistory: { read: vi.fn() }, documentTools: true })) {}
    expect(mock.create.mock.calls[0][0].tools.map((t: any) => t.name)).not.toContain("recognize_user_documents");
  });
});
