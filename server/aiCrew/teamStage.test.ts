import { describe, it, expect, vi } from "vitest";
import { initialState } from "./domain";
import { runTeamStage } from "./teamStage";
import { teamIntakeSchema, intakeJsonSchema } from "../../shared/teamReview";
const done = [1,2,3,4].map(duty => ({ duty, done: true, evidence: "факт источника", note: null }));
export const intakeFixture = { entry: null, plan_found: false, status: "плана не было",
  missing: ["план"], unanswered: [], opening_ready: null, duties_done: done,
  note: "Нет метаданных входа; взять источник из сохранённого плана." };
describe("post-call receivers: approved models, durable reservation, no calls", () => {
  function harness() {
    const s = initialState(); s.control.enabled = true; s.control.dailyLimitMicroUsd = 1e6;
    s.secretarySettings = { ownerId: "owner", enabled: true, monthlyLimitMicroUsd: 20e6, activatedAt: "2026-11-01" };
    const store = { read: async () => structuredClone(s), change: async (fn: any) => fn(s) };
    const provider: any = { message: vi.fn(async () => ({ model: "claude-sonnet-5-5",
      text: JSON.stringify(intakeFixture), usage: { input_tokens: 12, output_tokens: 25 } })) };
    const opts = { store, provider, environment: "production", owner: "owner", sourceOwner: "owner",
      callId: "old-owner-call", mode: "secretary" as const, stage: "intake" as const,
      input: "authorised source", schema: intakeJsonSchema, validator: teamIntakeSchema };
    return { s, provider, opts };
  }
  it("runs once, preserves exact output, accounts real cost and reuses its receipt", async () => {
    const { s, provider, opts } = harness();
    const a = await runTeamStage(opts), b = await runTeamStage(opts);
    expect(a.output).toEqual(intakeFixture); expect(b.output).toEqual(a.output);
    expect(provider.message).toHaveBeenCalledTimes(1);
    expect(provider.message.mock.calls[0][0]).toBe("claude-sonnet-5-5");
    expect(Object.values(s.budget)[0]).toEqual({ spent: 274, reserved: 0 });
    expect(Object.values(s.secretaryBudget!)[0]).toMatchObject({ spent: 274, reserved: 0 });
  });
  it("rejects another user, Dev, OFF and exhausted budgets before any provider request", async () => {
    const { s, provider, opts } = harness();
    for (const delta of [{ sourceOwner: "stranger" }, { environment: "development" }])
      expect((await runTeamStage({ ...opts, ...delta })).output).toBeNull();
    s.control.enabled = false; await runTeamStage(opts);
    s.control.enabled = true; s.control.dailyLimitMicroUsd = 1; await runTeamStage(opts);
    expect(provider.message).not.toHaveBeenCalled();
  });
  it("retains an unknown reservation and never retries on restart", async () => {
    const { s, provider, opts } = harness();
    provider.message.mockRejectedValue(Error("private failure must not be logged"));
    expect((await runTeamStage(opts)).note).toBe("TEAM_STAGE_UNKNOWN_NO_RETRY");
    const reserved = Object.values(s.budget)[0].reserved;
    expect(reserved).toBeGreaterThan(0);
    await runTeamStage(opts);
    expect(provider.message).toHaveBeenCalledTimes(1);
    expect(Object.values(s.budget)[0].reserved).toBe(reserved);
  });
  it("blocks changed source and accounts a wrong-model response without accepting it", async () => {
    const { provider, opts } = harness();
    provider.message.mockResolvedValue({ model: "not-approved", text: JSON.stringify(intakeFixture),
      usage: { input_tokens: 1, output_tokens: 1 } });
    expect((await runTeamStage(opts)).output).toBeNull();
    expect((await runTeamStage({ ...opts, input: "changed" })).note).toBe("TEAM_STAGE_SOURCE_CHANGED");
    expect(provider.message).toHaveBeenCalledTimes(1);
  });
  it("does not couple Hint receiver to Secretary enablement", async () => {
    const { s, provider, opts } = harness();
    s.secretarySettings = undefined;
    expect((await runTeamStage({ ...opts, mode: "hint" })).output).toEqual(intakeFixture);
    expect(provider.message).toHaveBeenCalledTimes(1);
  });
  it("preserves primary claims on local form failure without accepting them as valid", async () => {
    const { provider, opts } = harness();
    const raw = {...intakeFixture, missing: ["a","b","c","d","e","f"]};
    provider.message.mockResolvedValue({model:"claude-sonnet-5-5",text:JSON.stringify(raw),
      usage:{input_tokens:12,output_tokens:25}});
    const result = await runTeamStage(opts);
    expect(result.output).toBeNull();
    expect(result.rawOutput).toEqual(raw);
    expect(result.record?.status).toBe("invalid");
  });
  it("does not expose raw claims after authorization is revoked during a request", async () => {
    const { s, provider, opts } = harness();
    provider.message.mockImplementation(async () => {
      s.control.enabled=false;
      return {model:"claude-sonnet-5-5",text:JSON.stringify(intakeFixture),usage:{input_tokens:12,output_tokens:25}};
    });
    const result = await runTeamStage(opts);
    expect(result.output).toBeNull(); expect(result.rawOutput).toBeNull();
  });
});
