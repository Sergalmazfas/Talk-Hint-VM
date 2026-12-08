import { afterEach, expect, it, vi } from "vitest";
import { EventEmitter } from "node:events";

const calls = vi.hoisted(() => ({ create: vi.fn() }));
vi.mock("openai", () => ({ default: class {
  responses = { create: calls.create };
} }));
import { generateAssistantFront, frontConversation, resolveConversationLanguage, FRONT_TOOLS } from "./front";
import { AssistantsRuntime, applySpreadsheetDispatchRule, formatAssistantFailure } from "./runtime";
import { AssistantStore } from "./store";
import { quoteModelRound } from "../chat/roundMeter";
import { AgataBridge } from "../chat/agata/bridge";
import { ChatService } from "../chat/service";
import type { Message } from "../chat/contracts";

afterEach(() => { vi.restoreAllMocks(); calls.create.mockReset(); });
const request = (text: string): Message[] => [{ id: "owner-turn", userId: "owner",
  conversationId: "conversation", sequence: 8, role: "user", text, status: "complete",
  clientRequestId: "fixture", attachmentIds: [], createdAt: new Date().toISOString() }];
const single = (name: string, args: object) => ({
  data: (async function* () {
    yield { type: "response.output_item.done", item: { type: "function_call", name, arguments: JSON.stringify(args) } };
    yield { type: "response.completed", response: { status: "completed", usage: { input_tokens: 25, output_tokens: 8 } } };
  })(), request_id: "req_fixture",
});
const scenarios = [
  ["Сверь сверку Grace с планом по топливу и милям.", "tables"],
  ["Ключ остался в кабине трака — где запасной и как доехать?", "maps"],
  ["Катя договорилась, подготовь Hint для моего разговора.", "hint_prep"],
  ["Сделай таблицу магазинов массажных столов: цены, отзывы, доставка.", "tables"],
  ["Прочитай confirmation от диспетчера: адрес, pickup number, ставка.", "documents"],
] as const;

it.each(["text", "agata"] as const)("routes all five approved requests through the SAME internal dispatcher on %s", async frontName => {
  const chosen: string[] = [];
  const runtime = new AssistantsRuntime({} as any);
  vi.spyOn(runtime.store, "authorized").mockResolvedValue(true);
  const dispatch = vi.spyOn(runtime, "dispatch").mockImplementation(async (_u, _c, _s, _r, v, seq) => {
    const text = v.context();
    const source = JSON.parse(text);
    const scenario = scenarios.find(([phrase]) => source.some((m: any) => m.text === phrase));
    if (!scenario || seq !== 8) throw Error("SOURCE_BINDING_LOST");
    chosen.push(scenario[1]);
    return "case-id";
  });
  for (const [phrase] of scenarios) {
    calls.create.mockReturnValueOnce({ withResponse: async () => single("dispatch_case", {}) });
    const front = await runtime.front("owner", "conversation",
      frontName === "agata" ? "retell-session" : "chat:conversation", "owner-reply", request(phrase));
    let result = "";
    for await (const e of generateAssistantFront("gpt-6-sol", request(phrase),
      new AbortController().signal, "ru", frontName === "agata", front)) result += e.text ?? "";
    expect(result).toMatch(/^(Да, смотрю\.|Секунду\.|Хорошо, проверяю\.)$/);
    expect(result).not.toContain("Результат появится в чате");
  }
  expect(chosen).toEqual(scenarios.map(([, helper]) => helper));
  expect(dispatch).toHaveBeenCalledTimes(5);
  for (const [body] of calls.create.mock.calls) expect(body.tools).toEqual(FRONT_TOOLS);
});

