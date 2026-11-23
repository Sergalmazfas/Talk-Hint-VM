import { describe, expect, it, vi } from "vitest";
import { configuredProduct, fixtureAt, fixturePlan } from "./productCycle.fixtures";
import { configureDeploymentCycle, cycleConfiguration } from "./deploymentCycle";
import { registerProductPlan } from "./productPlan";
import { jointMonthlyBudget, jointMonthlyReserveFits, queueMonthlyBudgetWarning } from "./sharedMonthlyBudget";
import { secretaryReserve, secretarySettle } from "./secretaryReview";
import { ProductCycle } from "./productCycle";
import { MARIA_AGENT } from "./deployPacket";
import { approved682ProposalHash, secretaryHeadBook } from "./approved682Decision";
import { productBookDocumentId } from "../../shared/productBook";

const month = "2026-11";
function fixture() {
  const { m } = configuredProduct();
  m.state.control.dailyLimitMicroUsd = 20_000_000;
  configureDeploymentCycle(m.state, "owner", { revision: m.state.revision, enabled: true,
    writesApproved: false, compactSecretaryEnabled: true, approvalRef: "owner:shared-$20-monthly",
    monthlyLimitMicroUsd: 20_000_000, permissions: { books: false, mail: false } });
  m.state.secretarySettings = { enabled: true, ownerId: "owner", monthlyLimitMicroUsd: 20_000_000 };
  const card = registerProductPlan(m.state.deploymentCycle!.product!, { ...fixturePlan(), version: 2 }, fixtureAt, "owner:682@2");
  card.phase = "accepted";
  m.state.deploymentCycle!.budget[month] = { spent: 0, reserved: 0 };
  m.state.secretaryBudget = { [month]: { spent: 0, reserved: 0, warning: false } };
  const provider = { message: vi.fn(async () => ({ text: "{}", model: MARIA_AGENT.modelId,
    usage: { input_tokens: 10, output_tokens: 10 }, http: { httpStatus: 200, requestId: "fixture" } })) };
  return { m, card, provider };
}
describe("one $20 monthly bound for Maria and the entire Secretary team", () => {
  it("accepts $20 in the cycle configuration and rejects any higher amount", () => {
    const raw = { revision: 0, enabled: false, writesApproved: false, compactSecretaryEnabled: true,
      approvalRef: "owner:20", monthlyLimitMicroUsd: 20_000_000 };
    expect(cycleConfiguration.safeParse(raw).success).toBe(true);
    expect(cycleConfiguration.safeParse({ ...raw, monthlyLimitMicroUsd: 20_000_001 }).success).toBe(false);
  });
  it("adds the two existing ledgers once, including unknown holds, without adding the overlapping daily budget", () => {
    const { m } = fixture();
    m.state.deploymentCycle!.budget[month] = { spent: 5_000_000, reserved: 1_000_000 };
    m.state.secretaryBudget![month] = { spent: 8_000_000, reserved: 2_000_000, warning: false };
    m.state.budget["2026-11-23"] = { spent: 13_000_000, reserved: 3_000_000 };
    const before = structuredClone(m.state);
    expect(jointMonthlyBudget(m.state, month)).toEqual({
      month, limit: 20_000_000, spent: 13_000_000, reserved: 3_000_000, remaining: 4_000_000,
    });
    expect(m.state).toEqual(before);
    expect(jointMonthlyReserveFits(m.state, month, 4_000_001, fixtureAt)).toBe(false);
  });
  it("uses the owner-approved shared $20 instead of an old separate department limit", () => {
    const { m } = fixture(); m.state.secretarySettings!.monthlyLimitMicroUsd = 2_000_000;
    expect(jointMonthlyBudget(m.state, month)!.limit).toBe(20_000_000);
  });
  it("the Secretary reservation includes Maria spend and refuses even one micro-dollar over the remainder", () => {
    const { m } = fixture();
    m.state.deploymentCycle!.budget[month].spent = 9_000_000;
    m.state.secretaryBudget![month].spent = 10_000_000;
    expect(secretaryReserve(m.state, 1_000_000, month, fixtureAt)).toBe(true);
    expect(secretaryReserve(m.state, 1, month, fixtureAt)).toBe(false);
    expect(jointMonthlyBudget(m.state, month)!.remaining).toBe(0);
  });
  it("Maria cannot start when Secretary spending/holds exhausted the combined wallet", async () => {
    const { m, provider } = fixture();
    m.state.secretaryBudget![month].spent = 19_000_000;
    m.state.secretaryBudget![month].reserved = 1_000_000;
    const cycle = new ProductCycle({ store: m, provider: provider as any, environment: "production",
      now: () => new Date(fixtureAt), owner: "owner" });
    await expect(cycle.execute("fixture-blocked", "head-product", "plan", "{}", {}, 10, () => []))
      .rejects.toThrow("PRODUCT_BUDGET_NOT_RESERVED");
    expect(provider.message).not.toHaveBeenCalled();
  });
  it("settles known usage on its original ledger and preserves the other ledger and older month", async () => {
    const { m, provider } = fixture();
    m.state.secretaryBudget![month].reserved = 1_000_000;
    m.state.deploymentCycle!.budget["2026-10"] = { spent: 99, reserved: 66_970 };
    const before = structuredClone(m.state.secretaryBudget);
    const cycle = new ProductCycle({ store: m, provider: provider as any, environment: "production",
      now: () => new Date(fixtureAt), owner: "owner" });
    const r = await cycle.execute("fixture-known", "head-product", "plan", "{}", {}, 10, () => []);
    expect(r.status).toBe("done");
    expect(m.state.deploymentCycle!.budget[month]).toEqual({ spent: 240, reserved: 0 });
    expect(m.state.secretaryBudget).toEqual(before);
    expect(m.state.deploymentCycle!.budget["2026-10"]).toEqual({ spent: 99, reserved: 66_970 });
  });
  it("a new unknown is charged at its reserve; a restart or repeated ID does not pay again", async () => {
    const { m, provider } = fixture(); provider.message.mockRejectedValue(Error("unknown provider outcome"));
    const o = { store: m, provider: provider as any, environment: "production", now: () => new Date(fixtureAt) };
    const first = await new ProductCycle(o).execute("fixture-unknown", "head-product", "plan", "{}", {}, 10, () => []);
    const wallet = jointMonthlyBudget(m.state, month)!;
    expect(first.status).toBe("unknown"); expect(wallet.reserved).toBe(0); expect(wallet.spent).toBe(first.reserve);
    await new ProductCycle(o).execute("fixture-unknown", "head-product", "plan", "{}", {}, 10, () => []);
    expect(provider.message).toHaveBeenCalledTimes(1);
    expect(jointMonthlyBudget(m.state, month)).toEqual(wallet);
  });
  it("serializes competing Secretary and Maria reservations under the existing state-store change", async () => {
    const { m, provider } = fixture();
    m.state.secretaryBudget![month].spent = 19_950_000;
    let release!: () => void;
    const paused = new Promise<void>(resolve => { release = resolve; });
    provider.message.mockImplementation(async () => { await paused; return {
      text: "{}", model: MARIA_AGENT.modelId, usage: { input_tokens: 10, output_tokens: 10 },
      http: { httpStatus: 200, requestId: "fixture" } }; });
    const cycle = new ProductCycle({ store: m, provider: provider as any, environment: "production", now: () => new Date(fixtureAt) });
    const call = cycle.execute("fixture-competing", "head-product", "plan", "{}", {}, 10, () => []);
    const second = await m.change(s => secretaryReserve(s, 40_000, month, fixtureAt));
    expect(second).toBe(false); expect(jointMonthlyBudget(m.state, month)!.remaining).toBeGreaterThanOrEqual(0);
    release(); await call;
  });
  it("warns strictly below $3, including a reservation that crosses the threshold", () => {
    const { m } = fixture(); m.state.secretaryBudget![month].spent = 17_000_000;
    expect(queueMonthlyBudgetWarning(m.state, month, fixtureAt)).toBeUndefined();
    expect(secretaryReserve(m.state, 1, month, fixtureAt)).toBe(true);
    const notice = m.state.deploymentCycle!.product!.notices[0];
    expect(notice.kind).toBe("budget"); expect(notice.body).toContain("$2.999999");
    expect(notice.body).toContain("удержанные резервы"); expect(notice.mail).toBe("draft");
  });
  it("persists one alert per month across restart and settlement, with no ledger resets", () => {
    const { m } = fixture(); m.state.secretaryBudget![month].spent = 17_500_000;
    secretaryReserve(m.state, 100, month, fixtureAt);
    m.state = JSON.parse(JSON.stringify(m.state));
    secretarySettle(m.state, month, 100, 90, fixtureAt);
    queueMonthlyBudgetWarning(m.state, month, fixtureAt);
    expect(m.state.deploymentCycle!.product!.notices.filter(n => n.kind === "budget")).toHaveLength(1);
    expect(m.state.secretaryBudget![month].spent).toBe(17_500_090);
  });
  it("delivers a low-budget warning through the existing mail permission without a model call, only once", async () => {
    const { m, provider } = fixture(); m.state.secretaryBudget![month].spent = 17_000_001;
    m.state.deploymentCycle!.product!.permissions.mail = true;
    const deliverProduct = vi.fn(async () => "fixture-gmail-id");
    const o = { store: m, provider: provider as any, environment: "production", owner: "owner",
      now: () => new Date(fixtureAt), deliverProduct };
    await new ProductCycle(o).tick(); await new ProductCycle(o).tick();
    expect(provider.message).not.toHaveBeenCalled();
    expect(deliverProduct).toHaveBeenCalledTimes(1);
    expect(m.state.deploymentCycle!.product!.notices[0].mail).toBe("sent");
  });
  it("still delivers the warning if saving a knowledge book fails with an unknown outcome", async () => {
    const { m, card, provider } = fixture(); m.state.secretaryBudget![month].spent = 19_000_000;
    m.state.deploymentCycle!.product!.permissions = { books: true, mail: true };
    card.maria = { at: fixtureAt, note: "Fixture only", raw: {} };
    // A book attempt in 682@2 now needs addressed consent, not books=true.
    const p = m.state.deploymentCycle!.product!;
    p.sources.books = [productBookDocumentId, secretaryHeadBook].map((id, i) => ({
      id, hash: (i ? "b" : "a").repeat(64), revision: 1, updatedAt: fixtureAt, text: "free-fixture", url: "fixture:book",
    }));
    const proposal = { id: "", cardKey: card.key, beforeHash: p.sources.books[0].hash,
      secretaryBookBeforeHash: p.sources.books[1].hash, criteriaHash: card.criteriaHash,
      snapshotHash: "c".repeat(64), text: "Approved free fixture", at: fixtureAt, sourceRefs: ["fixture:report"],
      decision: { accepted: true, ref: "owner-api:fixture:specific-version", at: fixtureAt } };
    proposal.id = approved682ProposalHash(proposal); p.proposals.push(proposal);
    const deliverProduct = vi.fn(async () => "fixture-gmail-id");
    const persistProduct = vi.fn(async () => { throw Error("unknown book write"); });
    await new ProductCycle({ store: m, provider: provider as any, environment: "production", owner: "owner",
      now: () => new Date(fixtureAt), deliverProduct, persistProduct }).tick();
    expect(deliverProduct).toHaveBeenCalledTimes(1);
    expect(persistProduct).toHaveBeenCalledTimes(1);
    expect(provider.message).not.toHaveBeenCalled();
  });
  it("does not draft a warning on behalf of an unaccepted card or another department", () => {
    const { m, card } = fixture(); m.state.secretaryBudget![month].spent = 19_000_000;
    card.phase = "registered";
    expect(queueMonthlyBudgetWarning(m.state, month, fixtureAt)).toBeUndefined();
    card.phase = "accepted"; card.departments = ["hint"];
    expect(queueMonthlyBudgetWarning(m.state, month, fixtureAt)).toBeUndefined();
    expect(m.state.deploymentCycle!.product!.notices).toEqual([]);
  });
  it.each(["mail-off", "Dev", "disabled", "foreign-owner", "unknown-delivery"] as const)(
    "does not leak or blindly repeat warning delivery for %s", async mode => {
      const { m, provider } = fixture(); m.state.secretaryBudget![month].spent = 19_000_000;
      m.state.deploymentCycle!.product!.permissions.mail = mode !== "mail-off";
      if (mode === "disabled") m.state.control.enabled = false;
      const deliverProduct = vi.fn(async () => { if (mode === "unknown-delivery") throw Error("unknown mail"); return "fixture"; });
      const o = { store: m, provider: provider as any, environment: mode === "Dev" ? "development" : "production",
        owner: mode === "foreign-owner" ? "other" : "owner", now: () => new Date(fixtureAt), deliverProduct };
      await new ProductCycle(o).tick(); await new ProductCycle(o).tick();
      expect(provider.message).not.toHaveBeenCalled();
      expect(deliverProduct).toHaveBeenCalledTimes(mode === "unknown-delivery" ? 1 : 0);
      if (mode === "unknown-delivery") expect(m.state.deploymentCycle!.product!.notices[0].mail).toBe("unknown");
    });
  it("fails closed on corrupt balances and mixed owners", () => {
    const { m } = fixture(); m.state.secretaryBudget![month].reserved = -1;
    expect(() => jointMonthlyBudget(m.state, month)).toThrow("MONTHLY_BUDGET_INVALID");
    m.state.secretaryBudget![month].reserved = 0; m.state.secretarySettings!.ownerId = "other";
    expect(() => jointMonthlyBudget(m.state, month)).toThrow("MONTHLY_BUDGET_OWNER_MISMATCH");
  });
});
