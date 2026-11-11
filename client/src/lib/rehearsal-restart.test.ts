import { expect, it } from "vitest";
import { canApplyRehearsalReport } from "./rehearsal-helpers";
import { assignmentPresets } from "./rehearsal-composer";
import { sceneFromText } from "../../../server/rehearsal/catalog";
it("accepts confirmation of the current session and history at rest", () => {
  expect(canApplyRehearsalReport("old", "old", false)).toBe(true);
  expect(canApplyRehearsalReport("old", null, false)).toBe(true);
  expect(canApplyRehearsalReport("new", "new", true)).toBe(true);
});
it("never lets a late old report reset or replace a new manual attempt", () => {
  expect(canApplyRehearsalReport("old", null, true)).toBe(false);
  expect(canApplyRehearsalReport("old", "new", true)).toBe(false);
  expect(canApplyRehearsalReport("old", "new", false)).toBe(false);
});
it("provides a one-tap valid Walmart assignment with all questions and prohibitions", () => {
  const scene = sceneFromText("walmart-offline", { text: assignmentPresets.Walmart });
  expect(scene.plan.sayAsk).toHaveLength(12);
  expect(scene.plan.sayAsk.filter(item => /^\d+\./.test(item))).toHaveLength(7);
  expect(scene.plan.disclosurePolicy.forbidden).toHaveLength(3);
  expect(scene.plan.targetPhone).toBeUndefined();
  expect(scene.plan.sayAsk.join(" ")).toBe(assignmentPresets.Walmart.replace(/\n/g, " "));
});
