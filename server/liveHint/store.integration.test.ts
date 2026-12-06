import { beforeEach, expect, it } from "vitest";
import { mkdtemp, readFile, writeFile, mkdir } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { LiveHintStore } from "./store";
import { SERIES_LIMIT, TURN_HOLD } from "./policy";

let path: string, store: LiveHintStore;
beforeEach(async () => {
  path = join(await mkdtemp(join(tmpdir(), "livehint-test-")), "state.json");
  store = new LiveHintStore(path);
});
it("default deepHint; survives new instance and keeps owner preferences separate", async () => {
  expect(await store.preference("a")).toBe("deepHint");
  await store.set("a", "liveHint"); await store.set("b", "deepHint");
  expect(await new LiveHintStore(path).preference("a")).toBe("liveHint");
  expect(await store.preference("b")).toBe("deepHint");
});
it("unknown receipt cannot replace provider usage", async () => {
  await store.hold("first");
  await store.receipt("first", null, "unknown");
  await store.receipt("first", { seconds: 5 }, "session.closed");
  await store.receipt("first", null, "closed_usage_pending");
  expect(JSON.parse(await readFile(path, "utf8")).receipts.first).toEqual({ usage: { seconds: 5 }, reason: "session.closed" });
});
it("atomic ceiling, duplicate protection and persistence across restart", async () => {
  for (let i = 0; i < SERIES_LIMIT / TURN_HOLD; i++) await store.hold(`turn-${i}`);
  await expect(new LiveHintStore(path).hold("over")).rejects.toThrow("BUDGET_BLOCKED");
  expect(JSON.parse(await readFile(path, "utf8")).chargedMicroUsd).toBe(SERIES_LIMIT);
});
it("concurrent processes cannot both consume the same hold", async () => {
  const outcomes = await Promise.allSettled([store.hold("same"), new LiveHintStore(path).hold("same")]);
  expect(outcomes.filter(x => x.status === "fulfilled")).toHaveLength(1);
  expect(JSON.parse(await readFile(path, "utf8")).chargedMicroUsd).toBe(TURN_HOLD);
});
it("corrupt journal or existing lock never resets the series", async () => {
  await writeFile(path, '{"version":1,"chargedMicroUsd":"bad"}');
  await expect(store.hold("x")).rejects.toThrow("JOURNAL_INVALID");
  await mkdir(join(path, ".."), { recursive: true });
  await writeFile(`${path}.lock`, "unresolved");
  await expect(store.hold("y")).rejects.toThrow();
});