it("keeps model speech and task acceptance independent, with no implicit dial or Save", async () => {
  const control = { dispatch: vi.fn(async () => ({ caseId: "case" })), status: vi.fn() };
  calls.create.mockReturnValue({ withResponse: async () => ({
    data: (async function* () {
      yield { type: "response.output_text.delta", delta: "Продолжим разговор." };
      yield { type: "response.output_item.done", item: { type: "function_call", name: "dispatch_case", arguments: "{}" } };
      yield { type: "response.completed", response: { status: "completed" } };
    })(), request_id: "req_fixture",
  }) });
  const words: string[] = [];
  for await (const e of generateAssistantFront("gpt-6-sol", request("Дело и разговор"),
    new AbortController().signal, "ru", true, control)) if (e.text) words.push(e.text);
  expect(words).toEqual(["Продолжим разговор."]);
  expect(words.join(" ")).not.toContain("Результат появится в чате");
  expect(control.dispatch).toHaveBeenCalledOnce();
});
it("resolves conversation language from owner speech even when UI language is en", () => {
  expect(resolveConversationLanguage(request("Сверь эти два файла Grace"), "en")).toBe("ru");
  expect(resolveConversationLanguage(request("Compare these two Grace files"), "ru")).toBe("en");
  expect(resolveConversationLanguage(request("¿Puedes comparar estos archivos?"), "en")).toBe("es");
  expect(resolveConversationLanguage([{ ...request("")[0], attachmentIds: ["att-1"] }], "ru")).toBe("ru");
});

it("keeps attachment-only user messages in frontConversation so dispatcher never falls back to stale Mint history", () => {
  const history: Message[] = [
    { ...request("Подготовь звонок в Mint")[0], sequence: 1 },
    { ...request("")[0], id: "att-msg", sequence: 2, attachmentIds: ["a1"] },
  ];
  const parsed = JSON.parse(frontConversation(history));
  expect(parsed).toHaveLength(2);
  expect(parsed[1].text).toContain("Вложение");
});

