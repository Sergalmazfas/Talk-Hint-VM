import { afterEach, describe, expect, it, vi } from "vitest";
import { createServer, type Server } from "node:http";
import { once } from "node:events";
import type { Duplex } from "node:stream";
import WebSocket from "ws";
import { AgataRuntime, configureAgataLoader, upgradeAgata } from "./runtime";
import { digest } from "./policy";
import { RetellApiError } from "../../secretaryLab/retellApi";
import { AgataWsTrace, maskedAgataPath, safeAgataFailure } from "./wsTrace";
import { agataRetryNotice } from "./instructions";

const clients: WebSocket[] = [], servers: Server[] = [];
const transports: Duplex[] = [];
let output: any[] = [];
const tick = () => new Promise(resolve => setImmediate(resolve));
const closed = (ws: WebSocket) => new Promise<any[]>(resolve => ws.once("close", (...args) => resolve(args)));
async function until(test: () => boolean) {
  for (let i = 0; i < 150; i++) { if (test()) return; await new Promise(r => setTimeout(r, 5)); }
  throw Error("Offline websocket expectation timed out");
}
afterEach(async () => {
  const drained = transports.splice(0).map(s => s.closed ? Promise.resolve() :
    new Promise<void>(resolve => s.once("close", () => setImmediate(resolve))));
  for (const c of clients.splice(0)) if (c.readyState !== WebSocket.CLOSED) c.terminate();
  await Promise.all(drained); await tick();
  for (const s of servers.splice(0)) await new Promise<void>(r => s.close(() => r()));
  vi.restoreAllMocks();
});
async function fixture() {
  output = [];
  vi.spyOn(console, "info").mockImplementation((...args) => {
    if (args[0] === "[AgataWS]") output.push(JSON.parse(String(args[1])));
  });
  const ticket = "t".repeat(43);
  const row: any = { id: "offline-session", user_id: "owner", conversation_id: "conversation",
    call_id: "call_offline", agent_id: "agent_agata", state: "active",
    created_at: new Date(), max_seconds: 60, evidence: { joined: false } };
  const db = { query: vi.fn(async () => ({ rows: [{ ok: true }] })), release: vi.fn() };
  const pool: any = { connect: vi.fn(async () => db),
    query: vi.fn(async (_sql, params) => ({ rows: params?.[0] === digest(ticket) ? [row] : [] })) };
  const call = { call_id: row.call_id, agent_id: row.agent_id, call_type: "web_call" };
  const provider: any = { get: vi.fn(async () => call), stop: vi.fn(async () => {}) };
  const chat: any = { send: vi.fn(), cancelVoice: vi.fn() };
  const runtime = new AgataRuntime(pool, chat, provider);
  vi.spyOn(runtime.store, "own").mockImplementation(async () => row);
  vi.spyOn(runtime.store, "evidence").mockImplementation(async (_id, patch) => { Object.assign(row.evidence, patch); });
  vi.spyOn(runtime.store, "settle").mockResolvedValue(true);
  vi.spyOn(runtime.store, "unknown").mockResolvedValue();
  vi.spyOn(runtime, "status").mockResolvedValue({ state: "ended" } as any);
  configureAgataLoader(async () => runtime);
  const server = createServer(); servers.push(server);
  server.on("upgrade", (req, socket, head) => { transports.push(socket); void upgradeAgata(req, socket, head); });
  server.listen(0, "127.0.0.1"); await once(server, "listening");
  const address = server.address() as { port: number };
  const open = (path = `/chat-agata-engine/${ticket}/${row.call_id}`) => {
    const ws = new WebSocket(`ws://127.0.0.1:${address.port}${path}`); clients.push(ws);
    const messages: any[] = [];
    ws.on("message", data => messages.push(JSON.parse(data.toString())));
    ws.on("error", () => {}); // rejected upgrades are expected in negative cases
    return { ws, messages };
  };
  return { ticket, row, call, runtime, provider, chat, open };
}
async function roundFixture() {
  const f = await fixture();
  f.row.evidence.joined = true; f.row.evidence.language = "ru";
  const replies = new Map<string, any>();
  f.chat.send.mockImplementation(async (_user: string, _conversation: string, input: any) => {
    const id = `reply-${replies.size + 1}`;
    replies.set(id, { id, text: "", status: "generating" });
    return { message: { id: `user-${replies.size}` }, reply: { id }, input };
  });
  f.chat.cancelVoice.mockImplementation(async (_user: string, _conversation: string, id: string) => {
    const reply = replies.get(id);
    if (reply?.status === "generating") Object.assign(reply, { status: "interrupted", errorCode: "GENERATION_INTERRUPTED" });
  });
  f.chat.repo = { one: vi.fn(async (_user, _conversation, id) => replies.get(id)),
    supersedeAgataTurn: vi.fn(async () => {}) };
  vi.spyOn(f.runtime.store, "played").mockResolvedValue();
  const opened = f.open();
  await until(() => opened.messages.length === 2);
  const turn = (id: number, text: string, extra: any = {}) => opened.ws.send(JSON.stringify({
    interaction_type: "response_required", response_id: id,
    transcript: [{ role: "user", content: text }], ...extra,
  }));
  return { ...f, ...opened, replies, turn };
}
describe("Agata WS trace and handshake: real local sockets, no provider/model calls", () => {
  it("replaces an interrupted fragment with the FULL cards question without replaying its farewell", async () => {
    const f = await roundFixture();
    f.turn(21, "Хорошо, я к тебе вернусь тогда сначала.");
    await until(() => f.replies.size === 1);
    Object.assign(f.replies.get("reply-1"), { status: "complete", text: "Возвращайся, когда будешь готов." });
    await until(() => f.messages.some(m => m.content?.includes("Возвращайся")));
    const full = "Хорошо, я к тебе вернусь тогда. Сначала заполним карточки. Можешь сейчас?";
    f.turn(22, full);
    await until(() => f.replies.size === 2);
    expect(f.chat.send.mock.calls[1][2].text).toBe(full);
    Object.assign(f.replies.get("reply-2"), { status: "complete", text: "Да, предложу изменение карточки." });
    await until(() => f.messages.some(m => m.content?.includes("предложу")));
    expect(f.messages.filter(m => m.content?.includes("Возвращайся"))).toHaveLength(1);
    expect(f.chat.repo.supersedeAgataTurn).toHaveBeenCalledTimes(1);
    expect(f.provider.stop).not.toHaveBeenCalled();
    expect(f.messages.some(m => m.end_call)).toBe(false);
  });
  it("ignores a repeated response id before it can cancel or invalidate the current reply", async () => {
    const f = await roundFixture();
    f.turn(1, "Заполним карточки");
    await until(() => f.replies.size === 1);
    const cancellations = f.chat.cancelVoice.mock.calls.length;
    f.turn(1, "Заполним карточки", { turntaking: "user_turn" });
    f.ws.send(JSON.stringify({ interaction_type: "ping_pong", timestamp: 99 }));
    await until(() => f.messages.some(m => m.timestamp === 99));
    expect(f.chat.cancelVoice).toHaveBeenCalledTimes(cancellations);
    expect(f.chat.send).toHaveBeenCalledTimes(1);
    Object.assign(f.replies.get("reply-1"), { status: "complete", text: "Продолжаем." });
    await until(() => f.messages.some(m => m.content === "Продолжаем."));
  });
  it("moves an active duplicate to the latest response id without replaying already queued text", async () => {
    const f = await roundFixture();
    f.turn(1, "Продолжим");
    await until(() => f.replies.size === 1);
    f.replies.get("reply-1").text = "Первая фраза.";
    await until(() => f.messages.some(m => m.content === "Первая фраза."));
    f.turn(2, "Продолжим", { turntaking: "user_turn" });
    await until(() => output.some(e => e.event === "turn_replay_suppressed" && e.active));
    Object.assign(f.replies.get("reply-1"), { status: "complete", text: "Первая фраза. Вторая." });
    await until(() => f.messages.some(m => m.response_id === 2 && m.content === " Вторая."));
    expect(f.messages.filter(m => m.content === "Первая фраза.")).toHaveLength(1);
    expect(f.chat.send).toHaveBeenCalledTimes(1);
  });
  it("survives an ordinary interruption and continues on the revised turn", async () => {
    const f = await roundFixture();
    f.turn(1, "Начало");
    await until(() => f.replies.size === 1);
    f.ws.send(JSON.stringify({ interaction_type: "update_only", turntaking: "user_turn",
      transcript: [{ role: "user", content: "Начало и продолжение" }] }));
    await until(() => f.replies.get("reply-1").status === "interrupted");
    f.turn(2, "Начало и продолжение");
    await until(() => f.replies.size === 2);
    Object.assign(f.replies.get("reply-2"), { status: "complete", text: "Ответ на всю фразу." });
    await until(() => f.messages.some(m => m.content === "Ответ на всю фразу."));
    expect(f.provider.stop).not.toHaveBeenCalled();
  });
  it("does not complete an active new answer when an OLD revision is replayed with a new id", async () => {
    const f = await roundFixture();
    f.turn(1, "Первая версия");
    await until(() => f.replies.size === 1);
    Object.assign(f.replies.get("reply-1"), { status: "complete", text: "Старый ответ." });
    await until(() => f.messages.some(m => m.response_id === 1 && m.content_complete));
    f.turn(2, "Первая версия с продолжением");
    await until(() => f.replies.size === 2);
    f.turn(3, "Первая версия");
    await until(() => output.some(e => e.event === "turn_replay_suppressed" && e.responseId === 3));
    expect(f.messages.some(m => m.response_id === 3 && m.content_complete)).toBe(false);
    Object.assign(f.replies.get("reply-2"), { status: "complete", text: "Ответ на полную фразу." });
    await until(() => f.messages.some(m => m.response_id === 3 && m.content === "Ответ на полную фразу."));
    expect(f.chat.send).toHaveBeenCalledTimes(2);
    expect(f.messages.filter(m => m.content === "Старый ответ.")).toHaveLength(1);
  });
  it("keeps the socket after an unexpected round error, gives ONE short notice, accepts a new user turn", async () => {
    const f = await roundFixture();
    f.chat.send.mockRejectedValueOnce(new Error("PRIVATE SQL / token=PRIVATE_ACCESS"));
    f.turn(1, "Первый вопрос");
    await until(() => f.messages.some(m => m.content === agataRetryNotice("ru")));
    f.turn(2, "Второй вопрос");
    await until(() => f.replies.size === 1);
    Object.assign(f.replies.get("reply-1"), { status: "complete", text: "Теперь отвечаю." });
    await until(() => f.messages.some(m => m.content === "Теперь отвечаю."));
    expect(f.messages.filter(m => m.content === agataRetryNotice("ru"))).toHaveLength(1);
    expect(f.provider.stop).not.toHaveBeenCalled();
    expect(JSON.stringify(output)).not.toMatch(/PRIVATE SQL|PRIVATE_ACCESS/);
    expect(output).toContainEqual(expect.objectContaining({ event: "failure", stage: "chat_response", responseId: 1 }));
  });
  it("does not replay the last or an older revision after reconnect with a new response id", async () => {
    const f = await roundFixture();
    f.turn(1, "Карточки");
    await until(() => f.replies.size === 1);
    Object.assign(f.replies.get("reply-1"), { status: "complete", text: "Один раз." });
    await until(() => f.messages.some(m => m.content === "Один раз."));
    f.turn(2, "Карточки пользователя");
    await until(() => f.replies.size === 2);
    Object.assign(f.replies.get("reply-2"), { status: "complete", text: "Полный ответ." });
    await until(() => f.messages.some(m => m.content === "Полный ответ."));
    f.ws.close(1000); await once(f.ws, "close");
    await until(() => f.row.evidence.orbState === "reconnecting");
    // Older sessions lack a playback cursor. Never attach the entire past
    // transcript to their last reply after reconnect.
    delete f.row.evidence.replyTranscriptStart;
    vi.mocked(f.runtime.store.played).mockClear();
    const next = f.open();
    await until(() => next.messages.length === 2);
    next.ws.send(JSON.stringify({ interaction_type: "update_only", transcript: [
      { role: "user", content: "Карточки" }, { role: "agent", content: "Старый ответ" },
      { role: "user", content: "Карточки пользователя" },
    ] }));
    for (const [id, text] of [[20, "Карточки"], [21, "Карточки пользователя"]] as const)
      next.ws.send(JSON.stringify({ interaction_type: "response_required", response_id: id,
        transcript: [{ role: "user", content: text }] }));
    await until(() => next.messages.some(m => m.response_id === 21));
    expect(f.chat.send).toHaveBeenCalledTimes(2);
    expect(next.messages.some(m => m.content)).toBe(false);
    expect(f.runtime.store.played).not.toHaveBeenCalled();
  });
  it("speaks a structured plan readback once, not the goal prefix plus the same readback", async () => {
    const f = await roundFixture();
    f.turn(1, "Подготовь план");
    await until(() => f.replies.size === 1);
    const prefix = "Позвонить в поддержку.\n", readback = "Куда: поддержка. Цель: позвонить в поддержку.";
    Object.assign(f.replies.get("reply-1"), { status: "complete", text: prefix + readback,
      action: { planHash: "hash", voiceReadback: { offset: prefix.length, length: readback.length } } });
    await until(() => f.messages.some(m => m.content === readback));
    expect(f.messages.some(m => m.content === prefix + readback)).toBe(false);
  });
  it("logs safe stack locations only, never an exception message or arbitrary stack payload", () => {
    const error = new Error("PRIVATE SPEECH token=PRIVATE_ACCESS");
    error.stack = "Error: PRIVATE SPEECH\n at run (/home/private/server/chat/agata/bridge.ts:100:2)\n PRIVATE_ACCESS";
    expect(safeAgataFailure(error)).toEqual({ code: "AGATA_ROUND_FAILED", errorClass: "Error",
      stack: [{ file: "bridge.ts", line: 100, column: 2 }] });
  });
  it.each(["GENERATION_INTERRUPTED", "MODEL_REQUEST_FAILED", "UNEXPECTED_ROUND_ERROR", null])(
    "keeps the authenticated session after terminal reply %s without replaying failed text", async code => {
      const f = await roundFixture();
      f.turn(1, "Вопрос");
      await until(() => f.replies.size === 1);
      Object.assign(f.replies.get("reply-1"), { status: "failed", text: "Не озвучивать", errorCode: code });
      await until(() => f.messages.some(m => m.response_id === 1 && m.content_complete));
      expect(f.messages.some(m => m.content === "Не озвучивать")).toBe(false);
      expect(f.messages.some(m => m.end_call)).toBe(false);
      expect(f.provider.stop).not.toHaveBeenCalled();
      f.turn(2, "Полный новый вопрос");
      await until(() => f.replies.size === 2);
    });
  it("records the primary failure and response id BEFORE stop cleanup, even when cleanup fails", async () => {
    const f = await roundFixture();
    f.turn(7, "Вопрос");
    await until(() => f.replies.size === 1);
    f.provider.stop.mockImplementation(async () => {
      expect(f.row.evidence.closeIntent).toMatchObject({
        reason: "protocol_or_storage_error", stage: "control_event", responseId: 7,
        failure: { errorClass: "SyntaxError" },
      });
      expect(output.some(e => e.event === "finish" && e.reason === "protocol_or_storage_error")).toBe(true);
      throw new Error("PRIVATE CLEANUP");
    });
    f.ws.send("PRIVATE BAD JSON");
    await once(f.ws, "close");
    expect(f.row.evidence.closeIntent.reason).toBe("protocol_or_storage_error");
    expect(output).toContainEqual(expect.objectContaining({ event: "close_requested", code: 1011 }));
    expect(JSON.stringify(output)).not.toMatch(/PRIVATE CLEANUP|PRIVATE BAD JSON/);
  });
  it("sends config and response 0 and answers ping BEFORE native joined: no handshake deadlock", async () => {
    const f = await fixture(), { ws, messages } = f.open();
    await until(() => messages.length === 2);
    expect(f.row.evidence.joined).toBe(false);
    expect(messages).toEqual([
      { response_type: "config", config: { auto_reconnect: true, call_details: true } },
      { response_type: "response", response_id: 0, content: "", content_complete: true },
    ]);
    ws.send(JSON.stringify({ interaction_type: "ping_pong", timestamp: 17 }));
    await until(() => messages.length === 3);
    expect(messages[2]).toEqual({ response_type: "ping_pong", timestamp: 17 });
    ws.send(JSON.stringify({ interaction_type: "response_required", response_id: 1,
      transcript: [{ role: "user", content: "PRIVATE SPEECH" }] }));
    await until(() => messages.length === 4);
    expect(messages[3]).toMatchObject({ response_id: 1, content: "", content_complete: true });
    expect(f.chat.send).not.toHaveBeenCalled();
    expect(output.some(e => e.event === "response_deferred" && e.reason === "native_not_joined")).toBe(true);
    expect(JSON.stringify(output)).not.toContain("PRIVATE SPEECH");
  });
  it("logs the actual masked path and every admission check, never the ticket", async () => {
    const f = await fixture(), { messages } = f.open();
    await until(() => messages.length === 2);
    for (const check of ["route", "loader", "ticket_format", "call_id_format", "ticket_lookup",
      "call_id_binding", "session_lock", "provider_call_id", "agent_id", "web_call", "metadata_binding"])
      expect(output).toContainEqual(expect.objectContaining({ event: "check", check, passed: true }));
    expect(output).toContainEqual(expect.objectContaining({ event: "upgrade_requested",
      path: "/chat-agata-engine/[REDACTED]/call_offline", ticketCharacters: 43, ticketTemplateUnexpanded: false }));
    expect(JSON.stringify(output)).not.toContain(f.ticket);
    expect(output.filter(e => e.event === "first_outbound").map(e => e.responseType)).toEqual(["config","response"]);
  });
  it("logs an unexpanded template and rejects the upgrade without trying admission", async () => {
    const f = await fixture(), { ws } = f.open("/chat-agata-engine/%7B%7Bagata_ticket%7D%7D/call_offline");
    await closed(ws);
    expect(output).toContainEqual(expect.objectContaining({ event: "upgrade_requested", ticketTemplateUnexpanded: true }));
    expect(output).toContainEqual(expect.objectContaining({ event: "check", check: "route", passed: false }));
    expect(f.provider.get).not.toHaveBeenCalled();
  });
  it("rejects an unknown ticket without sending config or allowing a model", async () => {
    const f = await fixture(), { ws, messages } = f.open(`/chat-agata-engine/${"x".repeat(43)}/call_offline`);
    const [code] = await once(ws, "close");
    expect(code).toBe(1008); expect(messages).toEqual([]);
    expect(output).toContainEqual(expect.objectContaining({ event: "check", check: "ticket_lookup", passed: false }));
    expect(f.provider.get).not.toHaveBeenCalled(); expect(f.chat.send).not.toHaveBeenCalled();
  });
  it("logs all provider scope failures instead of only the first", async () => {
    const f = await fixture();
    f.provider.get.mockResolvedValue({ call_id: "call_wrong", agent_id: "agent_wrong", call_type: "phone_call",
      metadata: { talkhint_agata_session: "wrong" } });
    const { ws, messages } = f.open();
    const [code] = await once(ws, "close");
    expect(code).toBe(1008); expect(messages).toEqual([]);
    for (const check of ["provider_call_id","agent_id","web_call","metadata_binding"])
      expect(output).toContainEqual(expect.objectContaining({ event: "check", check, passed: false }));
    expect(f.chat.send).not.toHaveBeenCalled();
  });
  it("captures the first incoming frame before async admission, without credentials or transcript", async () => {
    const f = await fixture();
    let resume!: (value: unknown) => void;
    f.provider.get.mockImplementation(() => new Promise(resolve => { resume = resolve; }));
    const { ws, messages } = f.open();
    await once(ws, "open");
    ws.send(JSON.stringify({ interaction_type: "call_details", call: { ...f.call,
      access_token: "PRIVATE_ACCESS", metadata: { ticket: f.ticket }, transcript: "PRIVATE SPEECH" } }));
    await until(() => output.some(e => e.event === "first_inbound") && !!resume);
    expect(output).toContainEqual(expect.objectContaining({ event: "first_inbound", interactionType: "call_details",
      agentId: "agent_agata", callType: "web_call" }));
    expect(JSON.stringify(output)).not.toMatch(/PRIVATE_ACCESS|PRIVATE SPEECH/);
    expect(JSON.stringify(output)).not.toContain(f.ticket);
    resume(f.call); await until(() => messages.length === 2);
  });
  it("normal native stop sends close 1000 even if provider stop fails: never an empty-code 1005", async () => {
    const f = await fixture(), { ws, messages } = f.open();
    await until(() => messages.length === 2);
    f.provider.stop.mockRejectedValue(new RetellApiError(400, "PRIVATE BODY", "stop_call", "invalid_request"));
    const closed = once(ws, "close");
    await f.runtime.stop("owner", f.row.id);
    const [code] = await closed;
    await until(() => output.some(e => e.event === "closed" && e.code === 1000 && e.initiator === "server"));
    expect(code).toBe(1000);
    expect(output).toContainEqual(expect.objectContaining({ event: "failure", stage: "stop_or_receipt", status: 400 }));
    expect(output).toContainEqual(expect.objectContaining({ event: "closed", code: 1000, initiator: "server" }));
    expect(JSON.stringify(output)).not.toContain("PRIVATE BODY");
  });
  it("reproduces the old bare close as wire code 1005, without contacting Retell", async () => {
    const f = await fixture(), attach = vi.spyOn(f.runtime, "attach"), { ws, messages } = f.open();
    await until(() => messages.length === 2);
    const done = closed(ws);
    attach.mock.calls[0][0].close();
    const [code] = await done;
    expect(code).toBe(1005);
  });
  it("uses 1011 for a protocol failure rather than disguising it as normal hangup", async () => {
    const f = await fixture(), { ws, messages } = f.open();
    await until(() => messages.length === 2);
    const done = closed(ws); ws.send("NOT JSON PRIVATE SPEECH");
    const [code] = await done;
    expect(code).toBe(1011);
    expect(output).toContainEqual(expect.objectContaining({ event: "finish", reason: "protocol_or_storage_error" }));
    expect(JSON.stringify(output)).not.toContain("PRIVATE SPEECH");
  });
  it("distinguishes remote close and strips credentials from its reason", async () => {
    const f = await fixture(), { ws, messages } = f.open();
    await until(() => messages.length === 2);
    ws.close(1000, `ticket=${f.ticket}`);
    await once(ws, "close"); await until(() => output.some(e => e.event === "closed"));
    expect(output).toContainEqual(expect.objectContaining({ event: "closed", code: 1000, initiator: "peer_or_transport" }));
    expect(JSON.stringify(output)).not.toContain(f.ticket);
  });
  it("logs no raw content in the first nonempty response", () => {
    output = []; vi.spyOn(console, "info").mockImplementation((_p, data) => output.push(JSON.parse(String(data))));
    const trace = new AgataWsTrace();
    trace.sent({ response_type: "response", response_id: 1, content: "PRIVATE SPEECH", content_complete: true });
    expect(output.find(e => e.event === "first_outbound")).toMatchObject({
      responseType: "response", contentLength: 14, emptyContent: false });
    expect(JSON.stringify(output)).not.toContain("PRIVATE SPEECH");
  });
  it("does not echo a misplaced ticket or query parameters in an invalid route", () => {
    const ticket = "t".repeat(43);
    const masked = maskedAgataPath(`/chat-agata-engine/${ticket}/${ticket}?token=PRIVATE_ACCESS`);
    expect(masked).toMatchObject({ path: "/chat-agata-engine/[REDACTED]/[invalid-call-id]", queryPresent: true });
    expect(JSON.stringify(masked)).not.toContain(ticket);
    expect(JSON.stringify(masked)).not.toContain("PRIVATE_ACCESS");
  });
});
