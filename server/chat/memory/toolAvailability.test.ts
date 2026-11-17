import { afterEach, describe, expect, it, vi } from "vitest";
const mock = vi.hoisted(() => ({ create: vi.fn() }));
vi.mock("openai", () => ({ default: class { responses = { create: mock.create }; } }));
import { ResponsesChatProvider, CHAT_MODEL } from "../provider";
import { ChatError } from "../contracts";
import { ChatService } from "../service";
import { ChatRepository } from "../repository";
import { savedToolPolicy, type SavedToolDiagnostic } from "./toolPolicy";

const action = { id: "proposal-fixture", memoryHash: "a".repeat(64), status: "proposed",
  createdAt: "2026-11-17T21:40:00Z", expiresAt: "2026-11-18T21:40:00Z", patches: [], notice: "Save button only" };
const proposal = { operation: "switch_profession", templateId: "truck_driver", replaceCardId: "old-card",
  fields: {}, source: { kind: "user", quote: "я трак-драйвер, а не массажист", certainty: "confirmed" } };
const names = (i: number) => mock.create.mock.calls[i][0].tools.map((t: any) => t.name);
function response(name?: string, args: unknown = {}, rawArguments?: string) {
  const item = name ? { type: "function_call", name, call_id: `tool_${mock.create.mock.calls.length}`,
    arguments: rawArguments ?? JSON.stringify(args) } : undefined;
  return { withResponse: async () => ({ request_id: `req_${mock.create.mock.calls.length}`,
    data: (async function* () {
      if (item) yield { type: "response.output_item.done", item };
      else yield { type: "response.output_text.delta", delta: "Карточка в чате, нажми Сохранить." };
      yield { type: "response.completed", response: { output: item ? [item] : [], usage: { input_tokens: 10, output_tokens: 5 } } };
    })() }) };
}
async function collect(read: any, voice = false, onToolDiagnostic = vi.fn(), places?: any, meter?: any) {
  const events: any[] = [];
  for await (const e of new ResponsesChatProvider(places ?? { available: () => false, search: vi.fn() }).generate(
    [{ role: "user", text: "я трак-драйвер, а не массажист", status: "complete" }] as any,
    [], new AbortController().signal, undefined, undefined, voice,
    { language: "ru", personalHistory: { read }, onToolDiagnostic }, meter)) events.push(e);
  return events;
}
afterEach(() => { vi.unstubAllEnvs(); vi.restoreAllMocks(); vi.resetAllMocks(); });
describe("independent memory proposal budget ($0, mocked Responses only)", () => {
  it.each([false, true])("three reads do not remove the memory card, voice=%s", async voice => {
    vi.stubEnv("OPENAI_API_KEY", "fixture");
    mock.create.mockReturnValueOnce(response("read_user_profile"))
      .mockReturnValueOnce(response("list_user_memory"))
      .mockReturnValueOnce(response("list_profession_templates"))
      .mockReturnValueOnce(response("propose_memory_change", proposal)).mockReturnValueOnce(response());
    const read = vi.fn(async (name: string) => name === "propose_memory_change"
      ? { memoryAction: action } : { data: "synthetic saved data" });
    const trace: SavedToolDiagnostic[] = [];
    const events = await collect(read, voice, d => trace.push(d));
    expect(read.mock.calls.map(c => c[0])).toEqual([
      "read_user_profile", "list_user_memory", "list_profession_templates", "propose_memory_change"]);
    expect(names(3)).toEqual(["propose_call_plan", "propose_memory_change"]);
    expect(names(4)).not.toContain("propose_memory_change");
    expect(events.filter(e => e.memoryAction).map(e => e.memoryAction)).toEqual([action]);
    expect(events.some(e => e.action)).toBe(false);
    expect(trace).toContainEqual(expect.objectContaining({ phase: "availability", round: 4,
      historyReads: 3, historyAvailable: false, historyBlockedBy: ["read_limit"],
      memoryProposalAvailable: true, memoryProposalBlockedBy: [] }));
    expect(trace).toContainEqual(expect.objectContaining({ phase: "tool_selected", round: 4, tool: "propose_memory_change" }));
    for (const [body] of mock.create.mock.calls) {
      expect(body.model).toBe(CHAT_MODEL);
      expect(body.tools.map((t: any) => t.name)).not.toEqual(expect.arrayContaining(["save_memory", "start_call", "confirm_call"]));
    }
  });
  it.each([false, true])("a failed read does not disable a separately validated proposal, voice=%s", async voice => {
    vi.stubEnv("OPENAI_API_KEY", "fixture");
    mock.create.mockReturnValueOnce(response("list_user_memory"))
      .mockReturnValueOnce(response("propose_memory_change", proposal)).mockReturnValueOnce(response());
    const read = vi.fn().mockRejectedValueOnce(Error("PRIVATE_SQL_AND_USER_DATA"))
      .mockResolvedValueOnce({ memoryAction: action });
    const trace: SavedToolDiagnostic[] = [];
    expect((await collect(read, voice, d => trace.push(d))).some(e => e.memoryAction)).toBe(true);
    expect(names(1)).toEqual(["propose_call_plan", "propose_memory_change"]);
    expect(read).toHaveBeenCalledTimes(2);
    expect(trace).toContainEqual(expect.objectContaining({ phase: "tool_result", tool: "list_user_memory",
      outcome: "error", errorCode: "HISTORY_UNAVAILABLE" }));
    expect(JSON.stringify(trace)).not.toMatch(/PRIVATE_SQL|я трак|old-card/);
    expect(mock.create.mock.calls[1][0].input.find((x: any) => x.type === "function_call_output").output)
      .not.toContain("PRIVATE_SQL");
  });
  it("a failed proposal cannot retry itself or disable history reads; logs only safe codes", async () => {
    vi.stubEnv("OPENAI_API_KEY", "fixture");
    mock.create.mockReturnValueOnce(response("propose_memory_change", proposal))
      .mockReturnValueOnce(response("read_user_profile")).mockReturnValueOnce(response());
    const read = vi.fn().mockRejectedValueOnce(new ChatError("MEMORY_SOURCE_INVALID"))
      .mockResolvedValueOnce({ selfDescription: "synthetic" });
    const trace: SavedToolDiagnostic[] = [];
    expect((await collect(read, false, d => trace.push(d))).some(e => e.memoryAction)).toBe(false);
    expect(names(1)).toContain("read_user_profile"); expect(names(1)).not.toContain("propose_memory_change");
    expect(trace).toContainEqual(expect.objectContaining({ phase: "tool_result", tool: "propose_memory_change",
      outcome: "error", errorCode: "MEMORY_SOURCE_INVALID" }));
    expect(trace).toContainEqual(expect.objectContaining({ phase: "availability", round: 2,
      historyReads: 0, memoryProposals: 1, memoryProposalBlockedBy: ["proposal_limit"] }));
    expect(read).toHaveBeenCalledTimes(2);
  });
  it("rejects a second proposal even if the model sends an unoffered tool", async () => {
    vi.stubEnv("OPENAI_API_KEY", "fixture");
    mock.create.mockReturnValue(response("propose_memory_change", proposal));
    const read = vi.fn(async () => ({ memoryAction: action })), trace: SavedToolDiagnostic[] = [];
    await expect(collect(read, false, d => trace.push(d))).rejects.toThrow("INVALID_PLAN_PROPOSAL");
    expect(read).toHaveBeenCalledOnce();
    expect(trace).toContainEqual(expect.objectContaining({ phase: "tool_rejected", memoryProposalBlockedBy: ["proposal_limit"] }));
  });
  it("honors the writes kill switch both in offered tools and dispatch", async () => {
    vi.stubEnv("OPENAI_API_KEY", "fixture"); vi.stubEnv("CHAT_MEMORY_WRITES_ENABLED", "false");
    mock.create.mockReturnValueOnce(response("propose_memory_change", proposal));
    const read = vi.fn(), trace: SavedToolDiagnostic[] = [];
    await expect(collect(read, true, d => trace.push(d))).rejects.toThrow("INVALID_PLAN_PROPOSAL");
    expect(names(0)).not.toContain("propose_memory_change"); expect(names(0)).toContain("list_user_memory");
    expect(read).not.toHaveBeenCalled();
    expect(trace).toContainEqual(expect.objectContaining({ phase: "tool_rejected", memoryProposalBlockedBy: ["writes_disabled"] }));
  });
  it("keeps the existing seven-round ceiling and meters each round with three reads, two searches and one proposal", async () => {
    vi.stubEnv("OPENAI_API_KEY", "fixture");
    for (const name of ["read_user_profile", "list_user_memory", "list_profession_templates"])
      mock.create.mockReturnValueOnce(response(name));
    for (let n = 0; n < 2; n++) mock.create.mockReturnValueOnce(response("search_places", { query: "Walmart Dallas" }));
    mock.create.mockReturnValueOnce(response("propose_memory_change", proposal)).mockReturnValueOnce(response());
    const read = vi.fn(async (name: string) => name === "propose_memory_change" ? { memoryAction: action } : {});
    const meter = { reserve: vi.fn(async () => "fixture-reservation"), settle: vi.fn(async () => {}) };
    const places = { available: () => true, search: vi.fn(async () => ({ places: [] })) };
    expect((await collect(read, true, vi.fn(), places, meter)).some(e => e.complete)).toBe(true);
    expect(mock.create).toHaveBeenCalledTimes(7);
    expect(places.search).toHaveBeenCalledTimes(2);
    expect(read).toHaveBeenCalledTimes(4);
    expect(meter.reserve).toHaveBeenCalledTimes(7); expect(meter.settle).toHaveBeenCalledTimes(7);
  });
  it("records every blocking condition without coupling proposal to read failure", () => {
    expect(savedToolPolicy({ reader: false, writesEnabled: false, historyReads: 3,
      historyFailed: true, memoryProposals: 1, correctionUsed: true })).toEqual({
      historyAvailable: false, historyBlockedBy: ["reader_missing", "read_limit", "read_failed", "plan_correction"],
      memoryProposalAvailable: false, memoryProposalBlockedBy: ["reader_missing", "writes_disabled", "proposal_limit", "plan_correction"],
    });
  });
  it("redacts malformed arguments and unknown exception codes, including logs of unknown tool names", async () => {
    vi.stubEnv("OPENAI_API_KEY", "fixture");
    mock.create.mockReturnValueOnce(response("propose_memory_change", proposal)).mockReturnValueOnce(response());
    const read = vi.fn(async () => { throw new ChatError("PRIVATE_PHONE_OR_KEY"); });
    const trace: SavedToolDiagnostic[] = [];
    await collect(read, false, d => trace.push(d));
    expect(trace).toContainEqual(expect.objectContaining({ phase: "tool_result", errorCode: "MEMORY_PROPOSAL_UNAVAILABLE" }));
    expect(JSON.stringify(trace)).not.toContain("PRIVATE_PHONE_OR_KEY");
    mock.create.mockReset().mockReturnValueOnce(response("propose_memory_change", {}, '{"PRIVATE_BROKEN_ARGUMENT"'))
      .mockReturnValueOnce(response());
    const malformedRead = vi.fn();
    await collect(malformedRead, false, d => trace.push(d));
    expect(malformedRead).not.toHaveBeenCalled();
    expect(trace).toContainEqual(expect.objectContaining({ phase: "tool_result", errorCode: "INVALID_TOOL_ARGUMENTS" }));
    expect(JSON.stringify(trace)).not.toContain("PRIVATE_BROKEN_ARGUMENT");
    mock.create.mockReset().mockReturnValueOnce(response("PRIVATE_UNKNOWN_TOOL_NAME", { private: "PRIVATE_ARGUMENT" }));
    await expect(collect(vi.fn(), false, d => trace.push(d))).rejects.toThrow("INVALID_PLAN_PROPOSAL");
    expect(trace).toContainEqual(expect.objectContaining({ phase: "tool_selected", tool: "unknown_tool" }));
    expect(JSON.stringify(trace)).not.toMatch(/PRIVATE_UNKNOWN|PRIVATE_ARGUMENT/);
  });
  it("persists diagnostics alongside usage and the card, without replacing usage with invented zeroes", async () => {
    const diagnostic: SavedToolDiagnostic = { round: 4, phase: "availability", historyReads: 3,
      memoryProposalAvailable: true, memoryProposalBlockedBy: [] };
    const log = vi.spyOn(console, "info").mockImplementation(() => {});
    const save = vi.fn(async () => {});
    const repo: any = { claim: vi.fn(async () => true), save, personalHistory: vi.fn(),
      messages: vi.fn(async () => ({ messages: [{ id: "source", role: "user", sequence: 1, status: "complete", text: "private user phrase" }] })) };
    const generate = vi.fn(async function* (...args: any[]) {
      args[6].onToolDiagnostic(diagnostic);
      yield { memoryAction: action, text: "Карточка.", complete: true };
    });
    await (new ChatService(repo, { available: () => true, generate }, {} as any) as any)
      .run("owner", "conversation", "reply", 1, []);
    const evidence = (save.mock.calls.at(-1) as any)[5];
    expect(evidence.toolDiagnostics).toEqual([diagnostic]);
    expect(evidence.usage).toBeUndefined(); expect(evidence.memoryAction).toEqual(action);
    expect(JSON.stringify(log.mock.calls)).not.toContain("private user phrase");
    const query = vi.fn(async () => ({ rowCount: 1 }));
    await new ChatRepository({ query } as any).save("owner", "reply", "Карточка.", "complete", null,
      { ...evidence, usage: { input_tokens: 47, output_tokens: 12, rounds: [] } });
    const params: any[] = (query.mock.calls[0] as any)[1];
    const stored = JSON.parse(params.find(v => typeof v === "string" && v.includes('"toolDiagnostics"')));
    expect(stored).toMatchObject({ input_tokens: 47, output_tokens: 12, toolDiagnostics: [diagnostic], memoryAction: action });
  });
});
