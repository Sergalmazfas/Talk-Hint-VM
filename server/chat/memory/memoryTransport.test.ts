import { afterEach, describe, expect, it, vi } from "vitest";
import express from "express";
import request from "supertest";
import { randomUUID } from "node:crypto";
const mock = vi.hoisted(() => ({ create: vi.fn() }));
vi.mock("openai", () => ({ default: class { responses = { create: mock.create }; } }));
import { ResponsesChatProvider, CHAT_MODEL } from "../provider";
import { ChatService } from "../service";
import { chatRouter } from "../routes";
import { ChatError } from "../contracts";
import { MEMORY_TOOLS, MEMORY_INSTRUCTIONS } from "./contracts";

const action = { id: randomUUID(), memoryHash: "e".repeat(64), status: "proposed",
  createdAt: new Date().toISOString(), expiresAt: new Date(Date.now() + 86400000).toISOString(), patches: [],
  notice: "Save button only" };
function response(tool = false) {
  const item = { type: "function_call", name: "propose_memory_change", call_id: "memory",
    arguments: JSON.stringify({ operation: "set_description", description: "Truck driver",
      source: { kind: "user", quote: "driver", certainty: "confirmed" } }) };
  return { withResponse: async () => ({ data: (async function* () {
    if (tool) yield { type: "response.output_item.done", item };
    else yield { type: "response.output_text.delta", delta: "Предлагаю запомнить." };
    yield { type: "response.completed", response: { output: tool ? [item] : [], usage: { input_tokens: 10, output_tokens: 10 } } };
  })() }) };
}
afterEach(() => { vi.unstubAllEnvs(); vi.resetAllMocks(); });
describe("memory transport has no model write or dial capability", () => {
  it.each([false, true])("same separate memory proposal in text and Agata, voice=%s", async voice => {
    vi.stubEnv("OPENAI_API_KEY", "mock-not-a-real-key");
    mock.create.mockReturnValueOnce(response(true)).mockReturnValueOnce(response());
    const read = vi.fn(async () => ({ memoryAction: action }));
    const meter = { reserve: vi.fn(async () => "reserved"), settle: vi.fn(async () => {}) };
    const events = [];
    for await (const e of new ResponsesChatProvider({ available: () => false, search: vi.fn() }).generate(
      [], [], new AbortController().signal, undefined, undefined, voice, { language: "ru", personalHistory: { read } }, meter)) events.push(e);
    expect(events.find(e => e.memoryAction)?.memoryAction).toBe(action);
    expect(events.some(e => e.action)).toBe(false);
    expect(read).toHaveBeenCalledOnce();
    for (const [body] of mock.create.mock.calls) {
      expect(body.model).toBe(CHAT_MODEL);
      expect(body.tools.map((t: any) => t.name)).not.toEqual(expect.arrayContaining(["save_memory", "start_call", "confirm_call"]));
      expect(body.instructions).toContain(MEMORY_INSTRUCTIONS);
    }
    expect(meter.reserve).toHaveBeenCalledTimes(2); expect(meter.settle).toHaveBeenCalledTimes(2);
  });
  it("persists the proposal independently and adds the short voice instruction", async () => {
    const save = vi.fn(async () => {});
    const repo: any = { claim: vi.fn(async () => true), save,
      messages: vi.fn(async () => ({ messages: [{ id: randomUUID(), role: "user", sequence: 1, status: "complete", text: "driver" }] })),
      personalHistory: vi.fn() };
    const generate = vi.fn(async function* () { yield { memoryAction: action }; yield { text: "Предлагаю.", complete: true }; });
    const svc = new ChatService(repo, { available: () => true, generate }, {} as any);
    await (svc as any).run("fixture", randomUUID(), randomUUID(), 1, [], undefined, false, true, new AbortController(), "ru");
    const last = save.mock.calls.at(-1) as any;
    expect(last[2]).toContain("Карточка в чате, нажми Сохранить");
    expect(last[3]).toBe("complete");
    expect(last[5].memoryAction).toBe(action);
    expect(last[5].action).toBeUndefined();
  });
  const app = (decideMemory = vi.fn(async () => ({ dialed: false }))) => {
    const a = express(); a.use(express.json());
    a.use("/api/chat-v1", chatRouter((req, _res, next) => { (req as any).user = { id: "trusted-owner" }; next(); },
      async () => ({ repo: { decideMemory } } as any)));
    return { a, decideMemory };
  };
  it("button endpoint binds trusted owner and rejects voice/owner overrides", async () => {
    const { a, decideMemory } = app(), conversation = randomUUID(), message = randomUUID();
    const path = `/api/chat-v1/conversations/${conversation}/messages/${message}/memory/save`;
    expect((await request(a).post(path).send({ memoryHash: action.memoryHash })).status).toBe(403);
    for (const extra of [{ approvalText: "да" }, { userId: "foreign" }, { planHash: action.memoryHash }]) {
      expect((await request(a).post(path).set("Authorization", "Bearer fixture").send({ memoryHash: action.memoryHash, ...extra })).status).toBe(400);
    }
    expect(decideMemory).not.toHaveBeenCalled();
    expect((await request(a).post(path).set("Authorization", "Bearer fixture").send({ memoryHash: action.memoryHash })).status).toBe(200);
    expect(decideMemory).toHaveBeenCalledWith("trusted-owner", conversation, message, action.memoryHash, "save");
  });
  it.each(["EXPIRED", "STALE"])("gives a readable %s error without private diagnostics", async status => {
    const { a } = app(vi.fn(async () => { throw new ChatError(`MEMORY_${status}`, 409); }));
    const r = await request(a).post(`/api/chat-v1/conversations/${randomUUID()}/messages/${randomUUID()}/memory/save`)
      .set("Authorization", "Bearer fixture").send({ memoryHash: action.memoryHash });
    expect(r.status).toBe(409); expect(r.body.message).toMatch(/истёк|изменилась/);
  });
  it("only offers list and propose tools, never Save", () => {
    expect(MEMORY_TOOLS.map(t => t.name)).toEqual(["list_user_memory", "list_profession_templates", "propose_memory_change"]);
  });
});
