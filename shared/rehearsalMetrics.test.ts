import { expect, it } from "vitest";
import { rehearsalMetrics } from "./rehearsalMetrics";
const fixture = () => ({
  reason: "owner_stop", turns: [{ role: "secretary", text: "Price?", atMs: 1200 }],
  rehearsal: { scene: { plan: { sayAsk: ["Ask price", "Ask stock"] } },
    version: { id: "manners-v1" }, review: { status: "completed",
      leva: { manners: [{ kind: "repeat_intro", value: 1 }, { kind: "repeat_questions", value: 0 }],
        dialogue: { checklist: [{ index: 0, closed: true }, { index: 1, closed: false }, { index: 2, closed: true }] } },
      toma: { verdict: "not_confirmed" } } },
}) as any;
it("shows saved Leva metrics and QA honestly, excludes prohibition extras from plan N", () => {
  expect(rehearsalMetrics(fixture())).toMatchObject({
    repeated_introductions: 1, repeat_questions: 0, closed: 1, total: 2, qaVerdict: "not_confirmed", endReason: "owner_stop",
  });
});
it("missing review, old unaligned checklist or zero Katya turns is not a measured zero", () => {
  const r = fixture(); r.rehearsal.review = { status: "failed" };
  expect(rehearsalMetrics(r)).toMatchObject({ repeated_introductions: null, repeat_questions: null, closed: null });
  const silent = fixture(); silent.turns = [];
  expect(rehearsalMetrics(silent).repeated_introductions).toBeNull();
  const old = fixture(); old.rehearsal.version.id = "production-C";
  expect(rehearsalMetrics(old).closed).toBeNull();
});
