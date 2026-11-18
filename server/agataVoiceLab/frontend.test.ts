// @vitest-environment jsdom
import React, { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, expect, it, vi } from "vitest";
vi.mock("../../client/src/pages/agata-voice-lab.css", () => ({}));
import AgataVoiceLab from "../../client/src/pages/agata-voice-lab";

let root: Root | undefined, host: HTMLDivElement;
afterEach(async () => {
  await act(async () => root?.unmount());
  host?.remove(); root = undefined; vi.unstubAllGlobals(); vi.restoreAllMocks();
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
function installBrowserAudio() {
  const track = { stop: vi.fn(), addEventListener: vi.fn() };
  const getUserMedia = vi.fn(async () => ({ getTracks: () => [track] } as unknown as MediaStream));
  const media = new EventTarget() as EventTarget & { getUserMedia: typeof getUserMedia };
  media.getUserMedia = getUserMedia;
  Object.defineProperty(navigator, "mediaDevices", { configurable: true, value: media });
  const visibility = vi.spyOn(document, "visibilityState", "get").mockReturnValue("visible");
  const ctx = { state: "running", resume: vi.fn(async () => {}), close: vi.fn(async () => {}),
    createAnalyser: () => ({ fftSize: 1024, disconnect: vi.fn(),
      getFloatTimeDomainData: (samples: Float32Array) => samples.fill(0) }),
    createMediaStreamSource: () => ({ connect: vi.fn(), disconnect: vi.fn() }),
  };
  const ctor = vi.fn(function () { return ctx; });
  vi.stubGlobal("AudioContext", ctor);
  vi.stubGlobal("requestAnimationFrame", vi.fn(() => 1));
  vi.stubGlobal("cancelAnimationFrame", vi.fn());
  return { track, getUserMedia, visibility, media, ctx, ctor };
}
const button = (name: string) => Array.from(host.querySelectorAll("button")).find(b => b.textContent?.includes(name))!;
it("requires an explicit local microphone click and releases the actual stream on Stop without POST or SDK", async () => {
  const audio = installBrowserAudio();
  const net = vi.fn(async (url: string) => new Response(JSON.stringify(url.endsWith("/status") ? status : {})));
  vi.stubGlobal("fetch", net);
  await mount();
  expect(audio.ctor).not.toHaveBeenCalled();
  expect(audio.getUserMedia).not.toHaveBeenCalled();
  expect(button("Тихий тестовый тон").disabled).toBe(true);
  await act(async () => { button("Начать · максимум").click(); });
  expect(audio.getUserMedia).toHaveBeenCalledOnce();
  expect(host.textContent).toContain("Проверка идёт");
  expect(button("Тихий тестовый тон").disabled).toBe(false);
  await act(async () => { button("Остановить").click(); });
  expect(audio.track.stop).toHaveBeenCalledOnce();
  expect(audio.ctx.close).toHaveBeenCalledOnce();
  expect(net).toHaveBeenCalledTimes(2);
  expect(button("Запуск недоступен").disabled).toBe(true);
});
it("stops local capture when hidden and does not resume on visibility return", async () => {
  const audio = installBrowserAudio();
  vi.stubGlobal("fetch", vi.fn(async (url: string) => new Response(JSON.stringify(url.endsWith("/status") ? status : {}))));
  await mount();
  await act(async () => { button("Начать · максимум").click(); });
  await act(async () => {
    audio.visibility.mockReturnValue("hidden"); document.dispatchEvent(new Event("visibilitychange"));
  });
  expect(audio.track.stop).toHaveBeenCalledOnce();
  await act(async () => {
    audio.visibility.mockReturnValue("visible"); document.dispatchEvent(new Event("visibilitychange"));
  });
  expect(audio.getUserMedia).toHaveBeenCalledOnce();
});
it("cleans up a permission grant after closing the panel, without reopening or network requests", async () => {
  const audio = installBrowserAudio();
  let grant!: (stream: MediaStream) => void;
  audio.getUserMedia.mockReturnValueOnce(new Promise(resolve => { grant = resolve; }));
  const net = vi.fn(async (url: string) => new Response(JSON.stringify(url.endsWith("/status") ? status : {})));
  vi.stubGlobal("fetch", net);
  await mount();
  await act(async () => { button("Начать · максимум").click(); });
  expect(audio.getUserMedia).toHaveBeenCalledOnce();
  await act(async () => { root!.unmount(); root = undefined; });
  await act(async () => { grant({ getTracks: () => [audio.track] } as unknown as MediaStream); });
  expect(audio.track.stop).toHaveBeenCalledOnce(); expect(audio.ctx.close).toHaveBeenCalledOnce();
  expect(net).toHaveBeenCalledTimes(2);
});
it("compiles source only on the free action and never enables live Start", async () => {
  let prepared = false;
  const manifest = { commit: "observed-commit", codeHash: "compiled-code-hash", closureHash: "frozen-closure-hash",
    bytes: 160000, files: [{ path: "server/chat/provider.ts", hash: "hash" }], packages: [{ path: "node_modules/openai", version: "1" }],
    executionInstalled: false, productionEquivalent: false, note: "Compiled but not installed" };
  const net = vi.fn(async (url: string, init?: RequestInit) => {
    if (url.endsWith("/prepare-baseline")) {
      expect(init?.method).toBe("POST"); expect(init?.body).toBe("{}");
      expect((init?.headers as Record<string, string>)["X-Agata-Voice-Lab"]).toBe("1");
      prepared = true; return new Response(JSON.stringify({ manifest }));
    }
    return new Response(JSON.stringify(url.endsWith("/status") ? { ...status, baseline: {
      ...status.baseline, compilation: { manifest: prepared ? manifest : null, compiling: false, error: null },
    } } : {}));
  });
  vi.stubGlobal("fetch", net);
  await mount();
  expect(prepared).toBe(false);
  const prepare = button("Подготовить бесплатно");
  expect(prepare).toBeDefined();
  await act(async () => { prepare!.click(); });
  expect(host.textContent).toContain("compiled-code-hash");
  expect(host.textContent).toContain("frozen-closure-hash");
  expect(host.textContent).toContain("Compiled but not installed");
  expect(button("Запуск недоступен").disabled).toBe(true);
});
