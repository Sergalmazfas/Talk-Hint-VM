import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it } from "vitest";
import { EagerTestBudget } from "./budget";
it("caps all attempts at $15 including cancelled/unknown, without deleting previous evidence", async () => {
  const dir = await mkdtemp(join(tmpdir(), "hint-eager-"));
  try {
    const b = new EagerTestBudget(join(dir, "budget.json"));
    for (let i = 0; i < 30; i++) await b.reserve(String(i), "unknown");
    await expect(b.reserve("overflow", "unknown")).rejects.toThrow("HINT_TEST_BUDGET_BLOCKED");
    await b.settle("0", { microUsd: 0, estimated: true, cancelled: true, model: "test" });
    expect((await b.read()).occupied).toBe(15_000_000);
    await b.settle("1", { microUsd: 100, estimated: false, cancelled: true, model: "test" });
    await b.settle("1", { microUsd: 0, estimated: false, cancelled: true, model: "test" });
    expect((await b.read()).occupied).toBe(14_500_100);
    expect(Object.keys((await b.read()).attempts)).toHaveLength(30);
  } finally { await rm(dir, { recursive: true, force: true }); }
});
it("keeps a new $5 journal separate and releases a measured cancelled estimate, not an unknown", async () => {
  const dir = await mkdtemp(join(tmpdir(), "hint-refine-"));
  try {
    const b = new EagerTestBudget(join(dir, "budget.json"), 5_000_000);
    await b.reserve("measured", "cancelled", 300_000);
    await b.settle("measured", { microUsd: 120, estimated: true, bounded: true, cancelled: true, model: "test" });
    expect((await b.read()).occupied).toBe(120);
    await b.reserve("missing", "unknown", 300_000);
    await b.settle("missing", { microUsd: 300_000, estimated: true, cancelled: true, model: "test" });
    expect((await b.read()).occupied).toBe(300_120);
    await b.reserve("hidden", "missing-usage", 300_000);
    await b.settle("hidden", { microUsd: 120, testCeilingMicroUsd: 12_000, estimated: true,
      bounded: true, cancelled: true, model: "test" });
    expect((await b.read()).occupied).toBe(312_120);
    expect((await b.read()).attempts.hidden.charge).toMatchObject({ microUsd: 12_000, recordedMicroUsd: 120 });
  } finally { await rm(dir, { recursive: true, force: true }); }
});
