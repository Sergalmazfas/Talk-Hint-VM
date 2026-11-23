/** Deterministic local providers/mail only. Never pays or sends a real message. */
import { describe, expect, it, vi } from "vitest";
import { configuredProduct, fixtureAt, fixturePlan, fixtureAnswer } from "./productCycle.fixtures";
import { registerProductPlan } from "./productPlan";
import { ProductCycle } from "./productCycle";
import { applyMonthlyTopup } from "./sharedMonthlyBudget";
import { approved682Observation, pin682Calls } from "./approved682Observation";
import { log } from "./domain";

function setup() {
  const { m } = configuredProduct(), c = m.state.deploymentCycle!;
  registerProductPlan(c.product!, { ...fixturePlan(), version: 2 }, fixtureAt, "owner:682").phase = "accepted";
  c.product!.permissions.mail = true;
  m.state.control.dailyLimitMicroUsd = 0;
  m.state.secretarySettings = { ownerId: "owner", enabled: true, monthlyLimitMicroUsd: 20e6 };
  m.state.secretaryBudget = { "2026-11": { spent: 20e6, reserved: 0, warning: false } };
  c.budget["2026-11"] = { spent: 0, reserved: 0 };
  const provider = { message: vi.fn(async (model: string, input: string) => ({
    model, text: JSON.stringify(fixtureAnswer(JSON.parse(input).snapshot)),
    usage: { input_tokens: 10, output_tokens: 10 },
  })) };
  const deliverProduct = vi.fn(async () => "fixture-mail");
  return { m, provider, deliverProduct };
}

