import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
// This verifies actual React rendering, not CSS compilation. Vite's app build
// supplies the Tailwind v4 plugin; the repository's Node test config does not.
vi.mock("../../client/src/pages/chat-lab.css", () => ({}));
import { RunView } from "../../client/src/pages/chat-lab";

const props = (portrait: boolean) => {
  const variants = [
    { id: "a", hash: "a".repeat(64), name: "Candidate A", model: "gpt-6-sol", track: "text" },
    { id: "b", hash: "b".repeat(64), name: "Candidate B", model: "gpt-5.6-terra", track: "text" },
  ];
  const turns = variants.map((v, i) => ({ id: `turn-${i}`, variantId: v.id, caseId: "case", step: 0,
    text: i ? "Beta answer" : "Alpha answer",
    checks: [{ name: "Source", verdict: "unknown", detail: { field: "amount", source: "synthetic" } }],
    tools: [], state: { profile: {} }, usage: [{ input: 10, output: 2, raw: {} }], latencyMs: 10 }));
  return {
    run: { id: "run", status: "completed", held_micros: 0, spent_micros: 100, budget_micros: 5000000,
      payload: { progress: { step: 0, caseId: "case" }, snapshot: { variants } } },
    cases: [{ id: "case", name: "Case", version: 1, steps: [{ user: "Synthetic question" }] }],
    variants, judge: null, turns, evaluations: [], reviews: [], charges: [],
    activeCase: 0, setActiveCase() {}, activeStep: 0, setActiveStep() {}, activeVariant: 1, setActiveVariant() {},
    chosenTurn: turns[1], stepTurns: turns, isPortrait: portrait, onCopy() {}, onDownload() {}, onStop() {},
    stopping: false, reviewVerdict: "dispute" as const, setReviewVerdict() {}, reviewNote: "", setReviewNote() {},
    onReview() {}, reviewing: false, reviewError: "",
  };
};
describe("phone comparison renders saved API data, not swapped candidate results", () => {
  it("portrait shows the selected candidate and tolerates object progress/check details", () => {
    const html = renderToStaticMarkup(React.createElement(RunView, props(true) as any));
    expect(html).toContain("Beta answer"); expect(html).not.toContain("Alpha answer");
    expect(html).toContain("synthetic");
  });
  it("landscape shows both answers", () => {
    const html = renderToStaticMarkup(React.createElement(RunView, props(false) as any));
    expect(html).toContain("Alpha answer"); expect(html).toContain("Beta answer");
  });
  it("a missing answer is not replaced by the other candidate's answer", () => {
    const p = props(true); p.stepTurns = [p.turns[0]];
    const html = renderToStaticMarkup(React.createElement(RunView, p as any));
    expect(html).not.toContain("Alpha answer"); expect(html).not.toContain("Beta answer");
    expect(html).toContain("Ответа на этом шаге пока нет");
  });
});
