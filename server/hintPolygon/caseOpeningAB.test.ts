import { describe, it, expect, vi } from "vitest";
import { CASE_PLAN, CASE_TURNS, reserveWithin } from "./caseOpeningAB";
import { callPlanSchema } from "../../shared/callPlan";
import { approvedPlanOpening, isOpeningGreeting, needsNeutralOpening } from "../callPlans/opening";
import type { Ledger } from "./ledger";

describe("existing polygon: lost-case opening regression, no paid calls", () => {
  it("uses a valid explicit plan and never knows a pickup day in advance", () => {
    expect(callPlanSchema.parse(CASE_PLAN)).toMatchObject({ executor: "hint" });
    expect(CASE_PLAN.unknowns).toContain("Pickup day and time");
    expect(approvedPlanOpening(CASE_PLAN).phraseEn).toBe("Has anyone found a white AirPods Pro case?");
    expect(isOpeningGreeting(CASE_TURNS[1].guest)).toBe(true);
  });
  it("covers the actual mistaken-AI-topic trigger before requesting Brain", () => {
    const first = CASE_TURNS[0];
    expect(needsNeutralOpening(first.goal, false, first.guest)).toBe(true);
  });
  it("enforces the tighter authorized dollar cap BEFORE reserve/fetch", () => {
    const reserve = vi.fn();
    const fake = { held: () => 990_000, reserve } as unknown as Ledger;
    reserveWithin(fake, 1_000_000);
    expect(() => fake.reserve("too-big", "brain", 10_001)).toThrow("OWNER_ONE_DOLLAR_LIMIT");
    expect(reserve).not.toHaveBeenCalled();
    fake.reserve("fits", "brain", 10_000);
    expect(reserve).toHaveBeenCalledOnce();
  });
});
