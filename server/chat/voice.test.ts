import { afterEach, describe, expect, it, vi } from "vitest";
import { ChatService } from "./service";
import { ChatError, sendMessage } from "./contracts";
import { CHAT_MODEL, CHAT_VOICE_INSTRUCTIONS } from "./provider";

afterEach(() => vi.unstubAllEnvs());
const input = () => sendMessage.parse({
  clientRequestId: "11111111-1111-4111-8111-111111111111", text: "Hello", mode: "voice",
});
describe("Owner voice uses the existing chat without automatic action privileges", () => {
  it("rejects ordinary users before storage or model calls", async () => {
    const repo = { accept: vi.fn() };
    const service = new ChatService(repo as any, { available: () => true } as any, {} as any);
    await expect(service.send("ordinary-user", "chat", input())).rejects.toThrow("VOICE_OWNER_ONLY");
    expect(repo.accept).not.toHaveBeenCalled();
  });
  it("accepts only the explicit voice mode, not arbitrary model/tool settings", () => {
    expect(input().mode).toBe("voice");
    expect(sendMessage.safeParse({ ...input(), mode: "realtime", model: "other" }).success).toBe(false);
    expect(sendMessage.safeParse({ ...input(), confirm: true }).success).toBe(false);
  });
  it("rejects production non-owner voice before accepting/persisting/generating anything", async () => {
    vi.stubEnv("NODE_ENV", "production");
    const repo = { accept: vi.fn() };
    const provider = { available: () => true, generate: vi.fn() };
    const service = new ChatService(repo as any, provider, {} as any);
    await expect(service.send("other", "same-conversation", input(), true)).rejects.toThrow("VOICE_OWNER_ONLY");
    await expect(service.cancelVoice("other", "chat", "reply")).rejects.toThrow("VOICE_OWNER_ONLY");
    expect(repo.accept).not.toHaveBeenCalled();
    expect(provider.generate).not.toHaveBeenCalled();
  });
  it("same accepted request is never regenerated on ambiguous retry", async () => {
    vi.stubEnv("NODE_ENV", "production");
    const repo = { accept: vi.fn().mockResolvedValue({ created: false, message: {}, reply: {} }) };
    const provider = { available: () => true, generate: vi.fn() };
    const service = new ChatService(repo as any, provider, {} as any);
    await service.send("owner", "same-conversation", input(), true, true);
    expect(repo.accept).toHaveBeenCalledWith("owner", "same-conversation", input(), true);
    expect(provider.generate).not.toHaveBeenCalled();
  });
  it("aborts the actual generator, persists partial text, then allows the caller to continue", async () => {
    vi.stubEnv("NODE_ENV", "production");
    let signal: AbortSignal | undefined;
    let markStarted!: () => void;
    const started = new Promise<void>(r => { markStarted = r; });
    let status = "generating";
    const repo = {
      accept: vi.fn().mockResolvedValue({ created: true, message: { sequence: 1 }, reply: { id: "reply", status: "queued" } }),
      claim: vi.fn().mockResolvedValue(true),
      messages: vi.fn().mockResolvedValue({ messages: [{ sequence: 1, text: "Hello", role: "user", status: "complete" }] }),
      one: vi.fn(async () => ({ id: "reply", status })),
      save: vi.fn(async (_u, _r, _t, next) => { status = next; }),
    };
    const provider = { available: () => true, generate: async function* (_h, _a, supplied: AbortSignal, _c, _r, voice) {
      expect(voice).toBe(true); signal = supplied;
      yield { text: "Partial" };
      await new Promise<void>((_resolve, reject) => {
        supplied.addEventListener("abort", () => reject(Error("aborted")), { once: true });
        markStarted();
      });
      yield { text: "stale", complete: true };
    } };
    const service = new ChatService(repo as any, provider, {} as any);
    await service.send("owner", "same-conversation", input(), true, true);
    await started;
    const result = await service.cancelVoice("owner", "same-conversation", "reply", true);
    expect(signal?.aborted).toBe(true);
    expect(result.message.status).toBe("interrupted");
    expect(repo.save).toHaveBeenLastCalledWith("owner", "reply", "Partial", "interrupted",
      "GENERATION_INTERRUPTED", expect.objectContaining({ model: CHAT_MODEL }));
    expect(repo.save.mock.calls.some(c => String(c[2]).includes("stale"))).toBe(false);
  });
  it("checks ownership before touching an abort controller", async () => {
    vi.stubEnv("NODE_ENV", "development");
    const repo = { one: vi.fn().mockRejectedValue(new ChatError("NOT_FOUND", 404)) };
    const service = new ChatService(repo as any, {} as any, {} as any);
    await expect(service.cancelVoice("other-owner", "chat", "reply", true)).rejects.toThrow("NOT_FOUND");
  });
  it("fails honestly when another server owns an active generation", async () => {
    vi.stubEnv("NODE_ENV", "development");
    const repo = { one: vi.fn().mockResolvedValue({ status: "generating" }) };
    const service = new ChatService(repo as any, {} as any, {} as any);
    await expect(service.cancelVoice("owner", "chat", "reply", true)).rejects.toThrow("VOICE_CANCEL_NOT_AVAILABLE");
  });
  it("voice style is short and language-following but grants no call privileges", () => {
    expect(CHAT_MODEL).toBe("gpt-6-sol");
    expect(CHAT_VOICE_INSTRUCTIONS).toContain("1–3 short");
    expect(CHAT_VOICE_INSTRUCTIONS).toContain("language of the latest speaker");
    expect(CHAT_VOICE_INSTRUCTIONS).toContain("yes in the conversation is NOT permission");
  });
  it("capabilities never advertise paid speech before provider selection", async () => {
    vi.stubEnv("NODE_ENV", "production");
    vi.stubEnv("NODE_ENV", "development");
    const service = new ChatService({} as any, { available: () => true } as any,
      { list: async () => ({ ok: true }) } as any);
    expect((await service.capabilities(true)).voiceMode).toEqual({
      available: true, speech: { available: false, reason: "VOICE_NOT_SELECTED" },
    });
    expect((await service.capabilities()).voiceMode).toEqual({
      available: false, speech: { available: false, reason: "VOICE_OWNER_ONLY" },
    });
  });
});
