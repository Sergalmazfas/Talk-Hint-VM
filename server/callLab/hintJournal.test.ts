import { describe, expect, it, vi } from "vitest";
import { HintGitHubJournal, lastCompleteHintWeek, ledgerRow, renderWeeklyHintComparison, updateHintLedger } from "./hintJournal";
import { hintCallFacts, summarizeHintCall } from "./hintSummary";

const initial = "# Звонки\nManual text stays.\n<!-- HINT_CALLS:BEGIN -->\n<!-- HINT_CALLS:END -->\nFooter stays.\n";
const now = new Date("2026-12-07T16:00:00Z");
function row(id = "a".repeat(24)) {
  const s = summarizeHintCall({ call_id: "PRIVATE_SID", environment: "production",
    qa_status: "QA: принято", hint_call_facts: hintCallFacts({
      call_sid: "PRIVATE_SID", to_number: "PRIVATE_PHONE", started_at: "2026-12-05T12:00:00Z",
      ended_at: "2026-12-05T12:02:00Z", metadata: { goalText: "PRIVATE_GOAL" },
    }), letter: { proposals_ru: ["PRIVATE_PROPOSAL"] } });
  return { ...ledgerRow(s), id, total: 4, used: 1, percent: 25, p50: 100, p95: 900,
    latencySamples: [-100, 100, 900], date: "2026-12-05" };
}
const response = (body: any, status = 200) => new Response(JSON.stringify(body), { status });
const read = (content: string, sha = "blob-sha") => response({ sha, encoding: "base64", content: Buffer.from(content).toString("base64") });

