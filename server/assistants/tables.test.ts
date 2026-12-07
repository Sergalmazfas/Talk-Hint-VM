import { describe, expect, it, vi, afterEach } from "vitest";
import { randomUUID } from "node:crypto";
const mock = vi.hoisted(() => ({ create: vi.fn() }));
vi.mock("openai", () => ({ default: class { responses = { create: mock.create }; } }));
import { runTables, ASSISTANT_TABLE_TOOLS } from "./tables";
import { compareTables } from "./tableCompare";
import { validateBook, type StoredBook } from "../tables/contracts";
import { AssistantStore } from "./store";
import { AssistantsRuntime } from "./runtime";

afterEach(() => vi.restoreAllMocks());
const make = (name: string, values: any[], keys = ["0017", "0018"]): StoredBook => ({
  ...validateBook({ name, rules: { timezone: "America/Chicago", values: {} }, sheets: [{ id: "s", name, columns: [
    { id: "key", name: "Номер", type: "text" }, { id: "amount", name: "USD", type: "number" }],
  rows: values.map((v, i) => ({ id: `r${i}`, values: { key: keys[i], amount: v } })) }] }),
  id: randomUUID(), revision: 1, hidden: false, purged: false,
});
const argsFor = (a: StoredBook, p: StoredBook) => Object.fromEntries([["actual", a], ["plan", p]].map(([side, b]) =>
  [side, { bookId: (b as StoredBook).id, revision: 1, sheetId: "s", key: "key", value: "amount" }]));
describe("Tables helper code reconciliation", () => {
  it("computes Decimal differences from the books, preserving keys and source revisions", () => {
    const a = make("Сверка", ["112.25", "87.90"]), p = make("План", ["100", "90"]);
    const result = compareTables(a, p, argsFor(a, p));
    expect(result).toMatchObject({ computedBy: "code", matched: 2, different: 2, unknown: 0, totalDelta: "10.15",
      sources: { actual: { revision: 1, name: "Сверка" } } });
    expect(result.differences).toEqual([
      expect.objectContaining({ key: "0017", delta: "12.25" }), expect.objectContaining({ key: "0018", delta: "-2.1" })]);
  });
  it("does not turn null or an absent key into zero", () => {
    const a = make("a", [null, 5], ["0017", "0020"]), p = make("p", [100, 90]);
    expect(compareTables(a, p, argsFor(a, p))).toMatchObject({ unknown: 3, complete: false, totalDelta: null });
  });
  it("rejects duplicates and stale revisions", () => {
    const a = make("a", [1, 2], ["same", "same"]), p = make("p", [1, 2]);
    expect(() => compareTables(a, p, argsFor(a, p))).toThrow();
    a.sheets[0].rows[1].values.key = "different";
    const args = argsFor(a, p) as any; args.actual.revision = 2;
    expect(() => compareTables(a, p, args)).toThrow();
  });
  it("distinguishes leading zeros and never rounds a binary float total", () => {
    const a = make("a", ["0.1", "0.2"]), p = make("p", [0, 0]);
    expect(compareTables(a, p, argsFor(a, p)).totalDelta).toBe("0.3");
    a.sheets[0].rows[0].values.key = "17";
    expect(compareTables(a, p, argsFor(a, p))).toMatchObject({ unknown: 2, totalDelta: null });
  });
});
const functionReply = (name: string, args: unknown) => ({ output: [{ type: "function_call", name, arguments: JSON.stringify(args), call_id: "call" }],
  usage: { input_tokens: 5, output_tokens: 5 }, status: "completed" });
