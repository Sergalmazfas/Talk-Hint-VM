import { afterEach, describe, expect, it, vi } from "vitest";
import { hintLabTick } from "./service";
import { CREW_PAUSED } from "../aiCrew/pause";

afterEach(() => vi.unstubAllEnvs());

describe("paused crew", () => {
  it("is paused by owner decision and the lab neither analyses nor mails, only retention", async () => {
    expect(CREW_PAUSED).toBe(true);
    vi.stubEnv("LAB_OWNER_ID", "owner"); vi.stubEnv("LAB_ENABLED", "true");
    vi.stubEnv("LAB_TARGET_ENVIRONMENT", "development");
    const sql: string[] = [];
    const query = async (q: string) => { sql.push(q); return { rows: [{ ok: true }], rowCount: 0 }; };
    const pool = { query, connect: async () => ({ query, release() {} }) } as any;
    const mail = { verify: vi.fn(), send: vi.fn(), sent: vi.fn() }, run = vi.fn(), schedule = vi.fn();
    await hintLabTick(pool, { run, mail, journal: { schedule } as any, paused: true });
    expect(sql.length).toBeGreaterThan(2);
    expect(sql.some(q => q.includes("call_lab_controls WHERE key"))).toBe(false);
    for (const f of [mail.verify, mail.send, run, schedule]) expect(f).not.toHaveBeenCalled();
  });
});
