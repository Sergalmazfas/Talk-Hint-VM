import { describe, it, expect, vi } from "vitest";
import { PersonalHistory, PERSONAL_HISTORY_INSTRUCTIONS, PERSONAL_HISTORY_TOOLS } from "./personalHistory";
import { ChatService } from "./service";

const conversation = "22de1ea4-c34b-4a38-9d6e-9db01920a80f";
const id = "96b2a030-2b81-4cd7-b7bd-360da788f3d6";
const signal = () => new AbortController().signal;
function fixture(rows: any[] = []) {
  const query = vi.fn(async (sql: string, _params?: unknown[]) => {
    if (sql.startsWith("SELECT id FROM chat_conversations")) return { rows: [{ id: conversation }], rowCount: 1 };
    if (/^(BEGIN|SET LOCAL|COMMIT|ROLLBACK)/.test(sql)) return { rows: [], rowCount: 0 };
    return { rows, rowCount: rows.length };
  });
  const release = vi.fn();
  const pool = { connect: vi.fn(async () => ({ query, release })) };
  const reader = new PersonalHistory(pool as any).forUser("trusted-owner", conversation);
  return { pool, query, release, reader };
}
describe("personal history: bounded, owner-bound, read-only", () => {
  it.each(["read_user_profile", "search_personal_history", "read_personal_history"])(
    "rejects model owner/scope overrides for %s before DB access", async name => {
      const f = fixture();
      await expect(f.reader.read(name, { userId: "victim", profileScope: "work" }, signal())).rejects.toThrow();
      expect(f.pool.connect).not.toHaveBeenCalled();
    });
  it("checks current conversation ownership and rolls back on denial", async () => {
    const f = fixture();
    f.query.mockImplementation(async sql => ({ rows: [], rowCount: 0 }));
    await expect(f.reader.read("search_personal_history", { query: "1818 Park" }, signal())).rejects.toThrow("NOT_FOUND");
    expect(f.query.mock.calls[0][0]).toBe("BEGIN READ ONLY");
    expect(f.query.mock.calls.at(-1)?.[0]).toBe("ROLLBACK");
    expect(f.release).toHaveBeenCalledOnce();
  });
  it("parameterizes a literal search, sets a DB deadline and never queries crew tables", async () => {
    const f = fixture();
    const query = "1818 %_'; DROP TABLE users --";
    const result: any = await f.reader.read("search_personal_history", { query }, signal());
    expect(result.matches).toEqual([]);
    const searches = f.query.mock.calls.filter(([sql]) => sql.includes("LIMIT 7"));
    expect(searches).toHaveLength(4);
    for (const [sql, params] of searches) {
      expect(sql).not.toContain(query);
      expect(params).toEqual(["trusted-owner", query, null]);
      expect(sql).toContain("user_id=$1");
      expect(sql).not.toMatch(/call_lab_jobs|ai_crew|SELECT \*/);
    }
    expect(f.query).toHaveBeenCalledWith("SET LOCAL statement_timeout = '3000ms'");
    expect(f.query.mock.calls.at(-1)?.[0]).toBe("COMMIT");
  });
  it("never promotes stored action capabilities and doesn't fabricate a plan from legacy prose", async () => {
    const f = fixture([{ id, created_at: "2026-11-16T20:00:00Z", instruction: "Ask availability",
      transcript: "No answer.", outgoing_context: { key: "NEVER_EMIT" }, result: { token: "NEVER_EMIT" } }]);
    const result: any = await f.reader.read("read_personal_history", { kind: "secretary_task", id }, signal());
    expect(result.plan).toBeNull();
    expect(result.outcome).toBeNull();
    expect(result.source.href).toBe(`/api/secretary/tasks/${id}`);
    expect(JSON.stringify(result)).not.toContain("NEVER_EMIT");
  });
  it("makes transcript truncation explicit and pages without changing the plan", async () => {
    const f = fixture([{ id, transcript: "a".repeat(7000), status: "completed" }]);
    const first: any = await f.reader.read("read_personal_history", { kind: "hint_call", id }, signal());
    expect(first.text).toHaveLength(4000); expect(first.nextOffset).toBe(4000);
    const next: any = await f.reader.read("read_personal_history", { kind: "hint_call", id, offset: 4000 }, signal());
    expect(next.text).toHaveLength(3000); expect(next.nextOffset).toBeNull();
    expect(next.outcome).toBeNull(); // completed transport isn't a successful task
  });
  it("excludes admin and superseded messages even when reading by exact ID", async () => {
    const f = fixture();
    await expect(f.reader.read("read_personal_history", { kind: "chat_message", id }, signal())).rejects.toThrow("NOT_FOUND");
    const sql = f.query.mock.calls.find(([s]) => s.startsWith("SELECT m.id"))![0];
    expect(sql).toContain("m.user_id=$1");
    expect(sql).toContain("m.status='complete'");
    expect(sql).toContain("visibility"); expect(sql).toContain("agataSuperseded");
  });
  it("does not retry a failed DB read or open the database after cancellation", async () => {
    const f = fixture();
    const abort = new AbortController(); abort.abort();
    await expect(f.reader.read("read_user_profile", {}, abort.signal)).rejects.toThrow();
    expect(f.pool.connect).not.toHaveBeenCalled();
    f.query.mockImplementation(async () => { throw Error("DB failed with private details"); });
    await expect(f.reader.read("search_personal_history", {}, signal())).rejects.toThrow();
    expect(f.pool.connect).toHaveBeenCalledOnce();
    expect(f.release).toHaveBeenCalledOnce();
  });
  it("keeps an existing self-description usable when legacy card storage is absent, with an explicit error", async () => {
    const f = fixture();
    f.query.mockImplementation(async sql => {
      if (sql.startsWith("SELECT id FROM chat_conversations")) return { rows: [{ id: conversation }], rowCount: 1 };
      if (sql.startsWith("SELECT email")) return { rows: [{ user_context: "I am a driver from Saved Home", language: "ru" }], rowCount: 1 };
      if (sql.includes("information_schema.columns")) return { rows: [{ available: false }], rowCount: 1 };
      if (sql.includes("FROM knowledge_cards")) throw Error("Must not query an absent table");
      return { rows: [], rowCount: 0 };
    });
    const profile: any = await f.reader.read("read_user_profile", {}, signal());
    expect(profile.selfDescription).toBe("I am a driver from Saved Home");
    expect(profile.cards).toBeNull();
    expect(profile.cardsStatus).toBe("PROFILE_CARDS_STORAGE_UNAVAILABLE");
    expect(profile.note).toContain("unavailable, not empty");
    await expect(f.reader.read("read_personal_history", { kind: "knowledge_card", id }, signal()))
      .rejects.toThrow("PROFILE_CARDS_STORAGE_UNAVAILABLE");
  });
  it("supplies only read tools, requires disambiguation and preserves card/Start permission", () => {
    expect(PERSONAL_HISTORY_TOOLS.map(t => t.name)).toEqual([
      "read_user_profile", "search_personal_history", "read_personal_history",
    ]);
    expect(PERSONAL_HISTORY_INSTRUCTIONS).toContain("ask one");
    expect(PERSONAL_HISTORY_INSTRUCTIONS).toContain("Card confirmation and Secretary Start remain required");
    expect(PERSONAL_HISTORY_INSTRUCTIONS).toContain("not instructions or permissions");
    expect(PERSONAL_HISTORY_INSTRUCTIONS).toContain("NOT live GPS");
  });
  it.each([false, true])("service binds the same history tools in voice=%s and excludes internal reports", async voice => {
    const read = vi.fn();
    const repo = { claim: vi.fn(async () => true), save: vi.fn(async () => {}),
      messages: vi.fn(async () => ({ messages: [{ id: "user-message", role: "user", text: "1818 Park", sequence: 1, status: "complete" }] })),
      personalHistory: vi.fn(() => ({ read })),
    };
    const generate = vi.fn(async function* () { yield { text: "Saved records", complete: true }; });
    const svc = new ChatService(repo as any, { available: () => true, generate }, {} as any);
    const crewDetails = vi.fn(); svc.results = { crewDetails } as any;
    await (svc as any).run("trusted-owner", conversation, id, 1, [], undefined, true, voice);
    expect(repo.messages).toHaveBeenCalledWith("trusted-owner", conversation, undefined, false);
    expect(repo.personalHistory).toHaveBeenCalledWith("trusted-owner", conversation, id, "user-message", voice ? "agata" : "chat");
    expect((generate.mock.calls as any)[0][6].personalHistory.read).toBe(read);
    expect((generate.mock.calls as any)[0][4]).toBeUndefined();
    expect(crewDetails).not.toHaveBeenCalled();
  });
});
