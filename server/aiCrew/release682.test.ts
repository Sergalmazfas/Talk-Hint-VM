import { describe, expect, it } from "vitest";
import release from "../../docs/releases/current.json";
import { deploymentChangeSchema } from "./deployPacket";
import { productHash } from "./productHash";
import { planInput } from "./productPlan";

describe("the single approved Secretary release", () => {
  it("binds the build to exactly the accepted 682@2 criteria, without handing it to Hint", () => {
    const { planRef, ...change } = deploymentChangeSchema.parse(release.deployment);
    expect(planRef).toEqual({ planId: "682", version: 2,
      criteriaHash: "bdf5cebcb20d019c323ab907f4ab2062cadd92e9fd9c5889cf81addc2a2f1048" });
    expect(change.checks.pasha).toEqual([]);
    const plan = planInput.parse({ planId: "682", version: 2,
      ownerGoal: { text: "Универсальный продукт для иммигрантов", ref: "owner:682-v2-authorized-new-3-usd-series",
        at: "2026-11-23T14:16:04.932Z" }, change, departments: ["secretary"],
      criteria: [
        { id: "approved-opening", text: "Первая фраза утверждена владельцем и произнесена дословно", department: "secretary", maxWords: null },
        { id: "speech-length", text: "Каждая реплика до 8 учитываемых слов, одна мысль", department: "secretary", maxWords: 8 },
        { id: "visit-date", text: "При времени визита указан день или дата", department: "secretary", maxWords: null },
        { id: "owner-boundary", text: "Согласована рамка либо report_only; рамка не читается вслух без вопроса", department: "secretary", maxWords: null },
      ] });
    expect(productHash(plan)).toBe(planRef!.criteriaHash);
  });
});
