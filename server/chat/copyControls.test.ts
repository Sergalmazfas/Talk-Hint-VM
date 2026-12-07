import { afterEach, expect, it, vi } from "vitest";
import { ChatRepository } from "./repository";

afterEach(() => vi.unstubAllEnvs());
it("complete Agata/history DTO includes a dedicated phone copy item without changing text", async () => {
  vi.stubEnv("CHAT_READABLE_ANSWERS_ENABLED", "true");
  const text = "Call support:\n+1 555 010 2345";
  const pool = { query: vi.fn().mockResolvedValueOnce({ rowCount: 1, rows: [{ id: "conversation" }] })
    .mockResolvedValueOnce({ rows: [] }).mockResolvedValueOnce({ rows: [{
      id: "message", role: "assistant", status: "complete", text,
      usage: { agataPlayback: { complete: true } },
    }] }) };
  const dto = await new ChatRepository(pool as any).messages("owner", "conversation");
  expect(dto.messages[0].text).toBe(text);
  expect(dto.messages[0].presentation?.copyItems).toEqual([{ kind: "phone", value: "+1 555 010 2345" }]);
  expect(pool.query.mock.calls[0][1]).toEqual(["conversation", "owner"]);
});
