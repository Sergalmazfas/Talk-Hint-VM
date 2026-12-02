import { EventEmitter } from "node:events";
import { randomUUID } from "node:crypto";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { PassThrough } from "node:stream";
import { HintFoxLiveTransport } from "./transport";
import { DevLiveClient } from "../../secretaryLab/devLiveClient";
import { hintFoxEnvironment, liveConfig, requireHintFoxAccess, voiceContract } from "./policy";
import { releaseReady } from "./release";
import { configureHintFox, upgradeHintFox } from "./upgrade";
import { HintFoxRuntime } from "./runtime";
import { HintFoxSession } from "./session";

function prod() {
  vi.stubEnv("NODE_ENV", "production"); vi.stubEnv("REPLIT_DEPLOYMENT", "1");
  vi.stubEnv("HINTFOX_PRODUCTION_OWNER_PILOT", "true");
  vi.stubEnv("HINTFOX_PRODUCTION_RELEASE_VERIFIED", "true");
  vi.stubEnv("BENCHMARK_ADMIN_EMAILS", "owner@example.invalid");
  vi.stubEnv("OPENAI_API_KEY", "offline-fixture-not-a-real-key");
}
beforeEach(prod);
afterEach(() => { vi.restoreAllMocks(); vi.unstubAllEnvs(); vi.useRealTimers(); });
class Socket extends EventEmitter {
  readyState = 1; bufferedAmount = 0; sent: any[] = [];
  send(raw: string) { this.sent.push(JSON.parse(raw)); }
  close() { this.readyState = 3; this.emit("close"); }
  terminate() { this.close(); }
}
describe("Production HintFox isolated permission, offline sockets", () => {
  it("uses bundled reconciled evidence plus both flags, no ignored Dev file", async () => {
    const read = vi.fn(async () => { throw Error("No local files on deployment"); });
    expect(await releaseReady(read)).toBe(true); expect(read).not.toHaveBeenCalled();
    for (const key of ["HINTFOX_PRODUCTION_OWNER_PILOT", "HINTFOX_PRODUCTION_RELEASE_VERIFIED"]) {
      vi.stubEnv(key, "false");
      expect(await releaseReady(read)).toBe(false);
      expect(() => requireHintFoxAccess()).toThrow("HINTFOX_DISABLED");
      vi.stubEnv(key, "true");
    }
  });
  it.each([undefined,"development","production"])("recognizes deployment=1 with NODE_ENV=%s, including bundled release evidence", async nodeEnv => {
    vi.stubEnv("NODE_ENV",nodeEnv);
    vi.stubEnv("REPLIT_DEPLOYMENT","1");
    expect(hintFoxEnvironment()).toBe("production");
    expect(() => requireHintFoxAccess()).not.toThrow();
    expect(voiceContract()).toEqual({environment:"production",contractVersion:2,
      clientRevisionRequired:9,ownerPilot:true});
    const read=vi.fn(async()=>{throw Error("No Dev files on production");});
    expect(await releaseReady(read)).toBe(true);
    expect(read).not.toHaveBeenCalled();
    const runtime=new HintFoxRuntime({} as any);
    vi.spyOn(runtime.store,"refreshBudget").mockResolvedValue({
      blockedByUnknown:false,remainingMicroUsd:5_000_000,activeSession:false,
    } as any);
    expect(await runtime.capability(true,"owner")).toMatchObject({
      environment:"production",contractVersion:2,ownerPilot:true,available:true,
    });
  });
  it.each(["HINTFOX_PRODUCTION_OWNER_PILOT","HINTFOX_PRODUCTION_RELEASE_VERIFIED"])("requires %s even when NODE_ENV is missing on deployment",async flag=>{
    vi.stubEnv("NODE_ENV",undefined);vi.stubEnv("REPLIT_DEPLOYMENT","1");
    vi.stubEnv(flag,undefined);
    expect(hintFoxEnvironment()).toBe("production");
    expect(() => requireHintFoxAccess()).toThrow("HINTFOX_DISABLED");
    expect(voiceContract().ownerPilot).toBe(false);
    const read=vi.fn(async()=>{throw Error("No Dev files");});
    expect(await releaseReady(read)).toBe(false);expect(read).not.toHaveBeenCalled();
  });
  it("does not treat an undeployed unknown/test environment as production", () => {
    vi.stubEnv("REPLIT_DEPLOYMENT","0");vi.stubEnv("NODE_ENV",undefined);
    expect(() => hintFoxEnvironment()).toThrow("DEV_ONLY");
    vi.stubEnv("NODE_ENV", "test"); expect(() => requireHintFoxAccess()).toThrow("DEV_ONLY");
  });
  it("keeps a deployment without either pilot flag disabled, not DEV_ONLY",async()=>{
    vi.stubEnv("NODE_ENV",undefined);vi.stubEnv("REPLIT_DEPLOYMENT","1");
    vi.stubEnv("HINTFOX_PRODUCTION_OWNER_PILOT",undefined);
    vi.stubEnv("HINTFOX_PRODUCTION_RELEASE_VERIFIED",undefined);
    expect(() => requireHintFoxAccess()).toThrow("HINTFOX_DISABLED");
    expect(await new HintFoxRuntime({} as any).capability(true,"owner")).toMatchObject({
      environment:"production",ownerPilot:false,available:false,reason:"HINTFOX_DISABLED",
    });
  });
  it("does not open Secretary/Translator/default Live even with both pilot flags ON", () => {
    const factory = vi.fn();
    const defaultTransport = new DevLiveClient(liveConfig("en", {}), () => {}, factory);
    expect(() => defaultTransport.connect()).toThrow("LIVE_DEV_ONLY");
    expect(factory).not.toHaveBeenCalled();
  });
  it.each([false, true])("checks HintFox owner=%s before socket construction", async owner => {
    const socket = new Socket(), factory = vi.fn(() => socket as any);
    const c = liveConfig("en", {});
    const client = new HintFoxLiveTransport(c, () => {}, owner, factory);
    expect(factory).not.toHaveBeenCalled();
    if (!owner) {
      expect(() => client.connect()).toThrow("OWNER_ONLY"); expect(factory).not.toHaveBeenCalled(); return;
    }
    const connected = client.connect();
    socket.emit("open"); socket.emit("message", Buffer.from(JSON.stringify({ type: "session.started", session: c })));
    await connected;
    expect(socket.sent[0]).toEqual({ type: "session.start", session: c });
    const closed = client.close();
    socket.emit("message", Buffer.from(JSON.stringify({ type: "session.closed", usage: { seconds: 1 } })));
    expect(await closed).toBe(true); expect(factory).toHaveBeenCalledOnce();
  });
  it("rechecks switches/config at connect; no fallback model or different voice", () => {
    const factory = vi.fn(), c = liveConfig("en", {});
    const client = new HintFoxLiveTransport(c, () => {}, true, factory);
    vi.stubEnv("HINTFOX_PRODUCTION_OWNER_PILOT", "false");
    expect(() => client.connect()).toThrow("HINTFOX_DISABLED");
    vi.stubEnv("HINTFOX_PRODUCTION_OWNER_PILOT", "true");
    expect(() => new HintFoxLiveTransport({ ...c, model: "gpt-live-1" }, () => {}, true, factory).connect())
      .toThrow("SCOPE_MISMATCH");
    expect(factory).not.toHaveBeenCalled();
  });
  it("requires live owner auth before WS ticket lookup and validates persisted contract", async () => {
    const runtime = new HintFoxRuntime({} as any, async () => true);
    const consume = vi.spyOn(runtime.store, "consume").mockResolvedValue({ evidence: { contractVersion: 1 } });
    const attach = vi.spyOn(runtime, "attach").mockImplementation(() => {});
    for (const owner of [false, true]) {
      configureHintFox(async () => runtime, async () => ({ id: "user", owner }));
      const socket = new PassThrough(); let response = ""; socket.on("data", b => { response += b; });
      await upgradeHintFox({ url: "/chat-hintfox-stream", headers: { authorization: "Bearer offline",
        "x-talkhint-voice-token": "x".repeat(43) } } as any, socket, Buffer.alloc(0));
      expect(response).toContain(owner ? "CLIENT_UPGRADE_REQUIRED" : "OWNER_ONLY");
    }
    expect(consume).toHaveBeenCalledOnce(); expect(attach).not.toHaveBeenCalled();
  });
  it("keeps development v1 contract even when production flags are true", () => {
    vi.stubEnv("NODE_ENV", "development"); vi.stubEnv("REPLIT_DEPLOYMENT", "0");
    expect(voiceContract()).toEqual({ environment: "development", contractVersion: 1,
      clientRevisionRequired: 8, ownerPilot: false });
  });
  it("revalidates owner after upgrade before provider start; no paid attempt for revoked owner", async () => {
    const query = vi.fn(async () => ({ rows: [{ email: "not-owner@example.invalid" }] }));
    const factory = vi.fn(), runtime = new HintFoxRuntime({ query } as any, async () => true, factory);
    const finish = vi.spyOn(runtime.store, "finish").mockResolvedValue();
    vi.spyOn(runtime.store, "own").mockResolvedValue({ state: "ended", evidence: {} } as any);
    const ws = new Socket(), id = randomUUID();
    runtime.attach(ws as any, { id, user_id: "user", evidence: { contractVersion: 2 } });
    ws.emit("message", Buffer.from(JSON.stringify({ type: "start", contractVersion: 2, sessionId: id })), false);
    for (let i = 0; i < 60; i++) await Promise.resolve();
    expect(factory).not.toHaveBeenCalled(); expect(finish).toHaveBeenCalled();
  });
  it("starts v2 with same PCM protocol and closes active session after a switch is OFF", async () => {
    vi.useFakeTimers();
    const row: any = { id: randomUUID(), user_id: "user", conversation_id: randomUUID(),
      evidence: { contractVersion: 2, language: "en" } };
    const ws = new Socket(), store = { context: vi.fn(async () => ({})), markAttempt: vi.fn(async () => {}),
      active: vi.fn(async () => {}), saveMessage: vi.fn(), finish: vi.fn(async () => {}),
      own: vi.fn(async () => ({ state: "ended", evidence: {} })) };
    let receive!: (e: any) => void;
    const peer = { connect: vi.fn(async () => {}), send: vi.fn(), close: vi.fn(async () => {
      receive({ type: "session.closed", usage: { seconds: 1 } }); return true;
    }) };
    const factory = vi.fn((_c, cb) => { receive = cb; return peer; });
    const session = new HintFoxSession(row, ws as any, store as any, factory, async () => requireHintFoxAccess());
    session.attach();
    ws.emit("message", Buffer.from(JSON.stringify({ type: "start", sessionId: row.id, contractVersion: 2 })), false);
    for (let i = 0; i < 70; i++) await Promise.resolve();
    expect(ws.sent.find(e => e.type === "ready")).toMatchObject({ contractVersion: 2, environment: "production",
      ownerPilot: true, model: "gpt-live-1.1", voice: "marin" });
    vi.stubEnv("HINTFOX_PRODUCTION_OWNER_PILOT", "false");
    await vi.advanceTimersByTimeAsync(1001);
    expect(peer.close).toHaveBeenCalledOnce();
    expect(ws.sent).toContainEqual(expect.objectContaining({ type: "error", code: "HINTFOX_ACCESS_REVOKED" }));
    expect(factory).toHaveBeenCalledOnce();
  });
});
