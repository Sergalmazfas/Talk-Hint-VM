import { afterEach, expect, it, vi } from "vitest";
import { LIVE_V2_ID, LIVE_V2_STYLE, withLiveV2Style } from "./liveV2";
import { rehearsalVersions } from "./catalog";
import { phoneRolloutInput } from "../secretary/phoneRollout";
afterEach(() => vi.unstubAllEnvs());
it("keeps the owner's concise opening, no-recap, identity and transfer rules in the style paragraph", () => {
  expect(LIVE_V2_STYLE).toContain("12 слов");
  expect(LIVE_V2_STYLE).toContain("Hi, is this Walmart?");
  expect(LIVE_V2_STYLE).toContain("и жди ответа");
  expect(LIVE_V2_STYLE).toContain("только после «да» или когда спросят");
  expect(LIVE_V2_STYLE).toContain("Не пересказывай услышанные факты");
  expect(LIVE_V2_STYLE).toContain("I'm Sergey's assistant");
  expect(LIVE_V2_STYLE).toContain("После перевода к другому человеку не представляйся заново");
});
it("retains v1 and adds isolated v2 with no v1 behavior flags", () => {
  vi.stubEnv("NODE_ENV", "development"); vi.stubEnv("REPLIT_DEPLOYMENT", "");
  const versions = rehearsalVersions();
  expect(versions.some(v => v.id === "manners-v1")).toBe(true);
  expect(versions.find(v => v.id === LIVE_V2_ID)).toMatchObject({
    durationSeconds: 300, productionRules: true, speed: "C", waiting: false, manners: false, noLoop: false,
  });
  expect(phoneRolloutInput.safeParse({ revision: 0, variant: LIVE_V2_ID }).success).toBe(false);
});
it("passes every first token through untouched — no Got-it, language or waiting filters", async () => {
  const controller = new AbortController();
  let release!: () => void;
  const wait = new Promise<void>(r => { release = r; });
  const input = [{ role: "user" as const, content: "Hello" }];
  const wrapped = withLiveV2Style(async function* (request) {
    expect(request.instructions).toBe("base\n\n" + LIVE_V2_STYLE);
    expect(request.input).toBe(input);
    expect(request.signal).toBe(controller.signal);
    yield { type: "text", text: "Got" };
    await wait;
    yield { type: "text", text: " it. Which model?" };
    yield { type: "complete", output: [], tools: [] };
  });
  const iterator = wrapped({ instructions: "base", input, signal: controller.signal })[Symbol.asyncIterator]();
  expect(await iterator.next()).toMatchObject({ value: { type: "text", text: "Got" } });
  release();
  expect(await iterator.next()).toMatchObject({ value: { type: "text", text: " it. Which model?" } });
  expect(await iterator.next()).toMatchObject({ value: { type: "complete" } });
});
