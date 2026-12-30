import { describe, it, expect } from "vitest";
import type { Pool } from "pg";
import { CrewStore } from "./store";
import { initialState } from "./domain";
import { ProductCycle } from "./productCycle";
import { configuredProduct, fixtureAt, fixtureSources } from "./productCycle.fixtures";

/** jsonb stand-in: returns a fresh parse with reordered keys and counts rewrites. */
function database(state: any) {
  const reorder = (v: any): any => Array.isArray(v) ? v.map(reorder) : v && typeof v === "object"
    ? Object.fromEntries(Object.keys(v).sort().map(k => [k, reorder(v[k])])) : v;
  const db = { json: JSON.stringify(state), writes: 0, state: () => JSON.parse(db.json) };
  const query = async (sql: string, args: any[] = []) => {
    if (sql.startsWith("UPDATE")) { db.json = args[1]; db.writes++; }
    return { rows: sql.startsWith("SELECT") ? [{ state: reorder(db.state()) }] : [] };
  };
  const pool = { query, connect: async () => ({ query, release() {} }) } as unknown as Pool;
  return { db, store: new CrewStore(pool, "production") };
}

describe("crew state rewrites", () => {
  it("writes only real changes, but owner commands keep bumping the revision", async () => {
    const { db, store } = database(initialState());
    await store.change(s => { s.control = { ...s.control }; });
    expect(db.writes).toBe(0);
    await store.change(s => { s.control.epoch++; });
    expect(db.state().revision).toBe(1);
    await store.change(() => {}, 1);
    expect([db.writes, db.state().revision]).toEqual([2, 2]);
  });

  it("idle product ticks do not rewrite; all due letters are claimed in one write", async () => {
    const { m, card } = configuredProduct(), product = m.state.deploymentCycle!.product!;
    Object.assign(product.cards[card.key], { phase: "rejected" });
    product.permissions.mail = true;
    for (let i = 0; i < 22; i++) product.notices.push({ id: `evening:${i}`, at: fixtureAt, kind: "evening",
      subject: "s", body: "b", sourceIds: [], mail: "sent", gmailId: `g${i}`, proposalId: `p${i}` } as any);
    const { db, store } = database(m.state);
    let now = Date.parse(fixtureAt), polls = 0;
    const cycle = new ProductCycle({ environment: "production", owner: "owner", store, provider: {} as any,
      now: () => new Date(now), deliverProduct: async () => "x",
      collectSources: async () => ({ ...fixtureSources(), at: new Date(now).toISOString() }),
      readProductReply: async () => { polls++; return null; } });
    await cycle.tick();
    expect(polls).toBe(22);
    const first = db.writes;
    for (let i = 0; i < 10; i++) { now += 15000; await cycle.tick(); }
    expect([db.writes, polls]).toEqual([first, 22]);
    // One hour of 15-second ticks: one claim per 5–10 min plus one source refresh per 10 min.
    for (let i = 0; i < 240; i++) { now += 15000; await cycle.tick(); }
    expect(db.writes - first).toBeLessThanOrEqual(20);
    expect(polls).toBeGreaterThan(22 * 5);
  });
});
