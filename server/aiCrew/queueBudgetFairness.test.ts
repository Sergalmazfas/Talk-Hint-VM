import { describe, expect, it, vi } from "vitest";
import { configuredProduct, fixtureAt, fixturePlan } from "./productCycle.fixtures";
import { registerProductPlan } from "./productPlan";
import { applyOwnerCommand } from "./domain";
import { CrewRuntime } from "./runtime";
import { HINT_AGENTS } from "./hintPilot";
import { secretaryEvidence, queueSecretaryReview, SECRETARY_AGENTS } from "./secretaryReview";
import { applyMonthlyTopup } from "./sharedMonthlyBudget";

const month = fixtureAt.slice(0, 7), day = fixtureAt.slice(0, 10);
function setup() {
  const { m } = configuredProduct();
  const c = m.state.deploymentCycle!;
  registerProductPlan(c.product!, { ...fixturePlan(), version: 2 }, fixtureAt, "owner:682").phase = "accepted";
  c.product!.permissions.mail = true;
  m.state.secretarySettings = { ownerId: "owner", enabled: true, monthlyLimitMicroUsd: 20e6 };
  m.state.secretaryBudget = { [month]: { spent: 0, reserved: 0, warning: false } };
  c.budget[month] = { spent: 0, reserved: 0 };
  m.state.agents = structuredClone([...SECRETARY_AGENTS, ...HINT_AGENTS]);
  const provider = { message: vi.fn(async (model: string) => ({
    model, text: "{}", usage: { input_tokens: 10, output_tokens: 10 },
  })) };
  const runtime = () => new CrewRuntime(m, provider as any, "production", () => new Date(fixtureAt));
  function hint(id: string, agentId: string = HINT_AGENTS[0].agentId) {
    applyOwnerCommand(m.state, { kind: "task", title: id, holder: agentId, problem: "owner request" }, "owner", fixtureAt);
    const task = m.state.tasks.at(-1)!;
    applyOwnerCommand(m.state, { kind: "advance", taskId: task.id, holder: agentId, note: "analyse" }, "owner", fixtureAt);
    applyOwnerCommand(m.state, { kind: "enqueue", taskId: task.id, agentId, eventId: crypto.randomUUID() }, "owner", fixtureAt);
    return m.state.runs.at(-1)!;
  }
  function secretary(id: string) {
    queueSecretaryReview(m.state, "owner", id,
      secretaryEvidence("ask price", [{ role: "guest", text: "$150" }], "abc123"),
      Object.fromEntries(SECRETARY_AGENTS.map(a => [a.agentId, { traits: ["one"], motto: "verify" }])), fixtureAt);
    return m.state.runs.at(-1)!;
  }
  return { m, provider, runtime, hint, secretary };
}
describe("budget-aware queue selection — fixture provider only", () => {
  it.each(["TASK_NOT_FOUND", "TASK_CLOSED", "TASK_NOT_ANALYSIS", "AGENT_NOT_FOUND",
    "TASK_TOO_LARGE", "UNPRICED_AGENT"])
  ("discards a bad queue head (%s) at zero cost and runs Secretary in the same tick", async reason => {
    const { m, provider, runtime, hint, secretary } = setup();
    const bad = hint("bad-head"), next = secretary("secretary-after-bad-head");
    const task = m.state.tasks.find(t => t.id === bad.taskId)!;
    if (reason === "TASK_NOT_FOUND") m.state.tasks = m.state.tasks.filter(t => t.id !== task.id);
    if (reason === "TASK_CLOSED") task.closed = true;
    if (reason === "TASK_NOT_ANALYSIS") task.phase = "code";
    if (reason === "AGENT_NOT_FOUND") m.state.agents = m.state.agents.filter(a => a.agentId !== bad.agentId);
    if (reason === "TASK_TOO_LARGE") task.steps[0].note = "x".repeat(16001);
    if (reason === "UNPRICED_AGENT") {
      const agent = m.state.agents.find(a => a.agentId === bad.agentId)!;
      agent.inputMicroUsdPerToken = 0; agent.outputMicroUsdPerToken = 0;
    }
    await runtime().tick();
    expect(provider.message).toHaveBeenCalledTimes(1);
    const discarded = m.state.runs.find(r => r.id === bad.id)!;
    expect(discarded).toMatchObject({ status: "discarded", cost: 0, completedAt: fixtureAt });
    expect(discarded.reserved).toBeUndefined();
    expect(discarded.usage).toBeUndefined();
    expect(m.state.journal.find(e => e.kind === "run_discarded_without_execution" &&
      (e.detail as any).runId === bad.id)).toMatchObject({
      detail: { runId: bad.id, taskId: bad.taskId, reason, costMicroUsd: 0 },
    });
    expect(m.state.journal.filter(e => e.kind === "run_reserved").map(e => (e.detail as any).runId))
      .toEqual([next.id]);
  });
  it.each([{ daily: 0, spent: 0 }, { daily: 1, spent: 0 }, { daily: 1e6, spent: 1e6 }])
  ("skips the first Hint blocked by daily limit $daily / spent $spent and runs Secretary", async ({ daily, spent }) => {
    const { m, provider, runtime, hint, secretary } = setup();
    m.state.control.dailyLimitMicroUsd = daily;
    m.state.budget[day] = { spent, reserved: 0 };
    const first = hint("hint-first"), next = secretary("secretary-next");
    await runtime().tick();
    expect(provider.message).toHaveBeenCalledTimes(1);
    expect(m.state.runs.find(r => r.id === first.id)).toMatchObject({ status: "queued" });
    expect(m.state.runs.find(r => r.id === first.id)!.reserved).toBeUndefined();
    expect(m.state.journal.filter(e => e.kind === "run_reserved").map(e => (e.detail as any).runId))
      .toEqual([next.id]);
    expect(m.state.budget[day].reserved).toBe(0);
  });
  it("keeps the unfunded Secretary queued and runs the Hint behind it", async () => {
    const { m, provider, runtime, hint, secretary } = setup();
    m.state.control.dailyLimitMicroUsd = 1e6; m.state.secretaryBudget![month].spent = 20e6;
    const first = secretary("secretary-first"), next = hint("hint-next");
    await runtime().tick();
    expect(provider.message).toHaveBeenCalledTimes(1);
    expect(m.state.runs.find(r => r.id === first.id)).toMatchObject({ status: "queued" });
    expect(m.state.runs.find(r => r.id === first.id)!.reserved).toBeUndefined();
    expect(m.state.secretaryBudget![month]).toMatchObject({ spent: 20e6, reserved: 0 });
    expect(m.state.journal.filter(e => e.kind === "run_reserved").map(e => (e.detail as any).runId))
      .toEqual([next.id]);
  });
  it("preserves Hint department FIFO: a cheaper Pasha cannot overtake its blocked QA", async () => {
    const { m, provider, runtime, hint, secretary } = setup();
    m.state.control.dailyLimitMicroUsd = 50_000;
    const first = hint("hint-qa-first", HINT_AGENTS[1].agentId);
    const cheaper = hint("hint-pasha-second"), next = secretary("secretary-third");
    await runtime().tick();
    expect(provider.message).toHaveBeenCalledTimes(1);
    expect(m.state.runs.filter(r => [first.id, cheaper.id].includes(r.id)).map(r => r.status))
      .toEqual(["queued", "queued"]);
    expect(m.state.journal.filter(e => e.kind === "run_reserved").map(e => (e.detail as any).runId))
      .toEqual([next.id]);
    // Independently prove the second request fits, so FIFO, not cost, held it.
    m.state.runs.find(r => r.id === first.id)!.status = "discarded";
    m.state.control.dailyLimitMicroUsd = 50_000;
    m.state.budget[day] = { spent: 0, reserved: 0 };
    await runtime().tick();
    expect(m.state.runs.find(r => r.id === cheaper.id)!.status).not.toBe("queued");
  });
  it("preserves Secretary FIFO when funding arrives after another department ran", async () => {
    const { m, runtime, hint, secretary } = setup();
    m.state.control.dailyLimitMicroUsd = 1e6; m.state.secretaryBudget![month].spent = 20e6;
    const first = secretary("secretary-one"), second = secretary("secretary-two"), other = hint("hint-three");
    await runtime().tick();
    expect(m.state.runs.find(r => r.id === first.id)!.status).toBe("queued");
    expect(m.state.runs.find(r => r.id === second.id)!.status).toBe("queued");
    const n = m.state.deploymentCycle!.product!.notices.find(n => n.budgetRound !== undefined)!;
    n.mail = "sent";
    expect(applyMonthlyTopup(m.state, n.id, 20, "gmail:fund-fixture", fixtureAt)).toBe(true);
    const r = runtime();
    await r.tick(); await r.tick();
    expect(m.state.journal.filter(e => e.kind === "run_reserved").map(e => (e.detail as any).runId))
      .toEqual([other.id, first.id, second.id]);
  });
  it("finishes finite passes when all departments are blocked, without holds or paid calls", async () => {
    const { m, provider, runtime, hint, secretary } = setup();
    m.state.control.dailyLimitMicroUsd = 0; m.state.secretaryBudget![month].spent = 20e6;
    const ids = [hint("hint-a").id, secretary("secretary-a").id, hint("hint-b").id, secretary("secretary-b").id];
    const r = runtime();
    for (let i = 0; i < 3; i++) await r.tick();
    expect(provider.message).not.toHaveBeenCalled();
    expect(m.state.runs.filter(r => ids.includes(r.id)).map(r => r.status)).toEqual(ids.map(() => "queued"));
    expect(m.state.runs.every(r => r.reserved === undefined)).toBe(true);
    expect(m.state.budget[day].reserved).toBe(0);
    expect(m.state.secretaryBudget![month].reserved).toBe(0);
    expect(m.state.deploymentCycle!.product!.notices.filter(n => n.id.startsWith("budget-wait:"))).toHaveLength(1);
  }, 2000);
  it("claims and reserves a runnable ID only once under concurrent ticks", async () => {
    const { m, provider, runtime, hint, secretary } = setup();
    m.state.control.dailyLimitMicroUsd = 1e6; m.state.secretaryBudget![month].spent = 20e6;
    const blocked = secretary("secretary-blocked"), runnable = hint("hint-runnable");
    let release!: () => void;
    const hold = new Promise<void>(resolve => { release = resolve; });
    provider.message.mockImplementation(async model => {
      await hold;
      return { model, text: "{}", usage: { input_tokens: 10, output_tokens: 10 } };
    });
    const r = runtime(), concurrent = Promise.all([r.tick(), r.tick(), runtime().tick()]);
    try {
      await vi.waitFor(() => expect(provider.message).toHaveBeenCalledTimes(1));
      const reserved = m.state.runs.find(r => r.id === runnable.id)!;
      expect(reserved.status).toBe("running");
      expect(reserved.reserved).toBeGreaterThan(0);
      expect(m.state.budget[day].reserved).toBe(reserved.reserved);
      expect(m.state.secretaryBudget![month].reserved).toBe(0);
      expect(m.state.runs.find(r => r.id === blocked.id)!.status).toBe("queued");
      expect(m.state.journal.filter(e => e.kind === "run_reserved")).toHaveLength(1);
    } finally { release(); await concurrent; }
    expect(provider.message).toHaveBeenCalledTimes(1);
    expect(m.state.budget[day].reserved).toBe(0);
  });
});
