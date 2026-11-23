import { describe, it, expect, vi } from "vitest";
import { configuredProduct, fixtureAt, fixturePlan, fixtureAnswer } from "./productCycle.fixtures";
import { registerProductPlan } from "./productPlan";
import { jointMonthlyBudget, queueMonthlyBudgetWarning, queueBudgetWait, applyMonthlyTopup, chargeUnknown } from "./sharedMonthlyBudget";
import { secretaryReserve, secretaryEvidence, queueSecretaryReview, SECRETARY_AGENTS } from "./secretaryReview";
import { ProductCycle } from "./productCycle";
import { CrewRuntime } from "./runtime";
import { runTeamStage } from "./teamStage";
import { MARIA_AGENT } from "./deployPacket";
import { GmailLabMail, parseBudgetReply, verifiedReplyText } from "../callLab/mail";
import { z } from "zod";
import { applyOwnerCommand } from "./domain";

const month = "2026-11";
function setup() {
  const { m } = configuredProduct(), c = m.state.deploymentCycle!;
  c.monthlyLimitMicroUsd = 1; // Old per-department/daily settings no longer stop this cycle.
  const card = registerProductPlan(c.product!, { ...fixturePlan(), version: 2 }, fixtureAt, "owner:682");
  card.phase = "accepted"; c.product!.permissions.mail = true;
  m.state.control.dailyLimitMicroUsd = 0;
  m.state.secretarySettings = { ownerId: "owner", enabled: true, monthlyLimitMicroUsd: 1 };
  m.state.secretaryBudget = { [month]: { spent: 0, reserved: 0, warning: false } };
  c.budget[month] = { spent: 0, reserved: 0 };
  const provider = { message: vi.fn(async (model: string) => ({
    model, text: "{}", usage: { input_tokens: 10, output_tokens: 10 },
  })) };
  const options = { store: m, provider: provider as any, owner: "owner", environment: "production",
    now: () => new Date(fixtureAt) };
  return { m, provider, options, card };
}
function warning(m: ReturnType<typeof setup>["m"]) {
  queueMonthlyBudgetWarning(m.state, month, fixtureAt);
  const n = m.state.deploymentCycle!.product!.notices.at(-1)!;
  n.mail = "sent"; n.gmailId = "gmail-fixture"; return n;
}
function monthBoundarySetup() {
  const fixture = setup();
  // Isolate the free mail path: no missed evening from earlier fixture dates.
  fixture.card.registeredAt = "2026-11-30T23:59:58.000Z";
  return fixture;
}
describe("owner-funded UTC monthly wallet — no paid transport", () => {
  it("warns strictly below $3, includes arithmetic, days and reply instructions", () => {
    const { m } = setup();
    m.state.secretaryBudget![month].spent = 17e6;
    expect(queueMonthlyBudgetWarning(m.state, month, fixtureAt)).toBeUndefined();
    m.state.secretaryBudget![month].reserved = 1;
    const n = warning(m);
    expect(n.body).toContain("$2.999999");
    expect(n.body).toContain("средний расход в день");
    expect(n.body).toContain("До конца месяца: 8");
    expect(n.body).toContain("Ответьте на это письмо: +10 или +20");
  });
  it.each([10, 20])("applies +%i once per exact warning and never changes old ledgers", dollars => {
    const { m } = setup(); m.state.secretaryBudget![month].spent = 18e6;
    const n = warning(m), old = structuredClone(m.state.secretaryBudget);
    expect(applyMonthlyTopup(m.state, n.id, dollars, "gmail:reply", fixtureAt)).toBe(true);
    expect(jointMonthlyBudget(m.state, month)!.limit).toBe((20 + dollars) * 1e6);
    expect(applyMonthlyTopup(m.state, n.id, dollars, "gmail:another-reply", fixtureAt)).toBe(false);
    expect(m.state.secretaryBudget).toEqual(old);
  });
  it("supports unlimited independent warning rounds and retains prior reservations", () => {
    const { m } = setup();
    for (let i = 0; i < 8; i++) {
      m.state.secretaryBudget![month].spent = 18e6 + i * 10e6;
      const n = warning(m);
      expect(applyMonthlyTopup(m.state, n.id, 10, `gmail:${i}`, fixtureAt)).toBe(true);
    }
    expect(jointMonthlyBudget(m.state, month)!.limit).toBe(100e6);
    expect(m.state.sharedMonthlyTopups![month]).toHaveLength(8);
  });
  it.each([false, true])("one shortage round funds once across warning and reminders, reminder first=%s", reminderFirst => {
    const { m } = setup(); m.state.secretaryBudget![month].spent = 18e6;
    const n = warning(m);
    queueBudgetWait(m.state, month, fixtureAt);
    queueBudgetWait(m.state, month, "2026-11-24T10:00:00Z");
    const reminders = m.state.deploymentCycle!.product!.notices.filter(n => n.id.startsWith("budget-wait:"));
    expect(reminders.map(x => x.budgetRound)).toEqual([n.budgetRound, n.budgetRound]);
    const letters = reminderFirst ? [reminders[0], n, reminders[1]] : [n, ...reminders];
    letters.forEach(n => { n.mail = "sent"; });
    expect(applyMonthlyTopup(m.state, letters[0].id, 20, "gmail:first", fixtureAt)).toBe(true);
    for (const [i, letter] of letters.slice(1).entries()) {
      expect(applyMonthlyTopup(m.state, letter.id, 20, `gmail:duplicate:${i}`, fixtureAt)).toBe(false);
      expect(m.state.deploymentCycle!.product!.notices.at(-1)!.body).toBe("уже добавлено");
    }
    expect(jointMonthlyBudget(m.state, month)!.limit).toBe(40e6);
    expect(m.state.sharedMonthlyTopups![month]).toHaveLength(1);
    // A genuinely new shortage opens a new round; an old reminder cannot close it.
    m.state.secretaryBudget![month].spent = 38e6;
    const next = warning(m); expect(next.budgetRound).toBe(1);
    expect(applyMonthlyTopup(m.state, next.id, 10, "gmail:new-round", fixtureAt)).toBe(true);
    expect(jointMonthlyBudget(m.state, month)!.limit).toBe(50e6);
  });
  it("cannot fund a new round through a reminder when the balance is not below $3", () => {
    const { m } = setup();
    queueBudgetWait(m.state, month, fixtureAt);
    const n = m.state.deploymentCycle!.product!.notices.at(-1)!; n.mail = "sent";
    expect(n.budgetRound).toBeUndefined();
    expect(applyMonthlyTopup(m.state, n.id, 20, "gmail:no-shortage", fixtureAt)).toBe(false);
    expect(jointMonthlyBudget(m.state, month)!.limit).toBe(20e6);
  });
  it("atomically applies competing verified replies to the same round only once", async () => {
    const { m } = setup(); m.state.secretaryBudget![month].spent = 18e6;
    const n = warning(m); queueBudgetWait(m.state, month, fixtureAt);
    const reminder = m.state.deploymentCycle!.product!.notices.at(-1)!; reminder.mail = "sent";
    const results = await Promise.all([n, reminder].map((n, i) =>
      m.change(s => applyMonthlyTopup(s, n.id, 20, `gmail:race:${i}`, fixtureAt))));
    expect(results).toEqual([true, false]);
    expect(jointMonthlyBudget(m.state, month)!.limit).toBe(40e6);
  });
  it("starts a new warning immediately if a top-up still leaves less than $3", () => {
    const { m } = setup(); m.state.secretaryBudget![month].spent = 29e6;
    const n = warning(m);
    applyMonthlyTopup(m.state, n.id, 10, "gmail:reply", fixtureAt);
    const next = m.state.deploymentCycle!.product!.notices.at(-1)!;
    expect(next.id).not.toBe(n.id); expect(next.budgetRound).toBe(1); expect(next.mail).toBe("draft");
  });
  it("resets only the monthly cap to $20; old-month replies cannot fund the new month", () => {
    const { m } = setup(); m.state.secretaryBudget![month].spent = 18e6;
    const first = warning(m); applyMonthlyTopup(m.state, first.id, 20, "gmail:one", fixtureAt);
    m.state.secretaryBudget![month].spent = 39e6;
    const late = warning(m), oldLedger = JSON.stringify(m.state.secretaryBudget);
    expect(applyMonthlyTopup(m.state, late.id, 20, "gmail:late", "2026-12-01T00:00:00Z")).toBe(false);
    expect(jointMonthlyBudget(m.state, "2026-12")!.limit).toBe(20e6);
    expect(jointMonthlyBudget(m.state, month)!.limit).toBe(40e6);
    expect(JSON.stringify(m.state.secretaryBudget)).toBe(oldLedger);
    expect(m.state.deploymentCycle!.product!.notices.at(-1)!.body).toBe("месяц сменился, лимит снова $20");
  });
  it("waits without creating a paid request; resumes same queued ID after +10", async () => {
    const { m, options, provider } = setup(); m.state.secretaryBudget![month].spent = 20e6;
    const cycle = new ProductCycle(options);
    await expect(cycle.execute("queued-call", "head-product", "plan", "{}", {}, 10, () => []))
      .rejects.toThrow("PRODUCT_BUDGET_NOT_RESERVED");
    expect(provider.message).not.toHaveBeenCalled();
    expect(m.state.deploymentCycle!.product!.requests["queued-call"]).toBeUndefined();
    const n = m.state.deploymentCycle!.product!.notices.find(n => n.budgetMonth)!; n.mail = "sent";
    applyMonthlyTopup(m.state, n.id, 10, "gmail:fund", fixtureAt);
    expect((await cycle.execute("queued-call", "head-product", "plan", "{}", {}, 10, () => [])).status).toBe("done");
    expect(provider.message).toHaveBeenCalledTimes(1);
  });
  it("sends at most one waiting reminder per UTC day, without a model", async () => {
    const { m, options } = setup(); m.state.secretaryBudget![month].spent = 20e6;
    const c = new ProductCycle(options);
    for (let i = 0; i < 3; i++)
      await expect(c.execute("waiting", "head-product", "plan", "{}", {}, 10, () => [])).rejects.toThrow();
    expect(m.state.deploymentCycle!.product!.notices.filter(n => n.id.startsWith("budget-wait:"))).toHaveLength(1);
    await expect(new ProductCycle({ ...options, now: () => new Date("2026-11-24T10:00:00Z") })
      .execute("waiting", "head-product", "plan", "{}", {}, 10, () => [])).rejects.toThrow();
    expect(m.state.deploymentCycle!.product!.notices.filter(n => n.id.startsWith("budget-wait:"))).toHaveLength(2);
  });
  it("does not overbook competing Secretary/Maria requests at the boundary", async () => {
    const { m, options, provider } = setup(); m.state.secretaryBudget![month].spent = 19_970_000;
    let finish!: () => void;
    provider.message.mockImplementation(async model => {
      await new Promise<void>(resolve => { finish = resolve; });
      return { model, text: "{}", usage: { input_tokens: 10, output_tokens: 10 } };
    });
    const paid = new ProductCycle(options).execute("racing", "head-product", "plan", "{}", {}, 10, () => []);
    await Promise.resolve(); await Promise.resolve();
    expect(await m.change(s => secretaryReserve(s, 25_000, month, fixtureAt))).toBe(false);
    expect(jointMonthlyBudget(m.state, month)!.remaining).toBeGreaterThanOrEqual(0);
    finish(); await paid;
  });
  it.each(["unknown", "invalid"])("%s does not block the next independent request or retry the failed ID", async status => {
    const { m, options, provider } = setup();
    if (status === "unknown") provider.message.mockRejectedValueOnce(Error("timeout"));
    const c = new ProductCycle(options);
    const failed = await c.execute("failed", "head-product", "plan", "{}", {}, 10,
      () => status === "invalid" ? ["INVALID_FIXTURE"] : []);
    expect(failed.status).toBe(status);
    const old = JSON.stringify(m.state.deploymentCycle!.budget[month]);
    await c.execute("failed", "head-product", "plan", "{}", {}, 10, () => []);
    expect(JSON.stringify(m.state.deploymentCycle!.budget[month])).toBe(old);
    expect((await c.execute("next", "head-product", "plan", "{}", {}, 10, () => [])).status).toBe("done");
    expect(provider.message).toHaveBeenCalledTimes(2);
    if (status === "unknown") {
      expect(failed.unknownCharged).toBe(failed.reserve);
      expect(m.state.deploymentCycle!.budget[month].reserved).toBe(0);
    }
  });
  it("ignores a late provider response after watchdog charged unknown once", async () => {
    const { m, options, provider } = setup();
    let finish!: (v: any) => void;
    provider.message.mockImplementation(() => new Promise(resolve => { finish = resolve; }));
    const result = new ProductCycle(options).execute("slow", "head-product", "plan", "{}", {}, 10, () => []);
    await Promise.resolve(); await Promise.resolve();
    await m.change(s => {
      const r = s.deploymentCycle!.product!.requests.slow; r.status = "unknown"; chargeUnknown(s, r, false);
    });
    const before = JSON.stringify(m.state.budget);
    finish({ model: MARIA_AGENT.modelId, text: "{}", usage: { input_tokens: 20, output_tokens: 20 } });
    expect((await result).status).toBe("unknown"); expect(JSON.stringify(m.state.budget)).toBe(before);
  });
  it("retains historical unknown money exactly and handles duplicate settlement guards", async () => {
    const { m, options } = setup();
    m.state.deploymentCycle!.budget[month].reserved = 66_970;
    m.state.deploymentCycle!.product!.requests.historical = { id: "historical", role: "head-product", kind: "plan",
      at: fixtureAt, model: MARIA_AGENT.modelId, input: "{}", schema: {}, maxTokens: 1, reserve: 66_970,
      day: fixtureAt.slice(0, 10), month, epoch: 1, generation: 1, status: "unknown" };
    await new ProductCycle(options).execute("new", "head-product", "plan", "{}", {}, 10, () => []);
    expect(m.state.deploymentCycle!.budget[month].reserved).toBe(66_970);
    expect(m.state.deploymentCycle!.product!.requests.historical.unknownCharged).toBeUndefined();
  });
  it("polls exact budget mail via the closed reader; a replay adds nothing", async () => {
    const { m, options, provider } = setup(); m.state.secretaryBudget![month].spent = 18e6;
    warning(m);
    const readBudgetReply = vi.fn(async () => ({ dollars: 10, reference: "gmail:verified", sentAt: fixtureAt }));
    const cycle = new ProductCycle({ ...options, readBudgetReply });
    await cycle.tick(); await cycle.tick();
    expect(jointMonthlyBudget(m.state, month)!.limit).toBe(30e6);
    expect(readBudgetReply).toHaveBeenCalledTimes(1); expect(provider.message).not.toHaveBeenCalled();
  });
  it.each([
    { afterRead: "2026-12-01T00:00:01.000Z", sentAt: "2026-11-30T23:59:59.500Z" },
    { afterRead: "2026-12-01T00:00:01.000Z", sentAt: "2026-12-01T00:00:00.500Z" },
    // The verified owner's sending time is a lower bound even if our clock lags.
    { afterRead: "2026-11-30T23:59:59.000Z", sentAt: "2026-12-01T00:00:01.000Z" },
  ])("does not backdate a budget reply across UTC midnight: $afterRead / $sentAt", async ({ afterRead, sentAt }) => {
    const { m, options, provider } = monthBoundarySetup(); m.state.secretaryBudget![month].spent = 18e6;
    warning(m);
    const beforeLedger = structuredClone(m.state.secretaryBudget);
    let clock = "2026-11-30T23:59:59.000Z";
    const readBudgetReply = vi.fn(async () => {
      expect(clock).toBe("2026-11-30T23:59:59.000Z");
      clock = afterRead;
      return { dollars: 20, reference: "gmail:month-boundary", sentAt };
    });
    await new ProductCycle({ ...options, now: () => new Date(clock), readBudgetReply }).tick();
    expect(readBudgetReply).toHaveBeenCalledTimes(1);
    expect(m.state.sharedMonthlyTopups).toBeUndefined();
    expect(jointMonthlyBudget(m.state, "2026-12")!.limit).toBe(20e6);
    expect(m.state.secretaryBudget).toEqual(beforeLedger);
    const expired = m.state.deploymentCycle!.product!.notices.find(n => n.id.endsWith(":expired"))!;
    expect(expired.body).toBe("месяц сменился, лимит снова $20");
    expect(expired.at).toBe("2026-12-01T00:00:01.000Z");
    expect(provider.message).not.toHaveBeenCalled();
  });
  it("checks the month after acquiring the write lock, not before waiting for it", async () => {
    const { m, options, provider } = monthBoundarySetup(); m.state.secretaryBudget![month].spent = 18e6;
    warning(m);
    let clock = "2026-11-30T23:59:59.000Z", waitingForLock = false;
    const change = m.change.bind(m);
    vi.spyOn(m, "change").mockImplementation(async f => {
      if (waitingForLock) { clock = "2026-12-01T00:00:01.000Z"; waitingForLock = false; }
      return change(f);
    });
    await new ProductCycle({ ...options, now: () => new Date(clock), readBudgetReply: async () => {
      waitingForLock = true;
      return { dollars: 20, reference: "gmail:lock-boundary", sentAt: clock };
    } }).tick();
    expect(m.state.sharedMonthlyTopups).toBeUndefined();
    expect(m.state.deploymentCycle!.product!.notices.find(n => n.id.endsWith(":expired"))!.at)
      .toBe("2026-12-01T00:00:01.000Z");
    expect(provider.message).not.toHaveBeenCalled();
  });
  it("funds the same month once using the fresh post-read timestamp", async () => {
    const { m, options, provider } = monthBoundarySetup(); m.state.secretaryBudget![month].spent = 18e6;
    warning(m);
    let clock = "2026-11-30T23:59:58.000Z";
    const cycle = new ProductCycle({ ...options, now: () => new Date(clock), readBudgetReply: async () => {
      clock = "2026-11-30T23:59:59.000Z";
      return { dollars: 20, reference: "gmail:still-november", sentAt: clock };
    } });
    await cycle.tick(); await cycle.tick();
    expect(jointMonthlyBudget(m.state, month)!.limit).toBe(40e6);
    expect(m.state.sharedMonthlyTopups![month]).toHaveLength(1);
    expect(m.state.sharedMonthlyTopups![month][0].at).toBe("2026-11-30T23:59:59.000Z");
    expect(provider.message).not.toHaveBeenCalled();
  });
  it("does not fund a reply without a valid verified sending timestamp", async () => {
    const { m, options, provider } = setup(); m.state.secretaryBudget![month].spent = 18e6;
    const n = warning(m);
    await new ProductCycle({ ...options, readBudgetReply: async () =>
      ({ dollars: 20, reference: "gmail:undated", sentAt: "invalid" }) }).tick();
    expect(m.state.sharedMonthlyTopups).toBeUndefined();
    expect(m.state.deploymentCycle!.product!.notices.find(x => x.id === n.id)!.replyRecorded).not.toBe(true);
    expect(provider.message).not.toHaveBeenCalled();
  });
  it.each(["disabled", "mail-off", "foreign-owner", "Dev"] as const)("cannot fund through mail when %s", async mode => {
    const { m, options } = setup(); m.state.secretaryBudget![month].spent = 18e6; warning(m);
    const readBudgetReply = vi.fn(async () => ({ dollars: 20, reference: "gmail:verified", sentAt: fixtureAt }));
    if (mode === "disabled") m.state.control.enabled = false;
    if (mode === "mail-off") m.state.deploymentCycle!.product!.permissions.mail = false;
    await new ProductCycle({ ...options, readBudgetReply,
      owner: mode === "foreign-owner" ? "other" : "owner",
      environment: mode === "Dev" ? "development" : "production" }).tick();
    expect(readBudgetReply).not.toHaveBeenCalled();
    expect(m.state.sharedMonthlyTopups).toBeUndefined();
  });
  it("delivers the expired-month answer once and never charges a model", async () => {
    const { m, options, provider } = setup(); m.state.secretaryBudget![month].spent = 18e6;
    const n = warning(m), deliverProduct = vi.fn(async () => "expiry-gmail-id");
    applyMonthlyTopup(m.state, n.id, 10, "gmail:late", "2026-12-01T00:00:00Z");
    await new ProductCycle({ ...options, deliverProduct }).tick();
    await new ProductCycle({ ...options, deliverProduct }).tick();
    expect(deliverProduct).toHaveBeenCalledTimes(1);
    expect(deliverProduct.mock.calls[0]).toBeDefined();
    expect(provider.message).not.toHaveBeenCalled();
  });
  it("keeps a real Secretary runtime job queued on budget exhaustion, then runs it after funding", async () => {
    const { m, provider } = setup(); m.state.agents = structuredClone(SECRETARY_AGENTS);
    const task = queueSecretaryReview(m.state, "owner", "CA-fixture",
      secretaryEvidence("ask price", [{ role: "guest", text: "150" }], "abc123"),
      Object.fromEntries(SECRETARY_AGENTS.map(a => [a.agentId, { traits: ["one"], motto: "verify" }])), fixtureAt);
    m.state.secretaryBudget![month].spent = 20e6;
    const runtime = new CrewRuntime(m, provider as any, "production", () => new Date(fixtureAt));
    await runtime.tick();
    expect(provider.message).not.toHaveBeenCalled();
    expect(m.state.runs[0].status).toBe("queued");
    expect(m.state.tasks.find(t => t.id === task.id)!.secretaryReview!.status).toBe("author");
    const n = warning(m); applyMonthlyTopup(m.state, n.id, 10, "gmail:fund", fixtureAt);
    await runtime.tick(); expect(provider.message).toHaveBeenCalledTimes(1);
    expect(m.state.runs[0].status).not.toBe("queued");
  });
  it("charges unknown team intake once but permits another call", async () => {
    const { m, provider } = setup(); provider.message.mockRejectedValueOnce(Error("timeout"));
    const o = { store: m, provider: provider as any, environment: "production", owner: "owner", sourceOwner: "owner",
      mode: "secretary" as const, stage: "intake" as const, input: "{}", schema: {}, validator: z.object({}),
      now: () => new Date(fixtureAt) };
    const first = await runTeamStage({ ...o, callId: "one" });
    expect(first.record!.status).toBe("unknown"); expect(first.record!.unknownCharged).toBe(first.record!.reserve);
    expect((await runTeamStage({ ...o, callId: "two" })).record!.status).toBe("done");
    expect(m.state.secretaryBudget![month].reserved).toBe(0);
  });
  it.each([0, 1])("Hint/Pasha keeps its own daily limit %i with enabled 682@2", async daily => {
    const { m, provider, options } = setup(); m.state.control.dailyLimitMicroUsd = daily;
    const result = await runTeamStage({ store: m, provider: provider as any, environment: "production",
      owner: "owner", sourceOwner: "owner", callId: "hint", mode: "hint", stage: "intake",
      input: "{}", schema: {}, validator: z.object({}), now: () => new Date(fixtureAt) });
    expect(result.record).toBeNull(); expect(provider.message).not.toHaveBeenCalled();
    expect(m.state.postCallStages ?? {}).toEqual({});
    await expect(new ProductCycle(options).execute("pasha", "product-manager-specialist", "ack", "{}", {}, 10, () => []))
      .rejects.toThrow("PRODUCT_BUDGET_NOT_RESERVED");
    expect(provider.message).not.toHaveBeenCalled();
    expect(m.state.deploymentCycle!.product!.notices).toEqual([]);
  });
  it("does not exempt unrelated laboratory runtime jobs from a zero daily limit", async () => {
    const { m, provider } = setup(), s = m.state;
    applyOwnerCommand(s, { kind: "task", title: "Unrelated lab", holder: "lab", problem: "fixture" }, "owner", fixtureAt);
    const taskId = s.tasks[0].id;
    applyOwnerCommand(s, { kind: "advance", taskId, holder: "lab", note: "fixture" }, "owner", fixtureAt);
    applyOwnerCommand(s, { kind: "agent", agentId: "lab", modelId: "fixture-model",
      inputMicroUsdPerToken: 1, outputMicroUsdPerToken: 2 }, "owner", fixtureAt, ["fixture-model"]);
    applyOwnerCommand(s, { kind: "enqueue", taskId, agentId: "lab", eventId: crypto.randomUUID() }, "owner", fixtureAt);
    await new CrewRuntime(m, provider as any, "production", () => new Date(fixtureAt)).tick();
    expect(provider.message).not.toHaveBeenCalled();
    expect(m.state.runs[0].status).toBe("queued");
  });
  it("reports each unknown/invalid once in the nearest evening, never in a separate letter", async () => {
    const { m, options, provider } = setup();
    provider.message.mockRejectedValueOnce(Error("timeout"));
    const deliverProduct = vi.fn(async () => "mock-mail"), c = new ProductCycle({ ...options, deliverProduct });
    await c.execute("failed-unknown", "head-product", "question", "{}", {}, 10, () => []);
    await c.execute("failed-invalid", "head-product", "question", "{}", {}, 10, () => ["BAD"]);
    // Neither failure sends an immediate letter.
    await c.tick(); expect(deliverProduct).not.toHaveBeenCalled();
    m.state.postCallStages = { "failed-stage": { status: "invalid", mode: "secretary", stage: "intake",
      role: "gleb", day: "2026-11-23", month, at: fixtureAt, epoch: 1,
      model: "fixture", reserve: 1, hash: "fixture" } };
    m.state.runs.push({ id: "failed-run", taskId: "fixture", agentId: "secretary-qa", eventId: "fixture",
      status: "unknown", at: fixtureAt, secretaryMonth: month });
    provider.message.mockImplementation(async (model, ...args: any[]) => ({
      model, text: JSON.stringify(fixtureAnswer(JSON.parse(args[0]).snapshot)),
      usage: { input_tokens: 10, output_tokens: 10 },
    }));
    const evening = (at: string) => new ProductCycle({ ...options, provider: provider as any, deliverProduct,
      now: () => new Date(at) });
    await evening("2026-11-24T03:00:00Z").tick();
    let letters = m.state.deploymentCycle!.product!.notices.filter(n => n.kind === "evening");
    expect(letters).toHaveLength(1);
    expect(letters[0].failureIds).toEqual(["product:failed-unknown", "product:failed-invalid",
      "stage:failed-stage", "run:failed-run"]);
    expect(letters[0].body.split("\n").filter(l => l.startsWith("failed-"))).toHaveLength(4);
    expect(deliverProduct).toHaveBeenCalledTimes(1);
    await evening("2026-11-25T03:00:00Z").tick();
    letters = m.state.deploymentCycle!.product!.notices.filter(n => n.kind === "evening");
    expect(letters).toHaveLength(2); expect(letters[1].failureIds).toEqual([]);
    expect(letters[1].body).not.toContain("failed-unknown:");
    expect(letters[1].body).not.toContain("failed-invalid:");
    expect(letters[1].body).not.toContain("failed-stage:");
    expect(letters[1].body).not.toContain("failed-run:");
    expect(m.state.deploymentCycle!.product!.notices.every(n => n.kind === "evening")).toBe(true);
  });
  it.each(["+10", "+20", "добавь 10", "добавь 20", "да +10", "ДА +20!"])("parses exact owner top-up %s", text => {
    expect(parseBudgetReply(text)?.dollars).toBe(text.includes("10") ? 10 : 20);
  });
  it.each(["да", "+100", "нет +10", "он сказал +10", ">\u0020+20", "добавь 10 и запусти всё"])("rejects ambiguous/quoted funding %s", text => {
    expect(parseBudgetReply(text)).toBeNull();
  });
  it("requires owner SENT mail in exact thread, exact in-reply-to, and strips quoted instructions", () => {
    const sent = { id: "notice", threadId: "thread", internalDate: "100" };
    const msg = { id: "reply", threadId: "thread", internalDate: "200", labelIds: ["SENT"], payload: {
      headers: [{ name: "From", value: "owner@example.test" }, { name: "In-Reply-To", value: "<exact>" }],
      mimeType: "text/plain", body: { data: Buffer.from("+10\n> +20").toString("base64url") } } };
    expect(parseBudgetReply(verifiedReplyText(msg, sent, "owner@example.test", "<exact>")!)?.dollars).toBe(10);
    for (const bad of [{ ...msg, threadId: "other" }, { ...msg, labelIds: ["INBOX"] },
      { ...msg, payload: { ...msg.payload, headers: [{ name: "From", value: "thief@example.test" }] } }])
      expect(verifiedReplyText(bad, sent, "owner@example.test", "<exact>")).toBeNull();
    msg.payload.body.data = Buffer.from("> +20").toString("base64url");
    expect(parseBudgetReply(verifiedReplyText(msg, sent, "owner@example.test", "<exact>")!)).toBeNull();
  });
  it("uses the existing Gmail verification transport for funding, separate from yes/no book decisions", async () => {
    const sdk = { proxy: vi.fn(async (_connector: string, path: string) => {
      const value = path.endsWith("/profile") ? { emailAddress: "owner@example.test" } :
        path.includes("/messages/") ? { id: "original", threadId: "thread", internalDate: "100",
          payload: { headers: [{ name: "Message-ID", value: "<exact>" }] } } :
          { messages: [{ id: "reply", threadId: "thread", internalDate: "200", labelIds: ["SENT"],
            payload: { headers: [{ name: "From", value: "owner@example.test" }, { name: "In-Reply-To", value: "<exact>" }],
              mimeType: "text/plain", body: { data: Buffer.from("да +20\n> исходное письмо").toString("base64url") } } }] };
      return { ok: true, json: async () => value };
    }) };
    const mail = new GmailLabMail(sdk as any), binding = { recipient: "owner@example.test", connection_id: "mock" };
    expect(await mail.ownerBudgetReply(binding, "original")).toEqual({
      dollars: 20, reference: "gmail:reply:reply-to:original", sentAt: "1970-01-01T00:00:00.200Z",
    });
    expect(await mail.ownerDecision(binding, "original")).toBeNull();
    expect(sdk.proxy.mock.calls.every(([, path]) => !path.includes("/send"))).toBe(true);
  });
});
