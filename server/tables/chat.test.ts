import { afterEach, describe, expect, it, vi } from "vitest";
import { randomUUID } from "node:crypto";
const mock = vi.hoisted(() => ({ create: vi.fn() }));
vi.mock("openai", () => ({ default: class { responses = { create: mock.create }; } }));
import { ResponsesChatProvider, CHAT_VOICE_INSTRUCTIONS } from "../chat/provider";
import { ChatError, attachmentBytes, uploadAttachment } from "../chat/contracts";
import { TABLE_TOOL_NAMES } from "./tools";
import { XLSX_MIME } from "./limits";
import { example } from "./fixtures";

function response(tool?: string, args?: unknown, text = "Записал: таблица клиентов.") {
  const item = { type: "function_call", name: tool, call_id: "table-call", arguments: JSON.stringify(args ?? {}) };
  return { withResponse: async () => ({ data: (async function* () {
    if (tool) yield { type: "response.output_item.done", item };
    else yield { type: "response.output_text.delta", delta: text };
    yield { type: "response.completed", response: { output: tool ? [item] : [], usage: { input_tokens: 1, output_tokens: 1 } } };
  })() }) };
}
afterEach(() => { vi.unstubAllEnvs(); mock.create.mockReset(); });
describe("Tables in real shared chat provider (all model requests mocked)", () => {
  it.each([false, true])("text/Agata voice=%s exposes same tools and writes only through trusted reader", async voice => {
    vi.stubEnv("OPENAI_API_KEY", "offline-test-only");
    const args = { workbook: example(), instructionQuote: "сделай таблицу" };
    mock.create.mockReturnValueOnce(response("create_user_table", args)).mockReturnValueOnce(response());
    const read = vi.fn(async () => ({ saved: true, id: "book", revision: 1 }));
    const events = [];
    const meter = voice ? { reserve: vi.fn(async () => "reserve"), settle: vi.fn(async () => {}) } : undefined;
    for await (const e of new ResponsesChatProvider({ available: () => false } as any).generate([], [],
      new AbortController().signal, undefined, undefined, voice,
      { language: "ru", tableTools: true, personalHistory: { read } }, meter)) events.push(e);
    expect(read).toHaveBeenCalledWith("create_user_table", args, expect.any(AbortSignal));
    const body = mock.create.mock.calls[0][0];
    expect(body.model).toBe("gpt-6-sol");
    expect(body.tools.map((t: any) => t.name)).toEqual(expect.arrayContaining(Array.from(TABLE_TOOL_NAMES)));
    expect(body.tools.map((t: any) => t.name)).toContain("propose_call_plan");
    expect(body.instructions).toContain("NO table confirmation cards");
    if (voice) expect(body.instructions).toContain(CHAT_VOICE_INSTRUCTIONS);
    expect(events.some(e => e.action || e.memoryAction)).toBe(false);
    expect(events.some(e => e.complete)).toBe(true);
    if (voice) expect(meter!.settle).toHaveBeenCalledTimes(2);
  });
  it("passes file ID, not private workbook bytes/text, to the model", async () => {
    vi.stubEnv("OPENAI_API_KEY", "offline-test-only");
    mock.create.mockReturnValueOnce(response(undefined, undefined, "Посмотрим структуру."));
    for await (const _ of new ResponsesChatProvider({ available: () => false } as any).generate(
      [{ role: "user", text: "Импортируй", status: "complete" } as any],
      [{ attachment: { id: randomUUID(), name: "example.xlsx", mimeType: XLSX_MIME } as any, bytes: Buffer.from("PRIVATE_CONTENT") }],
      new AbortController().signal, undefined, undefined, false,
      { language: "ru", tableTools: true, personalHistory: { read: vi.fn() } })) {}
    const payload = JSON.stringify(mock.create.mock.calls[0][0]);
    expect(payload).not.toContain("PRIVATE_CONTENT");
    expect(payload).toContain("preview_table_import");
    expect(payload).not.toContain("input_file");
  });
  it("returns safe precise tool errors and does not retry a failed write", async () => {
    vi.stubEnv("OPENAI_API_KEY", "offline-test-only");
    mock.create.mockReturnValueOnce(response("edit_user_table", {})).mockReturnValueOnce(response(undefined, undefined, "Таблица изменилась, нужно прочитать актуальную."));
    const read = vi.fn(async () => { throw new ChatError("TABLE_STALE_READ_AGAIN", 409); });
    for await (const _ of new ResponsesChatProvider({ available: () => false } as any).generate([], [],
      new AbortController().signal, undefined, undefined, false,
      { language: "ru", tableTools: true, personalHistory: { read } })) {}
    expect(read).toHaveBeenCalledOnce();
    const input = mock.create.mock.calls[1][0].input;
    expect(input.find((v: any) => v.type === "function_call_output").output).toContain("TABLE_STALE_READ_AGAIN");
  });
  it("does not expose tools without the trusted table runtime", async () => {
    vi.stubEnv("OPENAI_API_KEY", "offline-test-only");
    mock.create.mockReturnValueOnce(response());
    for await (const _ of new ResponsesChatProvider({ available: () => false } as any).generate([], [],
      new AbortController().signal, undefined, undefined, false, { language: "ru", personalHistory: { read: vi.fn() } })) {}
    expect(mock.create.mock.calls[0][0].tools.some((t: any) => TABLE_TOOL_NAMES.has(t.name))).toBe(false);
  });
  it("accepts 10 MiB spreadsheets, but retains 2 MiB media cap and validates type", () => {
    const input = { clientRequestId: randomUUID(), name: "table.csv", mimeType: "text/csv", dataBase64: Buffer.alloc(3 * 1024 * 1024, 65).toString("base64") };
    expect(attachmentBytes(uploadAttachment.parse(input)).length).toBe(3 * 1024 * 1024);
    expect(() => attachmentBytes(uploadAttachment.parse({ ...input, mimeType: "text/plain" }))).toThrow("ATTACHMENT_TOO_LARGE");
    expect(() => attachmentBytes(uploadAttachment.parse({ ...input, mimeType: XLSX_MIME }))).toThrow("INVALID_ATTACHMENT_TYPE");
  });
});