function fixture() {
  mock.create.mockReset();
  const task: any = { id: "case", user: "owner", conversation: "conversation", session: "session", generation: 1,
    assistant: "tables", text: JSON.stringify([{ role: "user", text: "Сверь сверку с планом" }]) };
  const history: any = [{ id: "source", role: "user", text: "Сверь сверку с планом", attachmentIds: [] }];
  const store: any = { waitTables: vi.fn() };
  const tables: any = { available: vi.fn(async () => true), tool: vi.fn(), store: { get: vi.fn(), list: vi.fn(async () => ({ books: [] })) } };
  const meter = { reserve: vi.fn(async () => "round"), settle: vi.fn() };
  return { task, history, store, tables, meter, signal: new AbortController().signal };
}
describe("Tables helper isolated capability and async checkpoints", () => {
  it("supplies names and IDs of existing books before the model can guess opaque attachments", async () => {
    const f = fixture();
    f.tables.store.list.mockResolvedValue({ books: [{ id: "a", name: "Сверка" }, { id: "p", name: "План" }] });
    mock.create.mockResolvedValueOnce(functionReply("list_user_tables", {}))
      .mockResolvedValue({ output: [], output_text: "Таблицы найдены.", usage: { input_tokens: 1, output_tokens: 1 } });
    f.tables.tool.mockResolvedValue({ books: [] });
    await runTables(f.task, f.store, f.tables, f.meter, f.signal, f.history);
    const input = JSON.parse(mock.create.mock.calls[0][0].input[0].content);
    expect(input.availableTables.books.map((b: any) => b.name)).toEqual(["Сверка", "План"]);
  });
  it("does not mark a tool-free promise/confirmation refusal ready", async () => {
    const f = fixture();
    mock.create.mockResolvedValue({ output: [], output_text: "Могу создать таблицу. Подтвердите сообщением.",
      usage: { input_tokens: 1, output_tokens: 1 } });
    await expect(runTables(f.task, f.store, f.tables, f.meter, f.signal, f.history)).rejects.toThrow("TABLE_NO_TOOL_EVIDENCE");
    expect(mock.create.mock.calls[0][0].tool_choice).toBe("required");
    expect(mock.create.mock.calls[0][0].instructions).toContain("VOICE task is enough permission");
  });
  it.each(["edit_user_table", "propose_call_plan", "propose_memory_change", "send_email"])("rejects forged %s", async name => {
    const f = fixture(); mock.create.mockResolvedValue(functionReply(name, {}));
    await expect(runTables(f.task, f.store, f.tables, f.meter, f.signal, f.history)).rejects.toThrow("ASSISTANT_SCOPE_REJECTED");
    expect(f.tables.tool).not.toHaveBeenCalled();
    expect(f.meter.settle).toHaveBeenCalled();
  });
  it("exposes only approved tables capabilities, not delete/edit/history", () => {
    expect(ASSISTANT_TABLE_TOOLS.map(x => x.name)).toContain("compare_user_tables");
    expect(ASSISTANT_TABLE_TOOLS.some(x => /edit|memory|call_plan|history/.test(x.name))).toBe(false);
  });
  it("checks the actual owner turn before writes", async () => {
    const f = fixture(); f.history[0].text = "Unrelated old instruction";
    mock.create.mockResolvedValue(functionReply("create_user_table", { instructionQuote: "old" }));
    await expect(runTables(f.task, f.store, f.tables, f.meter, f.signal, f.history)).rejects.toThrow("TABLE_USER_INSTRUCTION_REQUIRED");
    expect(f.tables.tool).not.toHaveBeenCalled();
  });
  it("rejects an attachment not listed in the owner conversation", async () => {
    const f = fixture(); mock.create.mockResolvedValue(functionReply("preview_table_import", { attachmentId: randomUUID() }));
    await expect(runTables(f.task, f.store, f.tables, f.meter, f.signal, f.history)).rejects.toThrow("TABLE_ATTACHMENT_NOT_IN_CONVERSATION");
  });
  it("checkpoints a queued export without another paid poll or a false ready", async () => {
    const f = fixture(); mock.create.mockResolvedValue(functionReply("export_user_table", {}));
    f.tables.tool.mockResolvedValue({ jobId: "job", status: "queued", saved: false });
    expect(await runTables(f.task, f.store, f.tables, f.meter, f.signal, f.history)).toEqual({ waiting: true });
    expect(f.store.waitTables).toHaveBeenCalledWith(f.task, expect.objectContaining({ pending: { jobId: "job", callId: "call" }, rounds: 1 }));
    expect(mock.create).toHaveBeenCalledTimes(1);
  });
  it("resumes a saved continuation without repeating dispatcher/export", async () => {
    const f = fixture();
    f.task.tableWork = { input: [{ role: "user", content: "previous" }, { type: "function_call_output", call_id: "old", output: "complete" }],
      rounds: 1, attachmentIds: [], proof: "Посчитано кодом: 10.15." };
    mock.create.mockResolvedValue({ output: [], output_text: "Wrong model arithmetic: 999", usage: { input_tokens: 5, output_tokens: 5 } });
    expect(await runTables(f.task, f.store, f.tables, f.meter, f.signal, f.history)).toMatchObject({ text: "Посчитано кодом: 10.15." });
    expect(f.tables.tool).not.toHaveBeenCalled();
  });
  it("a new clarification generation uses the new owner turn, not the old prompt or comparison", async () => {
    const f = fixture();
    f.task.generation = 2; f.task.text = JSON.stringify([{ role: "user", text: "Теперь другая таблица" }]);
    f.history[0].text = "Теперь другая таблица";
    f.task.tableWork = { generation: 1, input: [{ role: "user", content: "old" }],
      rounds: 7, attachmentIds: [], proof: "Старая сверка:999" };
    mock.create.mockResolvedValue({ output: [], output_text: "Какая таблица?", usage: { input_tokens: 1, output_tokens: 1 } });
    expect(await runTables(f.task, f.store, f.tables, f.meter, f.signal, f.history)).toMatchObject({ text: "Какая таблица?", question: true });
    expect(JSON.parse(mock.create.mock.calls[0][0].input[0].content).storedOwnerMessage).toBe("Теперь другая таблица");
  });
  it("failed/unknown model usage is settled once and never retried", async () => {
    const f = fixture(); mock.create.mockRejectedValue(Error("network"));
    await expect(runTables(f.task, f.store, f.tables, f.meter, f.signal, f.history)).rejects.toThrow("network");
    expect(mock.create).toHaveBeenCalledTimes(1); expect(f.meter.settle).toHaveBeenCalledWith("round", undefined);
  });
  it("polling pending jobs does not claim the case or invoke a paid model", async () => {
    const f = fixture(); f.tables.job = vi.fn(async () => ({ status: "running" }));
    const runtime = new AssistantsRuntime({} as any, {} as any, undefined, f.tables);
    vi.spyOn(runtime.store, "recover").mockResolvedValue([{ ...f.task, state: "waiting_jobs",
      tableWork: { pending: { jobId: "job" } } }] as any);
    vi.spyOn(runtime.store, "authorized").mockResolvedValue(true);
    vi.spyOn(runtime.store, "claim");
    await runtime.poll(); await runtime.poll();
    expect(runtime.store.claim).not.toHaveBeenCalled(); expect(mock.create).not.toHaveBeenCalled();
  });
  it("failed jobs become terminal without reopening a model/write retry window", async () => {
    const f = fixture(); f.tables.job = vi.fn(async () => ({ status: "failed", error_code: "TABLE_FILE_UNAVAILABLE" }));
    const runtime = new AssistantsRuntime({} as any, {} as any, undefined, f.tables);
    vi.spyOn(runtime.store, "recover").mockResolvedValue([{ ...f.task, state: "waiting_jobs",
      tableWork: { pending: { jobId: "job" } } }] as any);
    vi.spyOn(runtime.store, "authorized").mockResolvedValue(true);
    vi.spyOn(runtime.store, "failWaitingTables").mockResolvedValue();
    vi.spyOn(runtime.store, "resumeTables");
    await runtime.poll();
    expect(runtime.store.failWaitingTables).toHaveBeenCalledWith(expect.anything(), "TABLE_FILE_UNAVAILABLE");
    expect(runtime.store.resumeTables).not.toHaveBeenCalled(); expect(mock.create).not.toHaveBeenCalled();
  });
  it("resume uses generation+state CAS and clears pending, preserving export link", async () => {
    const f = fixture(); const query = vi.fn(async () => ({ rows: [] }));
    const store = new AssistantStore({ query } as any);
    f.task.tableWork = { input: [], rounds: 1, attachmentIds: [], proof: "10.15", pending: { jobId: "j", callId: "old" } };
    await store.resumeTables(f.task, { kind: "export", status: "complete", result: { downloadUrl: "/private" } });
    expect(query.mock.calls[0][0]).toContain("waiting_jobs");
    const work = JSON.parse((query.mock.calls[0] as any)[1][3]);
    expect(work.pending).toBeUndefined(); expect(work.proof).toContain("/private");
    expect(work.input[0]).toMatchObject({ type: "function_call_output", call_id: "old" });
  });
});