it("routes xlsx/xls/csv and reconcile/calculate requests to tables, never hint_prep or documents", () => {
  const xlsx = [{ id: "a1", name: "Grace_v71.xlsx", mimeType: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet" }];
  expect(applySpreadsheetDispatchRule(
    { operation: "dispatch_case", assistant: "hint_prep", historyQuery: "Mint" },
    { text: "", attachmentIds: ["a1"] },
    xlsx,
  ).assistant).toBe("tables");
  expect(applySpreadsheetDispatchRule(
    { operation: "dispatch_case", assistant: "documents", historyQuery: "" },
    { text: "Я тебе Excel-файл отправил, ты его видишь?", attachmentIds: [] },
    xlsx,
  ).assistant).toBe("tables");
  expect(applySpreadsheetDispatchRule(
    { operation: "dispatch_case", assistant: "documents", historyQuery: "" },
    { text: "Сверь два файла и посчитай разницу", attachmentIds: [] },
    xlsx,
  ).assistant).toBe("tables");
  const pdf = [{ id: "p1", name: "confirmation.pdf", mimeType: "application/pdf" }];
  expect(applySpreadsheetDispatchRule(
    { operation: "dispatch_case", assistant: "documents", historyQuery: "" },
    { text: "Прочитай confirmation.pdf", attachmentIds: ["p1"] },
    pdf,
  ).assistant).toBe("documents");
});

it("formats assistant failures in clear Russian without raw internal codes", () => {
  expect(formatAssistantFailure("documents", "DOCUMENT_TEXT_LIMIT")).toContain("Таблицы");
  expect(formatAssistantFailure("documents", "DOCUMENT_TEXT_LIMIT")).not.toContain("DOCUMENT_TEXT_LIMIT");
  expect(formatAssistantFailure("hint_prep", "ASSISTANT_FAILED")).toContain("Не удалось подготовить карточку звонка");
});

it("normal conversation stays conversation; does not dispatch, dial or invent helper results", async () => {
  const front = { dispatch: vi.fn(), status: vi.fn() };
  calls.create.mockReturnValue({ withResponse: async () => ({
    data: (async function* () {
      yield { type: "response.output_text.delta", delta: "Здравствуйте." };
      yield { type: "response.completed", response: { status: "completed" } };
    })(), request_id: "req_fixture",
  }) });
  const result: string[] = [];
  for await (const event of generateAssistantFront("gpt-6-sol", request("Как дела?"),
    new AbortController().signal, "ru", true, front)) if (event.text) result.push(event.text);
  expect(result).toEqual(["Здравствуйте."]);
  expect(front.dispatch).not.toHaveBeenCalled();
});
it("rejects unauthorized or malformed tool calls without executing anything", async () => {
  const control = { dispatch: vi.fn(), status: vi.fn() };
  calls.create.mockReturnValueOnce({ withResponse: async () => single("dispatch_case", { userId: "other" }) });
  await expect((async () => { for await (const _e of generateAssistantFront("gpt-6-sol", request("x"),
    new AbortController().signal, "en", false, control)) { /* consume */ } })()).rejects.toThrow("ASSISTANT_FRONT_TOOL_REJECTED");
  expect(control.dispatch).not.toHaveBeenCalled();
  const pool = { query: vi.fn().mockResolvedValue({ rows: [] }) };
  const runtime = new AssistantsRuntime(pool as any);
  await expect(runtime.front("other", "conversation", "chat:conversation", "reply", request("x")))
    .rejects.toThrow("ASSISTANTS_OWNER_ONLY");
});
it("never launches a case from a tool event when the provider response is incomplete", async () => {
  const front = { dispatch: vi.fn(), status: vi.fn() };
  calls.create.mockReturnValueOnce({ withResponse: async () => ({
    data: (async function* () {
      yield { type: "response.output_item.done", item: { type: "function_call",
        name: "dispatch_case", arguments: "{}" } };
      yield { type: "response.incomplete", response: { status: "incomplete" } };
    })(), request_id: "req_fixture",
  }) });
  await expect((async () => { for await (const _e of generateAssistantFront("gpt-6-sol", request("x"),
    new AbortController().signal, "en", false, front)) { /* consume */ } })())
    .rejects.toThrow("ASSISTANT_FRONT_INCOMPLETE");
  expect(front.dispatch).not.toHaveBeenCalled();
});
it("limits model-facing context to the chosen turn, not later requests", () => {
  const rows = [...request("read confirmation"), { ...request("another request"), sequence: 9 }];
  expect(JSON.parse(frontConversation(rows.filter(m => m.sequence <= 8)))).toHaveLength(1);
  const veryLong = request("x".repeat(25_000));
  expect(frontConversation(veryLong).length).toBeLessThanOrEqual(12_000);
});
it("uses the existing case ledger for text, real voice session ledger for Agata and HintFox", async () => {
  const query = vi.fn().mockResolvedValue({ rowCount: 1, rows: [{ evidence: { modelRounds: {} } }] });
  const store = new AssistantStore({ query } as any);
  const quote = quoteModelRound({ model: "gpt-6-sol", max_output_tokens: 6000,
    input: [{ role: "user", content: "fixture" }] });
  for (const session of ["chat:conversation", "retell-session", "hintfox-session"]) {
    query.mockClear();
    const task = { id: "case", user: "owner", conversation: "conversation", session, generation: 1 } as any;
    const meter = store.meter(task), id = await meter.reserve(quote);
    expect(id).toBeTruthy();
    const sql = query.mock.calls[0][0] as string;
    expect(sql).toContain(session.startsWith("chat:") ? "UPDATE chat_messages SET usage=jsonb_set" :
      "UPDATE chat_agata_sessions SET evidence=jsonb_set");
    expect(sql).toContain("conversation_id=$5");
    expect(query.mock.calls[0][1][0]).toBe(session.startsWith("chat:") ? "case" : session);
  }
});
it.each(["text", "agata"] as const)("ChatService %s routes into the shared front, not legacy tools", async persona => {
  const origin = request("Подготовь Hint и номер");
  const reply = { ...origin[0], id: "reply", role: "assistant" as const, status: "queued" as const, sequence: 9 };
  const repo = { accept: vi.fn(async () => ({ created: true, reply, message: origin[0] })),
    claim: vi.fn(async () => true), messages: vi.fn(async () => ({ messages: origin })),
    save: vi.fn(async () => {}), professionCard: vi.fn(async () => null) };
  let context: any;
  const provider = { available: () => true, generate: vi.fn(async function* (
    _messages: unknown, _attachments: unknown, _signal: unknown, _context: unknown,
    _review: unknown, _voice: unknown, intake: any,
  ) { context = intake; yield { text: "Занимаюсь" }; yield { complete: true }; }) };
  const service = new ChatService(repo as any, provider as any);
  const front = { dispatch: vi.fn(), status: vi.fn() };
  service.assistants = { front: vi.fn(async () => front) } as any;
  const voice = persona === "agata";
  await service.send("owner", "conversation", { clientRequestId: "fixture",
    text: origin[0].text, language: "ru", mode: voice ? "voice" : "text",
    attachmentIds: [] }, true, true, undefined, false, voice ? "retell-session" : undefined);
  for (let n = 0; n < 100 && !repo.save.mock.calls.some((args: any) => args[3] === "complete"); n++)
    await new Promise(resolve => setTimeout(resolve, 1));
  expect(service.assistants.front).toHaveBeenCalledWith("owner", "conversation",
    voice ? "retell-session" : "chat:conversation", "reply", origin);
  expect(context.assistantFront).toBe(front);
  expect(provider.generate).toHaveBeenCalledOnce();
  expect(repo.save).toHaveBeenCalledWith("owner", "reply", "Занимаюсь", "complete", null,
    expect.objectContaining({ model: "gpt-6-sol" }));
});

it("speaks completed work ONLY on a Retell-requested turn and never claims playback ACK", async () => {
  const socket = Object.assign(new EventEmitter(), { readyState: 1, send: vi.fn() });
  const result: any = { task: { id: "case", user: "owner", conversation: "conversation",
    session: "retell-session", generation: 1, state: "ready", assistant: "hint_prep" },
    action: { plan: { executor: "hint" } }, text: "Ready" };
  const assistantStore = { authorized: vi.fn(async () => true),
    delivery: vi.fn(async () => result), get: vi.fn(async () => result.task), sentUnverified: vi.fn() };
  const chat = { assistants: { store: assistantStore } };
  const store = { own: vi.fn(async () => ({ evidence: { joined: true } })) };
  const bridge = new AgataBridge(socket as any, { user_id: "owner", conversation_id: "conversation",
    id: "retell-session", max_seconds: 180, created_at: new Date().toISOString(), evidence: {} },
  chat as any, store as any, {} as any);
  await bridge.deliverAssistant(7, true);
  expect(socket.send).toHaveBeenCalledWith(expect.stringContaining('"response_type":"response","response_id":7'));
  expect(socket.send).toHaveBeenCalledWith(expect.stringContaining('"response_type":"metadata"'));
  expect(socket.send).not.toHaveBeenCalledWith(expect.stringContaining('"agent_interrupt"'));
  expect(assistantStore.sentUnverified).toHaveBeenCalledOnce();
  expect(JSON.stringify(socket.send.mock.calls)).toContain("кнопкой");
  expect(JSON.stringify(socket.send.mock.calls)).not.toContain('"end_call"');
  // Do not call start/finish: this is a synthetic Retell protocol frame, no actual provider.
  clearTimeout((bridge as any).idle); clearTimeout((bridge as any).deadline);
});

it("keeps conversation language from Russian turns when latest message is only an English filename", () => {
  const history: Message[] = [
    { ...request("Посмотри этот файл")[0], sequence: 1 },
    { ...request("Grace_v71.xlsx")[0], id: "file-only", sequence: 2, attachmentIds: ["a1"] },
  ];
  expect(resolveConversationLanguage(history, "en")).toBe("ru");
});

it("does not misroute a new PDF attachment to tables when an older xlsx is in history", () => {
  const meta = [
    { id: "old-x", name: "Grace_v71.xlsx", mimeType: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet" },
    { id: "new-p", name: "confirmation.pdf", mimeType: "application/pdf" },
  ];
  const decision = applySpreadsheetDispatchRule(
    { operation: "dispatch_case", assistant: "documents", historyQuery: "" },
    { text: "Прочитай этот pdf", attachmentIds: ["new-p"] },
    meta,
  );
  expect(decision.assistant).toBe("documents");
});

it("passes reasoning: none in fast front routing and maps OpenAI 400 codes to clear Russian reasons", async () => {
  const front = { dispatch: vi.fn(), status: vi.fn() };
  calls.create.mockReturnValueOnce({ withResponse: async () => ({
    data: (async function* () {
      yield { type: "response.output_text.delta", delta: "Слушаю." };
      yield { type: "response.completed", response: { status: "completed" } };
    })(), request_id: "req_fast",
  }) });
  for await (const _e of generateAssistantFront("gpt-6-sol", request("Привет"),
    new AbortController().signal, "ru", true, front)) { /* consume */ }
  expect(calls.create.mock.calls[0][0].reasoning).toEqual({ effort: "none" });
  expect(formatAssistantFailure("hint_prep", "MODEL_HTTP_400")).toContain("HTTP 400");
  expect(formatAssistantFailure("tables", "PYTHON_OUTPUT_FILES_REQUIRED")).toContain("итоговый файл");
});

it("AgataBridge streams directly from ChatService.subscribeVoice without polling repo.one", async () => {
  const socket = Object.assign(new EventEmitter(), { readyState: 1, send: vi.fn() });
  const origin = request("Привет Агата");
  const reply = { ...origin[0], id: "reply-stream", role: "assistant" as const, status: "queued" as const, sequence: 9 };
  const repo = {
    accept: vi.fn(async () => ({ created: true, reply, message: origin[0] })),
    claim: vi.fn(async () => true),
    messages: vi.fn(async () => ({ messages: origin })),
    save: vi.fn(async () => {}),
    one: vi.fn(async () => { throw Error("SHOULD_NOT_POLL_DB"); }),
    professionCard: vi.fn(async () => null),
  };
  const provider = {
    available: () => true,
    generate: vi.fn(async function* () {
      yield { text: "Привет! " };
      yield { text: "Слушаю тебя." };
      yield { complete: true };
    }),
  };
  const chat = new ChatService(repo as any, provider as any);
  const store = {
    own: vi.fn(async () => ({ evidence: { joined: true } })),
    evidence: vi.fn(async () => {}),
    modelMeter: vi.fn(() => undefined),
  };
  const bridge = new AgataBridge(socket as any, {
    user_id: "owner", conversation_id: "conversation", id: "retell-stream",
    max_seconds: 180, created_at: new Date().toISOString(), evidence: { language: "ru", joined: true },
  }, chat as any, store as any, {} as any);
  await bridge.event({ interaction_type: "response_required", response_id: 1,
    transcript: [{ role: "user", content: "Привет Агата" }] });
  for (let i = 0; i < 100 && !socket.send.mock.calls.some(c => String(c[0]).includes('"content_complete":true')); i++)
    await new Promise(r => setTimeout(r, 5));
  const frames = socket.send.mock.calls.map(c => JSON.parse(String(c[0])));
  expect(frames.filter(f => f.response_type === "response").map(f => f.content).join("")).toBe("Привет! Слушаю тебя.");
  expect(repo.one).not.toHaveBeenCalled();
  clearTimeout((bridge as any).idle); clearTimeout((bridge as any).deadline);
});
