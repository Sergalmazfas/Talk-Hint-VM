// @vitest-environment jsdom
import React, { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { Router } from "wouter";
import { afterEach, describe, expect, it, vi } from "vitest";
vi.mock("../../client/src/pages/chat-lab.css", () => ({}));
import ChatLab from "../../client/src/pages/chat-lab";

let root: Root | undefined, host: HTMLDivElement, client: QueryClient;
async function waitFor(check: () => boolean) {
  for (let i = 0; i < 60; i++) {
    await act(async () => { await new Promise(r => setTimeout(r, 10)); });
    if (check()) return;
  }
  expect(check(), host.textContent ?? "Missing page").toBe(true);
}
async function click(element: Element | null) {
  expect(element).not.toBeNull();
  await act(async () => { element!.dispatchEvent(new MouseEvent("click", { bubbles: true })); });
}
afterEach(async () => {
  await act(async () => root?.unmount());
  root = undefined; client?.clear(); host?.remove(); vi.unstubAllGlobals();
});

describe("real page, Wouter search subscription and QueryClient", () => {
  it("opens history, changes only the query to another run, returns to overview and opens a cached run", async () => {
    vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
    Object.defineProperty(window, "matchMedia", { configurable: true, value: () => ({
      matches: true, addEventListener() {}, removeEventListener() {},
    }) });
    window.history.replaceState(null, "", "/admin/chat-lab");
    const caseEntity = { id: "case", hash: "case-hash", payload: { name: "Synthetic case", version: 1,
      steps: [{ user: "Synthetic question" }] } };
    const variant = { id: "variant", hash: "variant-hash", payload: { name: "Synthetic candidate", model: "gpt-6-sol", track: "text" } };
    const runs = ["one", "two"].map(id => ({ id: `run-${id}`, status: "completed", hash: `hash-${id}`,
      budget_micros: 5000000, held_micros: 0, spent_micros: 100, created_at: "2026-01-01T00:00:00Z",
      payload: { snapshot: { cases: [caseEntity], variants: [variant], judge: null },
        selection: { caseIds: ["case"], variantIds: ["variant"] } } }));
    const http = vi.fn(async (url: string) => {
      expect(String(url)).toMatch(/^\/api\/admin\/chat-lab\//);
      const path = String(url).replace("/api/admin/chat-lab", "");
      let data: unknown;
      if (path === "/status") data = { enabled: true, paidEnabled: false, environment: "development" };
      else if (path === "/catalog") data = { cases: [], variants: [], models: [] };
      else if (path === "/runs") data = { runs };
      else {
        const run = runs.find(r => path === `/runs/${r.id}`);
        if (!run) throw Error(`Unexpected test request ${path}`);
        data = { run, evaluations: [], reviews: [], charges: [], turns: [{ id: `turn-${run.id}`, payload: {
          caseId: "case", variantId: "variant", step: 0, text: `Answer for ${run.id}`, checks: [], tools: [], usage: [],
        } }] };
      }
      return new Response(JSON.stringify(data), { status: 200, headers: { "content-type": "application/json" } });
    });
    vi.stubGlobal("fetch", http);
    host = document.createElement("div"); document.body.append(host);
    client = new QueryClient({ defaultOptions: { queries: { retry: false, gcTime: Infinity } } });
    root = createRoot(host);
    await act(async () => root!.render(React.createElement(QueryClientProvider, { client },
      React.createElement(Router, { base: "/admin" }, React.createElement(ChatLab)))));
    await waitFor(() => host.querySelectorAll(".cl-history-row").length === 2);
    await click(host.querySelector(".cl-history-row"));
    await waitFor(() => host.textContent!.includes("Answer for run-one"));
    expect(window.location.search).toBe("?run=run-one");
    expect(http.mock.calls.some(([url]) => url.endsWith("/runs/run-one"))).toBe(true);

    // This does NOT change the pathname or a component's local state.
    // Without useSearch(), the old implementation kept displaying run-one.
    await act(async () => window.history.pushState(null, "", "/admin/chat-lab?run=run-two"));
    await waitFor(() => host.textContent!.includes("Answer for run-two"));
    expect(host.textContent).not.toContain("Answer for run-one");
    expect(http.mock.calls.some(([url]) => url.endsWith("/runs/run-two"))).toBe(true);
    await click(Array.from(host.querySelectorAll("button")).find(b => b.textContent?.includes("К обзору")) ?? null);
    await waitFor(() => host.querySelectorAll(".cl-history-row").length === 2);
    expect(window.location.search).toBe("");
    expect(host.textContent).not.toContain("Answer for run-two");
    await click(host.querySelectorAll(".cl-history-row")[1]);
    await waitFor(() => host.textContent!.includes("Answer for run-two"));
    expect(window.location.search).toBe("?run=run-two");
    expect(http.mock.calls.every(([, init]) => !init || !("method" in Object(init)) || (init as any).method !== "POST")).toBe(true);
  });
});