describe("GitHub Hint call journal", () => {
  it("upserts a call idempotently and preserves everything outside the managed section", () => {
    const one = updateHintLedger(initial, [row()], now);
    expect(updateHintLedger(one, [row()], now)).toBe(one);
    const updated = updateHintLedger(one, [{ ...row(), used: 2, percent: 50 }], now);
    expect(updated.match(/<!-- hint-call:/g)).toHaveLength(1);
    expect(updated).toContain("4 / 2 / 50%");
    expect(updated).toContain("Manual text stays.");
    expect(updated).toContain("Footer stays.");
  });
  it("publishes only the explicit deidentified metric allowlist, including hidden JSON", () => {
    const s = summarizeHintCall({ call_id: "PRIVATE_SID", environment: "production",
      hint_call_facts: { ...row(), callId: "PRIVATE_SID", target: "PRIVATE_PHONE", goalText: "PRIVATE_GOAL" } });
    const serialized = JSON.stringify(ledgerRow(s));
    expect(serialized).not.toMatch(/PRIVATE_|target|callId|goalDetail|proposals|transcript|recording/);
    expect(updateHintLedger(initial, [row()], now)).not.toContain("PRIVATE_");
  });
  it("does not silently discard malformed, duplicate or unrecognised stored rows", () => {
    expect(() => updateHintLedger("no markers", [row()], now)).toThrow("MARKERS_INVALID");
    const bad = initial.replace("<!-- HINT_CALLS:END -->", "<!-- hint-call:not-base64 -->\n<!-- HINT_CALLS:END -->");
    expect(() => updateHintLedger(bad, [row()], now)).toThrow("ROW_INVALID");
    const badJSON = initial.replace("<!-- HINT_CALLS:END -->",
      `<!-- hint-call:${Buffer.from(JSON.stringify({ ...row(), provider: "ARBITRARY" })).toString("base64")} -->\n<!-- HINT_CALLS:END -->`);
    expect(() => updateHintLedger(badJSON, [], now)).toThrow("ROW_INVALID");
  });
  it("never silently overwrites a manual call row or a changed visible metric", () => {
    const saved = updateHintLedger(initial, [row()], now);
    expect(() => updateHintLedger(saved.replace("4 / 1 / 25%", "4 / 3 / 75%"), [], now))
      .toThrow("VISIBLE_ROW_MISMATCH");
    const manual = initial.replace("<!-- HINT_CALLS:END -->",
      "| Дата | Среда | Подсказчик | Всего | p50 | Цель | Стоимость | Версия |\n|---|---|---|---|---|---|---|---|\n| manual | call |\n<!-- HINT_CALLS:END -->");
    expect(() => updateHintLedger(manual, [], now)).toThrow("VISIBLE_ROW_MISMATCH");
  });
  it("computes weekly quantiles from samples, not averages of per-call p50, and separates environments", () => {
    const b = { ...row("b".repeat(24)), p50: 6000, latencySamples: [6000], environment: "development" };
    const text = renderWeeklyHintComparison([row(), b], lastCompleteHintWeek(now));
    expect(text).toContain("| production | DeepHint | 1");
    expect(text).toContain("0.10с / 0.90с, n=3");
    expect(text).toContain("| development | DeepHint | 1");
    expect(text).toContain("6.00с / 6.00с, n=1");
  });
  it("uses Chicago Mondays, including UTC midnight and the DST boundary", () => {
    expect(lastCompleteHintWeek(new Date("2026-12-07T02:00:00Z"))).toEqual({ start: "2026-11-23", end: "2026-11-30" });
    expect(lastCompleteHintWeek(now)).toEqual({ start: "2026-11-30", end: "2026-12-07" });
    expect(lastCompleteHintWeek(new Date("2026-11-02T08:00:00Z"))).toEqual({ start: "2026-10-26", end: "2026-11-02" });
  });
  it("never attributes a fallback call to a pure RealHint/DeepHint comparison", () => {
    const mixed = { ...row(), provider: "RealHint", fallback: true };
    const weekly = renderWeeklyHintComparison([mixed], lastCompleteHintWeek(now));
    expect(weekly).toContain("Звонков с fallback: 1");
    expect(weekly).not.toContain("| production | RealHint |");
    expect(updateHintLedger(initial, [mixed], now)).toContain("RealHint → прежний DeepHint");
  });
  it("retries a SHA conflict by re-reading and preserving the other call; writes only the fixed branch/file", async () => {
    const remote = updateHintLedger(initial, [row("b".repeat(24))], now);
    const proxy = vi.fn().mockResolvedValueOnce(read(initial)).mockResolvedValueOnce(response({}, 409))
      .mockResolvedValueOnce(read(remote, "new-sha")).mockResolvedValueOnce(response({}, 201));
    await new HintGitHubJournal(undefined, proxy).write([row()], now);
    const last = proxy.mock.calls[3];
    expect(last[0]).toBe("/repos/Sergalmazfas/Talk-Hint-VM/contents/team/hint-calls.md");
    const payload = JSON.parse(last[1].body);
    expect(payload.sha).toBe("new-sha");
    expect(payload.branch).toBe("xcode-chat-actions-2026-11-09");
    expect(Buffer.from(payload.content, "base64").toString("utf8").match(/<!-- hint-call:/g)).toHaveLength(2);
  });
  it("does not resend an ambiguous PUT once the same row is visible remotely", async () => {
    const remote = updateHintLedger(initial, [row()], now);
    const proxy = vi.fn().mockResolvedValueOnce(read(remote));
    await new HintGitHubJournal(undefined, proxy).write([row()], now);
    expect(proxy).toHaveBeenCalledTimes(1);
  });
  it("records a durable receipt only after GitHub success; unchanged empty ticks do not call GitHub", async () => {
    let content = initial;
    const proxy = vi.fn(async (_path: string, options?: any) => {
      if (options?.method === "PUT") {
        content = Buffer.from(JSON.parse(options.body).content, "base64").toString("utf8");
        return response({}, 201);
      }
      return read(content);
    });
    const db = { query: vi.fn().mockResolvedValueOnce({ rows: [{
      report: { mode: "hint", environment: "production" }, report_hash: "report-hash",
      facts_hash: "facts-hash", call_sid: "PRIVATE", metadata: {},
    }] }).mockResolvedValueOnce({ rows: [{ enabled: true }] }).mockResolvedValue({ rows: [] }) };
    const journal = new HintGitHubJournal(undefined, proxy);
    await journal.flush(db as any, "production", "owner", now);
    expect(db.query.mock.calls[2][0]).toContain("UPDATE calls");
    expect(JSON.parse((db.query.mock.calls[2] as any)[1][2])).toMatchObject({
      reportHash: "report-hash", factsHash: "facts-hash",
    });
    expect(proxy).toHaveBeenCalledTimes(2);
    await journal.flush(db as any, "production", "owner", new Date(+now + 61_000));
    expect(proxy).toHaveBeenCalledTimes(2);
  });
  it("selects only a connection with write permission for the fixed repository", async () => {
    const sdk = { listConnections: vi.fn().mockResolvedValue([{ id: "read-only" }, { id: "correct" }]),
      proxy: vi.fn(async (_connector: string, path: string, options: any) => {
        if (!path.includes("/contents/")) return response({ full_name: "Sergalmazfas/Talk-Hint-VM",
          permissions: { push: options.connectionId === "correct" } });
        return options.method === "PUT" ? response({}, 201) : read(initial);
      }) };
    await new HintGitHubJournal(sdk as any).write([row()], now);
    expect(sdk.listConnections).toHaveBeenCalledWith({ connector_names: "github-source-control" });
    expect(sdk.proxy.mock.calls.slice(2).every(args => args[2].connectionId === "correct")).toBe(true);
  });
  it("honours a paused owner switch immediately before the external write", async () => {
    const proxy = vi.fn().mockResolvedValue(read(initial));
    await expect(new HintGitHubJournal(undefined, proxy).write([row()], now, async () => false))
      .rejects.toThrow("HINT_JOURNAL_PAUSED");
    expect(proxy).toHaveBeenCalledTimes(1);
  });
  it("does not mark a failed export as successful and applies backoff independently of email", async () => {
    const proxy = vi.fn().mockResolvedValue(response({}, 503));
    const db = { query: vi.fn().mockResolvedValue({ rows: [
      { report: { mode: "hint", environment: "production" }, report_hash: "hash", call_sid: "PRIVATE" },
    ] }) };
    const journal = new HintGitHubJournal(undefined, proxy);
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    await journal.flush(db as any, "production", "owner", now);
    expect(db.query).toHaveBeenCalledTimes(1);
    await journal.flush(db as any, "production", "owner", new Date(+now + 1000));
    expect(db.query).toHaveBeenCalledTimes(1);
    warn.mockRestore();
  });
});