describe("Maria reservation clock and durable deferred evenings — free fixtures", () => {
  it("persists both evenings before an unfunded ready observation, then completes all three exactly once", async () => {
    const { m, provider, deliverProduct } = setup(), p = m.state.deploymentCycle!.product!;
    const card = p.cards["682@2"], releaseId = "fixture-release", activationId = "fixture-activation";
    card.phase = "released"; card.publications.push({ id: releaseId, observedAt: fixtureAt, build: {} });
    log(m.state, "owner", "approved_682_owner_operation",
      { receipt: { action: "activate", requestId: activationId, at: fixtureAt } }, fixtureAt);
    const calls = ["one", "two", "three"].map(callId => ({
      callId, releaseId, startedAt: "2026-11-23T19:10:00.000Z",
    }));
    pin682Calls(m.state, calls);
    p.sources.reports = calls.map(c => ({ ...c, id: c.callId, cardKey: "682@2", department: "secretary",
      at: "2026-11-23T19:30:00.000Z", source: `fixture-report:${c.callId}`,
      qaSource: null, qaAccepted: false, retrospective: false, facts: [] }));
    const observation = approved682Observation(m.state)!;
    expect(observation.ready).toBe(true);
    let clock = "2026-11-24T03:00:00.000Z";
    const cycle = () => new ProductCycle({ store: m, provider, deliverProduct, environment: "production",
      owner: "owner", now: () => new Date(clock) });
    await cycle().tick();
    expect(m.state.deploymentCycle!.product!.pendingEvenings).toEqual(["2026-11-23"]);
    clock = "2026-11-25T03:00:00.000Z";
    await cycle().tick();
    expect(provider.message).not.toHaveBeenCalled();
    expect(m.state.deploymentCycle!.product!.requests[observation.id]).toBeUndefined();
    expect(m.state.deploymentCycle!.product!.pendingEvenings).toEqual(["2026-11-23", "2026-11-24"]);
    const notice = m.state.deploymentCycle!.product!.notices.find(n => n.budgetRound === 0)!;
    expect(applyMonthlyTopup(m.state, notice.id, 20, "gmail:fixture-observation-funding", clock)).toBe(true);
    for (let i = 0; i < 5; i++) await cycle().tick();
    const after = m.state.deploymentCycle!.product!;
    expect(provider.message).toHaveBeenCalledTimes(3); // observation + two evenings, local mocks only.
    const ids = [observation.id, "evening:2026-11-23", "evening:2026-11-24"];
    expect(Object.keys(after.requests).sort()).toEqual([...ids].sort());
    expect(ids.every(id => after.requests[id].status === "done" && after.requests[id].cost === 240)).toBe(true);
    expect(ids.map(id => after.notices.filter(n => n.id === id).length)).toEqual([1, 1, 1]);
    expect(deliverProduct.mock.calls.filter((args: any[]) =>
      ["evening", "observation"].includes(args[0].kind)).map((args: any[]) => args[0].id)).toEqual(ids);
    expect(m.state.deploymentCycle!.budget["2026-11"]).toEqual({ spent: 720, reserved: 0 });
    expect(after.pendingEvenings).toEqual([]);
  });

  it("recovers a letter after a crash between committing its paid output and saving the notice, with no model replay", async () => {
    const { m, provider, deliverProduct } = setup();
    m.state.secretaryBudget!["2026-11"].spent = 0;
    const clock = "2026-11-24T03:00:00.000Z", id = "evening:2026-11-23";
    const cycle = () => new ProductCycle({ store: m, provider, deliverProduct, environment: "production",
      owner: "owner", now: () => new Date(clock) });
    const change = m.change.bind(m);
    let crash = true;
    vi.spyOn(m, "change").mockImplementation(async (f, revision) => change(s => {
      const result = f(s);
      if (crash && s.deploymentCycle!.product!.notices.some(n => n.id === id)) {
        crash = false;
        throw Error("fixture crash before notice commit");
      }
      return result;
    }, revision));
    await expect(cycle().tick()).rejects.toThrow("fixture crash before notice commit");
    const paid = m.state.deploymentCycle!.product!.requests[id];
    expect(paid).toMatchObject({ status: "done", cost: 240 });
    expect(paid.output).toBeDefined();
    expect(provider.message).toHaveBeenCalledTimes(1);
    expect(m.state.deploymentCycle!.product!.notices.some(n => n.id === id)).toBe(false);
    expect(deliverProduct).not.toHaveBeenCalled();
    const budgetBefore = structuredClone({ daily: m.state.budget, monthly: m.state.deploymentCycle!.budget,
      secretary: m.state.secretaryBudget });
    // New sources must not cause re-generation or replace the already paid answer.
    m.state.deploymentCycle!.product!.sources.unavailable.push("fixture sources changed after paid answer");
    provider.message.mockClear();
    provider.message.mockImplementation(async () => { throw Error("model replay forbidden"); });
    await Promise.all([cycle().tick(), cycle().tick()]);
    await cycle().tick();
    expect(provider.message).not.toHaveBeenCalled();
    const notices = m.state.deploymentCycle!.product!.notices.filter(n => n.id === id);
    expect(notices).toHaveLength(1); expect(notices[0].mail).toBe("sent");
    expect(notices[0].body).toContain(paid.output.works);
    expect(notices[0].sourceIds).toEqual(paid.output.sourceIds);
    expect(deliverProduct).toHaveBeenCalledTimes(1);
    expect(Object.keys(m.state.deploymentCycle!.product!.requests)).toEqual([id]);
    expect({ daily: m.state.budget, monthly: m.state.deploymentCycle!.budget,
      secretary: m.state.secretaryBudget }).toEqual(budgetBefore);
  });

  it("reserves in the new UTC month when midnight passes while waiting for store.change", async () => {
    const { m, provider } = setup();
    let clock = "2026-11-30T23:59:59.000Z", firstChange = true;
    const change = m.change.bind(m), oldMonth = structuredClone(m.state.deploymentCycle!.budget["2026-11"]);
    vi.spyOn(m, "change").mockImplementation(async (f, revision) => {
      if (firstChange) {
        expect(clock).toBe("2026-11-30T23:59:59.000Z");
        firstChange = false; clock = "2026-12-01T00:00:01.000Z";
      }
      return change(f, revision);
    });
    provider.message.mockImplementation(async model => {
      const p = m.state.deploymentCycle!.product!.requests["month-boundary"];
      expect(p).toMatchObject({ at: clock, day: "2026-12-01", month: "2026-12", status: "running" });
      expect(m.state.deploymentCycle!.budget["2026-12"].reserved).toBe(p.reserve);
      expect(m.state.budget["2026-12-01"].reserved).toBe(p.reserve);
      expect(m.state.budget["2026-11-30"]).toBeUndefined();
      return { model, text: "{}", usage: { input_tokens: 10, output_tokens: 10 } };
    });
    const request = await new ProductCycle({ store: m, provider, environment: "production",
      owner: "owner", now: () => new Date(clock) })
      .execute("month-boundary", "head-product", "plan", "{}", {}, 10, () => []);
    expect(request.status).toBe("done");
    expect(provider.message).toHaveBeenCalledTimes(1);
    expect(m.state.deploymentCycle!.budget["2026-11"]).toEqual(oldMonth);
    expect(m.state.secretaryBudget!["2026-11"].spent).toBe(20e6);
    expect(m.state.deploymentCycle!.budget["2026-12"]).toEqual({ spent: 240, reserved: 0 });
  });

  it("keeps unfunded evenings over restarts/day changes and completes each once after a top-up", async () => {
    const { m, provider, deliverProduct } = setup();
    let clock = "2026-11-24T03:00:00.000Z"; // 20:00 Denver, summary for November 23.
    const cycle = () => new ProductCycle({ store: m, provider, deliverProduct,
      environment: "production", owner: "owner", now: () => new Date(clock) });
    await cycle().tick();
    let p = m.state.deploymentCycle!.product!;
    expect(provider.message).not.toHaveBeenCalled();
    expect(p.requests["evening:2026-11-23"]).toBeUndefined();
    expect(p.pendingEvenings).toEqual(["2026-11-23"]);
    expect(deliverProduct).toHaveBeenCalled();
    expect(deliverProduct.mock.calls.every((args: any[]) => args[0].kind === "budget")).toBe(true);
    const reminders = deliverProduct.mock.calls.length;
    // A new runtime instance has no in-memory recollection; the state does.
    await cycle().tick();
    expect(deliverProduct).toHaveBeenCalledTimes(reminders);
    clock = "2026-11-25T03:00:00.000Z";
    await cycle().tick();
    expect(provider.message).not.toHaveBeenCalled();
    expect(m.state.deploymentCycle!.product!.pendingEvenings).toEqual(["2026-11-23", "2026-11-24"]);
    const n = m.state.deploymentCycle!.product!.notices.find(n => n.budgetRound === 0)!;
    expect(applyMonthlyTopup(m.state, n.id, 20, "gmail:fixture-funding", clock)).toBe(true);
    await cycle().tick();
    p = m.state.deploymentCycle!.product!;
    expect(provider.message).toHaveBeenCalledTimes(1);
    expect(p.requests["evening:2026-11-23"].status).toBe("done");
    expect(p.pendingEvenings).toEqual(["2026-11-24"]);
    expect(p.notices.find(n => n.id === "evening:2026-11-23")!.body).toContain("Сверка за 2026-11-23");
    await cycle().tick(); await cycle().tick();
    p = m.state.deploymentCycle!.product!;
    expect(provider.message).toHaveBeenCalledTimes(2);
    expect(p.pendingEvenings).toEqual([]);
    expect(p.notices.filter(n => n.kind === "evening").map(n => n.id))
      .toEqual(["evening:2026-11-23", "evening:2026-11-24"]);
    expect(deliverProduct.mock.calls.filter((args: any[]) => args[0].kind === "evening")).toHaveLength(2);
  });

  it.each(["invalid", "unknown"])("never retries a deferred evening after a funded %s attempt", async status => {
    const { m, provider, deliverProduct } = setup();
    const clock = "2026-11-24T03:00:00.000Z";
    const cycle = () => new ProductCycle({ store: m, provider, deliverProduct,
      environment: "production", owner: "owner", now: () => new Date(clock) });
    await cycle().tick();
    const n = m.state.deploymentCycle!.product!.notices.find(n => n.budgetRound === 0)!;
    expect(applyMonthlyTopup(m.state, n.id, 20, "gmail:fixture-funding", clock)).toBe(true);
    provider.message.mockImplementation(async model => {
      if (status === "unknown") throw Error("fixture-unknown");
      return { model, text: "{}", usage: { input_tokens: 10, output_tokens: 10 } };
    });
    await cycle().tick(); await cycle().tick();
    expect(provider.message).toHaveBeenCalledTimes(1);
    expect(m.state.deploymentCycle!.product!.requests["evening:2026-11-23"].status).toBe(status);
    expect(m.state.deploymentCycle!.product!.pendingEvenings).toEqual([]);
    expect(m.state.deploymentCycle!.product!.notices.some(n => n.kind === "evening")).toBe(false);
  });
});
