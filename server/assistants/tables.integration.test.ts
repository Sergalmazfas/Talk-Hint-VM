import { describe, expect, it } from "vitest";
import { randomUUID } from "node:crypto";
import { withTableLab, appendLabMessage } from "../../scripts/assistants-step3-fixture";

it.runIf(process.env.ASSISTANT_DB_TESTS === "1")("voice lab appends a second owner turn without ambiguous SQL parameter types", async () => {
  await withTableLab(async l => {
    const id = await appendLabMessage(l.pool, l.user, l.conversation, "Создай таблицу магазинов", l.attachmentIds);
    const row = (await l.pool.query("SELECT text,attachment_ids FROM chat_messages WHERE id=$1", [id])).rows[0];
    expect(row.text).toBe("Создай таблицу магазинов"); expect(row.attachment_ids).toEqual(l.attachmentIds);
  });
}, 120000);
import { AssistantStore } from "./store";

it.runIf(process.env.ASSISTANT_DB_TESTS === "1")("Python charges and attachments use existing owner ledger with no DDL or duplicate container", async () => {
  await withTableLab(async l => {
    const store = new AssistantStore(l.pool);
    const task = await store.accept(l.user, l.conversation, l.session, randomUUID(), "synthetic Python task");
    expect(await store.claim(task)).toBeTruthy();
    await store.assign(task, "tables"); await store.extendTableLease(task);
    await store.containerCharge(task, "attempt"); await store.containerCharge(task, "created", "cntr_synthetic");
    await expect(store.containerCharge(task, "attempt")).rejects.toThrow("PYTHON_LEDGER_OR_REPEAT_REJECTED");
    await store.attachTableFiles(task, l.attachmentIds);
    const row = (await l.pool.query("SELECT attachment_ids,lease_until>now()+interval '190 seconds' AS extended FROM chat_messages WHERE id=$1", [task.id])).rows[0];
    expect(row.attachment_ids).toEqual(l.attachmentIds); expect(row.extended).toBe(true);
    const costs = (await l.pool.query("SELECT evidence->'tableContainers' AS costs FROM chat_agata_sessions WHERE id=$1", [l.session])).rows[0].costs;
    expect(Object.values(costs)).toEqual([expect.objectContaining({ microUsd: 30000, containerId: "cntr_synthetic" })]);
    await store.cancel(task);
    await expect(store.attachTableFiles(task, l.attachmentIds)).rejects.toThrow("CASE_SUPERSEDED");
    expect(l.sql.some(s => /^\s*(ALTER|DROP|DELETE|CREATE)\b/i.test(s))).toBe(false);
  });
}, 120000);
import { compareTables } from "./tableCompare";

describe.skipIf(process.env.ASSISTANT_DB_TESTS !== "1")("Tables assistant real PG + independent XLSX + async rollback", () => {
  it("list/read/query/create/import/export work without DELETE; pending survives restart; outbox is once", async () => {
    await withTableLab(async l => {
      const ctx = { userId: l.user, conversationId: l.conversation, messageId: l.source, mode: "chat" as const };
      const signal = new AbortController().signal, tool = (name: string, args: any) => l.tables.tool(ctx, name, args, signal) as Promise<any>;
      expect((await tool("list_user_tables", {})).books).toHaveLength(2);
      const read = await tool("read_user_table", { bookId: l.actual.id, sheetId: l.actual.sheets[0].id });
      expect(read.sheets[0].columns).toHaveLength(2);
      const query = await tool("query_user_table", { bookId: l.actual.id,
        query: { sheetId: l.actual.sheets[0].id, columns: [], metrics: [{ name: "sum", op: "sum", column: "B" }] } });
      expect(query.totals[0].metrics.sum).toBe("200.15");
      await expect(l.tables.store.get(l.other, l.actual.id)).rejects.toThrow();
      const match = Object.fromEntries([["actual", l.actual], ["plan", l.plan]].map(([side, b]: any) =>
        [side, { bookId: b.id, revision: 1, sheetId: b.sheets[0].id, key: "A", value: "B" }]));
      expect(compareTables(l.actual, l.plan, match)).toMatchObject({ totalDelta: "10.15", unknown: 0 });
      await l.pool.query("UPDATE chat_messages SET text=$2 WHERE id=$1", [l.source, "Создай тестовую таблицу и импортируй файл"]);
      const fresh = { ...l.plan }; delete fresh.id; delete fresh.revision; delete fresh.hidden; delete fresh.purged;
      expect((await tool("create_user_table", { workbook: { ...fresh, name: "Новая" }, instructionQuote: "Создай тестовую таблицу" })).saved).toBe(true);
      await expect(tool("create_user_table", { workbook: fresh, instructionQuote: "not the owner" })).rejects.toThrow();
      const preview = await tool("preview_table_import", { attachmentId: l.attachmentIds[0] });
      expect((await l.waitJob(preview.jobId)).status).toBe("complete");
      const imported = await tool("import_user_table", { instructionQuote: "импортируй файл", import: {
        attachmentId: l.attachmentIds[0], name: "Импорт", headers: { Data: 1 },
        columns: { Data: { A: { type: "text" }, B: { type: "number", numberFormat: "decimal_dot" } } },
      } });
      expect((await l.waitJob(imported.jobId)).status).toBe("complete");
      const exported = await tool("export_user_table", { bookId: l.actual.id, revision: 1 });
      const store = new AssistantStore(l.pool);
      const task = await store.accept(l.user, l.conversation, l.session, randomUUID(), "synthetic");
      await store.claim(task); await store.assign(task, "tables");
      await store.waitTables(task, { rounds: 1, input: [], attachmentIds: [], pending: { jobId: exported.jobId, callId: "call" } });
      expect(await store.delivery(l.user, l.conversation, l.session)).toBeUndefined();
      const done = await l.waitJob(exported.jobId);
      expect(done.status).toBe("complete");
      const restarted = new AssistantStore(l.pool), waiting = await restarted.get(l.user, l.conversation, task.id);
      expect(waiting?.state).toBe("waiting_jobs");
      const resumed = await restarted.resumeTables(waiting!, done);
      expect(await restarted.resumeTables(waiting!, done)).toBeUndefined(); // CAS, no duplicate paid continuation
      expect(await restarted.claim(resumed!)).toBe(true);
      await restarted.finish(resumed!, "Готово: сверка, отклонение10.15.", undefined, false, true);
      expect((await restarted.delivery(l.user, l.conversation, l.session))?.text).toContain("10.15");
      expect(await restarted.delivery(l.user, l.conversation, randomUUID())).toBeUndefined();
      const download = await l.tables.download(l.user, exported.jobId);
      expect(download.bytes.subarray(0, 2).toString()).toBe("PK");
      expect(l.sql.some(s => /^\s*(ALTER|DROP|DELETE|CREATE)\b/i.test(s))).toBe(false);
      const cancelled = await store.accept(l.user, l.conversation, l.session, randomUUID(), "next");
      await store.claim(cancelled); await store.assign(cancelled, "tables");
      await store.waitTables(cancelled, { rounds: 1, input: [], attachmentIds: [], pending: { jobId: exported.jobId, callId: "old" } });
      await store.cancel(cancelled);
      expect(await store.resumeTables({ ...cancelled, tableWork: { input: [], rounds: 1, attachmentIds: [],
        pending: { jobId: exported.jobId, callId: "old" } } }, done)).toBeUndefined();
    });
  }, 120000);
});
