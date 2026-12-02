import { PassThrough } from "node:stream";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { configureHintFox, upgradeHintFox } from "./upgrade";
import { ChatError } from "../contracts";

beforeEach(() => { vi.stubEnv("NODE_ENV", "development"); vi.stubEnv("REPLIT_DEPLOYMENT", "0"); });
afterEach(() => { vi.unstubAllEnvs(); vi.restoreAllMocks(); });
function fixture(identity: any = { id: "owner", owner: true }) {
  const consume = vi.fn(async () => ({})), requireAvailable = vi.fn(async (owner: boolean) => {
    if (!owner) throw new ChatError("OWNER_ONLY", 403);
  }), attach = vi.fn(), identify = vi.fn(async () => identity);
  const validateSessionContract = vi.fn();
  const runtime = { store: { consume }, requireAvailable, attach, validateSessionContract };
  configureHintFox(async () => runtime as any, identify);
  const socket = new PassThrough(); let text = ""; socket.on("data", b => { text += b.toString(); });
  return { consume, requireAvailable, attach, identify, socket, validateSessionContract, text: () => text };
}
describe("HintFox WebSocket authorization before upgrade", () => {
  it.each([
    { headers: { origin: "https://private.invalid", authorization: "Bearer private-bearer", "x-talkhint-voice-token": "private-ticket" },
      status: 400, code: "INVALID_REQUEST" },
    { headers: {}, status: 401, code: "UNAUTHORIZED" },
    { headers: { authorization: "Bearer private-bearer" }, status: 410, code: "TOKEN_EXPIRED_OR_USED" },
  ])("logs a safe $status rejection without leaking handshake values", async ({ headers, status, code }) => {
    const log = vi.spyOn(console, "info").mockImplementation(() => {});
    const f = fixture();
    await upgradeHintFox({ url: "/chat-hintfox-stream", headers } as any, f.socket, Buffer.alloc(0));
    expect(f.text()).toContain(String(status));
    const d = JSON.parse(log.mock.calls.find(x => x[0] === "[HintFox]")![1] as string);
    expect(d).toMatchObject({ event: "ws_upgrade_rejected", httpStatus: status, code });
    expect(JSON.stringify(d)).not.toMatch(/private-|Bearer|https:/);
  });
  it("logs an unexpected 503 by category, never its raw error message", async () => {
    const log = vi.spyOn(console, "info").mockImplementation(() => {});
    const f = fixture(); f.identify.mockRejectedValueOnce(Error("private credential error"));
    await upgradeHintFox({ url: "/chat-hintfox-stream", headers: { authorization: "Bearer private-bearer" } } as any,
      f.socket, Buffer.alloc(0));
    expect(f.text()).toContain("503");
    const d = JSON.parse(log.mock.calls[0][1] as string);
    expect(d).toMatchObject({ httpStatus: 503, code: "HINTFOX_UNAVAILABLE" });
    expect(JSON.stringify(d)).not.toContain("private");
  });
  it.each(["/chat-hintfox-stream?token=secret", "/chat-hintfox-stream/extra"])("rejects URL capabilities %s", async url => {
    const f = fixture(); await upgradeHintFox({ url, headers: {} } as any, f.socket, Buffer.alloc(0));
    expect(f.text()).toContain("400"); expect(f.identify).not.toHaveBeenCalled();
  });
  it("rejects browser-origin WS and missing bearer, without consuming tokens", async () => {
    for (const headers of [{ origin: "https://elsewhere.invalid" }, {}]) {
      const f = fixture();
      await upgradeHintFox({ url: "/chat-hintfox-stream", headers } as any, f.socket, Buffer.alloc(0));
      expect(f.consume).not.toHaveBeenCalled();
    }
  });
  it("requires authenticated owner before token lookup", async () => {
    for (const identity of [undefined, { id: "other", owner: false }]) {
      const f = fixture(identity);
      if (identity === undefined) f.identify.mockResolvedValueOnce(undefined);
      await upgradeHintFox({ url: "/chat-hintfox-stream", headers: { authorization: "Bearer app",
        "x-talkhint-voice-token": "x".repeat(43) } } as any, f.socket, Buffer.alloc(0));
      expect(f.consume).not.toHaveBeenCalled(); expect(f.attach).not.toHaveBeenCalled();
    }
  });
  it("requires independent native release gate even with a valid owner session", async () => {
    const f = fixture(); f.requireAvailable.mockRejectedValueOnce(new ChatError("HINTFOX_DISABLED", 503));
    await upgradeHintFox({ url: "/chat-hintfox-stream", headers: { authorization: "Bearer app",
      "x-talkhint-voice-token": "x".repeat(43) } } as any, f.socket, Buffer.alloc(0));
    expect(f.consume).not.toHaveBeenCalled(); expect(f.text()).toContain("HINTFOX_DISABLED");
    expect(f.text()).not.toContain("Bearer app");
  });
  it("production without pilot flags denies before token authentication or any runtime/provider load", async () => {
    const f = fixture(); vi.stubEnv("REPLIT_DEPLOYMENT", "1");
    vi.stubEnv("HINTFOX_PRODUCTION_OWNER_PILOT",undefined);
    vi.stubEnv("HINTFOX_PRODUCTION_RELEASE_VERIFIED",undefined);
    await upgradeHintFox({ url: "/chat-hintfox-stream", headers: { authorization: "Bearer app" } } as any, f.socket, Buffer.alloc(0));
    expect(f.identify).not.toHaveBeenCalled(); expect(f.text()).toContain("HINTFOX_DISABLED");
  });
});
