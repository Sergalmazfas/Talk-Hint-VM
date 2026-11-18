// @vitest-environment jsdom
import React, { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, expect, it, vi } from "vitest";
vi.mock("../../client/src/pages/agata-voice-lab.css", () => ({}));
import AgataVoiceLab from "../../client/src/pages/agata-voice-lab";

let root: Root | undefined, host: HTMLDivElement;
afterEach(async () => {
  await act(async () => root?.unmount());
  host?.remove(); root = undefined; vi.unstubAllGlobals();
});
async function mount() {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  host = document.createElement("div"); document.body.append(host); root = createRoot(host);
  await act(async () => { root!.render(React.createElement(AgataVoiceLab)); });
}
const status = {
  production: { commit: "observed-commit", agentId: "agent_observed", configHash: "config-observed" },
  baseline: { ready: false, issues: ["Not yet an executable copy of production"] },
  paidEnabled: false, model: "gpt-6-sol", voice: "retell-Merritt",
  variants: [{ id: "A", label: "Observed baseline", switches: {} },
    { id: "B", label: "Candidate", switches: {
      firstPhrase: true, simpleReasoning: true, compactInstructions: true, retellTuning: true,
    } }],
  measurement: { firstAudible: "not_verified", recording: false },
  sessions: [], blockers: ["No approved series"],
};
it("loads real page with metadata, correct B switch names and no POST/audio side effects", async () => {
  const net = vi.fn(async (url: string) => new Response(JSON.stringify(url.endsWith("/status") ? status : { revision: 1 })));
  vi.stubGlobal("fetch", net);
  const microphone = vi.fn();
  Object.defineProperty(navigator, "mediaDevices", { configurable: true, value: { getUserMedia: microphone } });
  await mount();
  expect(host.textContent).toContain("observed-commit");
  expect(host.textContent).toContain("Not yet an executable copy");
  expect(host.querySelectorAll('[role="switch"][aria-checked="true"]')).toHaveLength(4);
  const start = Array.from(host.querySelectorAll("button")).find(b => b.textContent?.includes("Запуск недоступен"));
  expect(start?.disabled).toBe(true);
  const selected = host.querySelector('[role="switch"]')!;
  await act(async () => { selected.dispatchEvent(new MouseEvent("click", { bubbles: true })); });
  expect(selected.getAttribute("aria-checked")).toBe("false");
  expect(host.textContent).toContain("Изменён только локальный черновик");
  expect(net).toHaveBeenCalledTimes(2);
  expect(microphone).not.toHaveBeenCalled();
});
it("shows an auth failure rather than substituting fake successful snapshots", async () => {
  vi.stubGlobal("fetch", vi.fn(async () => new Response(JSON.stringify({ error: "Admin access required" }), { status: 403 })));
  await mount();
  expect(host.querySelector('[role="alert"]')?.textContent).toContain("Admin access required");
  expect(host.textContent).not.toContain("observed-commit");
  expect(host.querySelector('[role="switch"]')).toBeNull();
});
it("downloads actual report data from the guarded server, not local draft numbers", async () => {
  const report = { status, result: "No samples", statistics: [], spend: { chargedTests: 0 } };
  const net = vi.fn(async (url: string) => new Response(JSON.stringify(
    url.endsWith("/report") ? report : url.endsWith("/status") ? status : {})));
  vi.stubGlobal("fetch", net);
  let blob: Blob | undefined;
  const urls = { createObjectURL: vi.fn((value: Blob) => { blob = value; return "blob:lab-report"; }),
    revokeObjectURL: vi.fn() };
  Object.defineProperty(URL, "createObjectURL", { configurable: true, value: urls.createObjectURL });
  Object.defineProperty(URL, "revokeObjectURL", { configurable: true, value: urls.revokeObjectURL });
  const click = vi.spyOn(HTMLAnchorElement.prototype, "click").mockImplementation(() => {});
  await mount();
  const download = Array.from(host.querySelectorAll("button")).find(b => b.textContent?.includes("Скачать фактический"));
  await act(async () => { download!.dispatchEvent(new MouseEvent("click", { bubbles: true })); });
  expect(net.mock.calls.some(([url]) => url.endsWith("/report"))).toBe(true);
  expect(blob?.type).toBe("application/json");
  expect(click).toHaveBeenCalledTimes(1);
  expect(urls.revokeObjectURL).toHaveBeenCalledWith("blob:lab-report");
  click.mockRestore();
});
