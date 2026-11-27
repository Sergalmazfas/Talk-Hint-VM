import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import express from "express";
import request from "supertest";
import { registerChatGPTIntegration, type IntegrationConfig } from "./routes";
import { Credentials, grantId, type Scope } from "./security";
import { testMarkerStore } from "./testSupport";
import { CALL_APPROVAL_RESOURCE } from "./callApprovalWidget";
import { LEGACY_CALL_APPROVAL_RESOURCES, hostUiSupport, uiResourceLabel } from "./uiResources";
import { legacySecretaryPlan, secretaryInstruction } from "../../shared/callPlan";
import { RetellApi, RetellApiError } from "../secretaryLab/retellApi";
import { SecretaryConversationEngine } from "../secretary/conversationEngine";

vi.mock("../auth", () => ({ authMiddleware: (_req: any, res: any) => res.sendStatus(401) }));
const config: IntegrationConfig = {
  enabled: true, origin: "https://example.test", clientId: "talkhint-chatgpt",
  redirectUri: "https://chatgpt.com/connector_platform_oauth_redirect",
  signingKey: () => "isolated-card-fixture-key-not-a-production-secret",
  outboundEnabled: true,
};
const credentials = new Credentials(config.signingKey, `${config.origin}/api/chatgpt/mcp`);
const input = {
  phoneNumber: "+12025550123", instruction: "Ask for opening hours",
  clientRequestId: "11111111-1111-4111-8111-111111111111",
  voiceProvider: "elevenlabs", translationLanguage: "ru",
};
let app: ReturnType<typeof express>;
let store: ReturnType<typeof testMarkerStore>;
let backend: any;
const ownerAuth = (_req: any, res: any) => res.sendStatus(401);
async function connect(owner = "alice", scopes: Scope[] = ["calls:read", "secretary:start", "offline_access"]) {
  const grant = grantId(config.clientId, scopes);
  await store.put({ id: grant, userId: owner, expiresAt: new Date(Date.now() + 3600_000) });
  return { grant, token: credentials.issue({
    type: "access", sub: owner, grant, client: config.clientId, scopes, exp: Date.now() + 600_000,
  }) };
}
function rpc(method: string, params: object = {}, token?: string) {
  const req = request(app).post("/api/chatgpt/mcp");
  if (token) req.set("Authorization", `Bearer ${token}`);
  return req.send({ jsonrpc: "2.0", id: 1, method, params });
}
async function tool(name: string, args: object, token?: string) {
  return (await rpc("tools/call", { name, arguments: args }, token)).body.result;
}
async function prepare(token: string, extra = {}) {
  const result = await tool("prepare_call", { ...input, ...extra }, token);
  expect(result.isError).toBe(false);
  return result;
}
beforeEach(() => {
  vi.stubGlobal("fetch", vi.fn(() => { throw new Error("No external network in card tests"); }));
  store = testMarkerStore();
  backend = {
    history: vi.fn().mockResolvedValue([]), call: vi.fn(), tasks: vi.fn().mockResolvedValue([]),
    task: vi.fn().mockResolvedValue({ id: "mock-task-1", status: "completed", summary: "Open at nine" }),
    incoming: vi.fn(), start: vi.fn().mockResolvedValue({
      task: { id: "mock-task-1", status: "starting" }, reused: false,
    }),
  };
  app = express();
  app.use(express.json());
  registerChatGPTIntegration(app, config, store, backend, ownerAuth);
});
afterEach(() => { vi.unstubAllGlobals(); vi.useRealTimers(); });

describe("owner decision inside ChatGPT; no external confirmation site", () => {
  it("advertises a self-contained resource and app-only consequential tool", async () => {
    const initialized = await rpc("initialize");
    expect(initialized.body.result.capabilities.resources).toEqual({});
    expect(initialized.body.result.serverInfo.version).toBe("1.7.1");
    const catalog = (await rpc("tools/list")).body.result.tools;
    const preview = catalog.find((t: any) => t.name === "prepare_call");
    expect(preview.inputSchema.properties.voiceProvider).toMatchObject({
      enum: ["openai", "retell"],
    });
    expect(preview._meta.ui.resourceUri).toBe(CALL_APPROVAL_RESOURCE);
    const approval = catalog.find((t: any) => t.name === "confirm_call_from_card");
    expect(approval._meta.ui.visibility).toEqual(["app"]);
    expect(approval._meta["openai/visibility"]).toBe("private");
    expect(approval.annotations).toMatchObject({ readOnlyHint: false, destructiveHint: true, idempotentHint: true });
    const resource = (await rpc("resources/read", { uri: CALL_APPROVAL_RESOURCE })).body.result.contents[0];
    expect(resource.mimeType).toBe("text/html;profile=mcp-app");
    expect(resource.text).toContain("Подтвердить и позвонить");
    expect(resource._meta.ui.csp).toEqual({ connectDomains: [config.origin], resourceDomains: [] });
    expect(resource._meta["openai/widgetCSP"].redirect_domains).toEqual([config.origin]);
    expect((await rpc("resources/read", { uri: "file:///etc/passwd" })).status).toBe(404);
    expect(backend.start).not.toHaveBeenCalled();
  });
  it("keeps cached installed-plugin resource URIs working without new OAuth or a new draft", async () => {
    const current = (await rpc("resources/read", { uri: CALL_APPROVAL_RESOURCE })).body.result.contents[0];
    for (const uri of LEGACY_CALL_APPROVAL_RESOURCES) {
      const reply = await rpc("resources/read", { uri });
      expect(reply.status).toBe(200);
      expect(reply.body.result.contents[0]).toMatchObject({
        uri, mimeType: current.mimeType, text: current.text,
      });
      expect(reply.body.result.contents[0].text).toContain("Подтвердить и позвонить");
    }
    expect((await rpc("resources/templates/list")).body.result.resourceTemplates).toEqual([]);
    const readiness = await request(app).get("/api/chatgpt/readiness");
    expect(readiness.body.ui.compatibleResourceUris).toEqual([...LEGACY_CALL_APPROVAL_RESOURCES]);
    expect(readiness.body.clientId).toBe(config.clientId);
    expect(backend.start).not.toHaveBeenCalled();
  });
  it("never resolves arbitrary resources or logs input-derived secrets in diagnostic labels", async () => {
    const log = vi.spyOn(console, "info").mockImplementation(() => {});
    try {
      for (const uri of ["file:///etc/passwd", "https://attacker.test", "ui://talkhint/call-approval/v99.html",
        "ui://talkhint/call-approval/v3.html?token=must-not-appear"]) {
        expect((await rpc("resources/read", { uri })).status).toBe(404);
        expect(uiResourceLabel(uri)).toBe("unknown");
      }
      await rpc("initialize", { clientInfo: { name: "must-not-appear" }, capabilities: {
        extensions: { "io.modelcontextprotocol/ui": { mimeTypes: ["text/html;profile=mcp-app"] } },
      } });
      expect(JSON.stringify(log.mock.calls)).not.toContain("must-not-appear");
      expect(log.mock.calls.some(([line]) => String(line).includes("ui=advertised"))).toBe(true);
      expect(hostUiSupport({ capabilities: {} })).toBe("not-advertised");
    } finally { log.mockRestore(); }
  });
  it("keeps the capability only in widget metadata and binds the recipient label", async () => {
    const { token } = await connect();
    const result = await prepare(token, { recipient: "Reception" });
    expect(result.structuredContent.call.recipient).toBe("Reception");
    expect(result.structuredContent.confirmationMethod).toBe("inline_card");
    expect(result.structuredContent).not.toHaveProperty("approval_url");
    expect(result.structuredContent).not.toHaveProperty("fallbackUrl");
    const cap = result._meta["talkhint/cardApproval"];
    expect(cap.call.recipient).toBe("Reception");
    expect(JSON.stringify([result.structuredContent, result.content])).not.toContain(cap.approvalToken);
    expect(result.structuredContent).not.toHaveProperty("approvalToken");
    expect(backend.start).not.toHaveBeenCalled();
  });
  it("defaults to native OpenAI and reports the actual model/voice without clone identifiers", async () => {
    const { token } = await connect();
    const { voiceProvider: _ignored, ...draft } = input;
    const result = await tool("prepare_call", draft, token);
    expect(result.isError).toBe(false);
    expect(result.structuredContent.call.voiceProvider).toBe("openai");
    expect(result.structuredContent.execution).toEqual({
      provider: "openai", model: "gpt-live-1", voice: "marin", mode: "native_audio",reasoningModel:"gpt-6.1-sol",
    });
    expect(result.content[0].text).toContain("gpt-live-1");
    expect(result.content[0].text).not.toContain("fallback link");
    expect(backend.start).not.toHaveBeenCalled();
  });
  it("one explicit click starts exactly the signed native parameters; status/result stay readable", async () => {
    const { token } = await connect();
    const result = await prepare(token, { recipient: "Reception" });
    const { confirmation, approvalToken } = result._meta["talkhint/cardApproval"];
    expect((await tool("start_call", { confirmation }, token)).isError).toBe(true);
    expect((await tool("start_call", { confirmation, confirmed: true }, token)).isError).toBe(true);
    expect(backend.start).not.toHaveBeenCalled();
    const start = await tool("confirm_call_from_card", { confirmation, approvalToken, decision: "approve" }, token);
    expect(start.isError).toBe(false);
    expect(start.structuredContent).toMatchObject({ task_id: "mock-task-1", asynchronous: true });
    expect(backend.start).toHaveBeenCalledExactlyOnceWith("alice", {
      ...input, instruction: secretaryInstruction(legacySecretaryPlan(input.instruction, input.phoneNumber)),
    });
    const outcome = await tool("get_task", { id: "mock-task-1" }, token);
    expect(outcome.structuredContent).toMatchObject({ status: "completed", summary: "Open at nine" });
    expect(backend.task).toHaveBeenCalledWith("alice", "mock-task-1", false);
  });
  it("does not accept model-visible confirmation as the hidden capability, chat yes, or altered parameters", async () => {
    const { token } = await connect();
    const result = await prepare(token);
    const cap = result._meta["talkhint/cardApproval"];
    for (const args of [
      { confirmation: cap.confirmation, approvalToken: cap.confirmation, decision: "approve" },
      { confirmation: cap.confirmation, confirmed: true },
      { confirmation: cap.confirmation, approvalToken: cap.approvalToken, decision: "approve", phoneNumber: "+12025550999" },
    ]) expect((await tool("confirm_call_from_card", args, token)).isError).toBe(true);
    const second = await prepare(token, { instruction: "A different goal" });
    expect((await tool("confirm_call_from_card", {
      confirmation: second.structuredContent.confirmation, approvalToken: cap.approvalToken, decision: "approve",
    }, token)).isError).toBe(true);
    expect(backend.start).not.toHaveBeenCalled();
    expect((await request(app).post("/api/chatgpt/tools/confirm_call_from_card")
      .set("Authorization", `Bearer ${token}`).send({ ...cap, decision: "approve" })).status).toBe(404);
  });
  it("denial prevents a later launch or approval using the same card", async () => {
    const { token } = await connect();
    const cap = (await prepare(token))._meta["talkhint/cardApproval"];
    const { call, ...args } = cap;
    expect((await tool("confirm_call_from_card", { ...args, decision: "deny" }, token)).structuredContent.status).toBe("denied");
    expect((await tool("confirm_call_from_card", { ...args, decision: "approve" }, token)).isError).toBe(true);
    expect((await tool("start_call", { confirmation: cap.confirmation }, token)).isError).toBe(true);
    expect(backend.start).not.toHaveBeenCalled();
  });
  it("allows a new card with the same request key after a pre-start 403, without bypassing owner review", async () => {
    const { token } = await connect();
    const first = (await prepare(token))._meta["talkhint/cardApproval"];
    const other = (await prepare(token, { instruction: "A different goal" }))._meta["talkhint/cardApproval"];
    const rejected = await tool("confirm_call_from_card", {
      confirmation: first.confirmation, approvalToken: other.approvalToken, decision: "approve",
    }, token);
    expect(rejected.structuredContent).toMatchObject({
      code: "PLAN_CHANGED", requestNotStarted: true,
    });
    expect(backend.start).not.toHaveBeenCalled();
    const fresh = (await prepare(token))._meta["talkhint/cardApproval"];
    expect(fresh.call.clientRequestId).toBe(input.clientRequestId);
    expect(backend.start).not.toHaveBeenCalled();
    const approved = await tool("confirm_call_from_card", {
      confirmation: fresh.confirmation, approvalToken: fresh.approvalToken, decision: "approve",
    }, token);
    expect(approved.structuredContent.task_id).toBe("mock-task-1");
    expect(backend.start).toHaveBeenCalledExactlyOnceWith("alice", {
      ...input, instruction: secretaryInstruction(legacySecretaryPlan(input.instruction, input.phoneNumber)),
    });
  });
  it("does not advertise safe re-preparation after a 403 from the call backend itself", async () => {
    const { token } = await connect();
    const { call, ...cap } = (await prepare(token))._meta["talkhint/cardApproval"];
    backend.start.mockRejectedValueOnce(Object.assign(new Error("Backend refused"), { status: 403 }));
    const result = await tool("confirm_call_from_card", { ...cap, decision: "approve" }, token);
    expect(result.isError).toBe(true);
    expect(result.structuredContent).toBeUndefined();
    expect(backend.start).toHaveBeenCalledTimes(1);
  });
  it("rejects missing OAuth, wrong owner/grant, read-only scope and revoked grants", async () => {
    const alice = await connect();
    const cap = (await prepare(alice.token))._meta["talkhint/cardApproval"];
    const args = { confirmation: cap.confirmation, approvalToken: cap.approvalToken, decision: "approve" };
    const bob = await connect("bob");
    const another = await connect();
    const readOnly = await connect("alice", ["calls:read"]);
    for (const token of [undefined, bob.token, another.token, readOnly.token]) {
      expect((await tool("confirm_call_from_card", args, token)).isError).toBe(true);
    }
    await store.expire(alice.grant, "alice");
    expect((await tool("confirm_call_from_card", args, alice.token)).isError).toBe(true);
    expect(backend.start).not.toHaveBeenCalled();
  });
  it("rejects expired cards after the access token is refreshed", async () => {
    const { token } = await connect();
    const cap = (await prepare(token))._meta["talkhint/cardApproval"];
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(Date.now() + 601_000);
    const old = credentials.read.bind(credentials);
    // Independently issue a fresh access credential for the same still-active grant.
    vi.setSystemTime(Date.now() - 601_000);
    const claims = old(token, "access");
    vi.setSystemTime(Date.now() + 601_000);
    const refreshed = credentials.issue({ ...claims, exp: Date.now() + 600_000 });
    expect((await tool("confirm_call_from_card", {
      confirmation: cap.confirmation, approvalToken: cap.approvalToken, decision: "approve",
    }, refreshed)).isError).toBe(true);
    expect(backend.start).not.toHaveBeenCalled();
  });
  it("preserves origin protections even with a valid UI capability", async () => {
    const { token } = await connect();
    const { call, ...cap } = (await prepare(token))._meta["talkhint/cardApproval"];
    const r = await request(app).post("/api/chatgpt/mcp").set("Origin", "https://attacker.test")
      .set("Authorization", `Bearer ${token}`).send({ jsonrpc: "2.0", id: 1,
        method: "tools/call", params: { name: "confirm_call_from_card", arguments: { ...cap, decision: "approve" } } });
    expect(r.status).toBe(403);
    expect(backend.start).not.toHaveBeenCalled();
  });
  it("does not expose resources or UI approval in the read-only deployment profile", async () => {
    const readonly = express();
    readonly.use(express.json());
    registerChatGPTIntegration(readonly, { ...config, outboundEnabled: false }, store, backend, ownerAuth);
    const r = await request(readonly).post("/api/chatgpt/mcp")
      .send({ jsonrpc: "2.0", id: 1, method: "tools/list" });
    expect(r.body.result.tools.map((t: any) => t.name)).not.toContain("confirm_call_from_card");
    expect(backend.start).not.toHaveBeenCalled();
  });
});

describe("v7 post-publish offline replay (backend is a mock, never dials)", () => {
  const plan = (letter = "я") => ({
    goal: "Ask for availability", ownerFacts: Array.from({ length: 20 }, () => letter.repeat(500)),
    sayAsk: [letter.repeat(500), letter.repeat(500)], expectedQuestions: [{ q: "Arrival?", answer: null }],
    unknowns: ["Final price"], disclosurePolicy: { allowed: ["Availability"], forbidden: ["Do not pay"] },
    language: "ru", executor: "secretary", targetPhone: "+12025550123", voicemail: "skip",
  });
  async function structured(token: string, clientRequestId: string, value = plan()) {
    backend.isCallPlanOwner = vi.fn().mockResolvedValue(true);
    return tool("prepare_secretary_plan", { plan: value, clientRequestId }, token);
  }
  const decision = (prepared: any) => {
    const { confirmation, approvalToken } = prepared._meta["talkhint/cardApproval"];
    return { confirmation, approvalToken, decision: "approve" };
  };
  it("advertises and preserves an exact opening through separate approval to the existing zero-model live-person path", async () => {
    const { token } = await connect();
    const tools = (await rpc("tools/list")).body.result.tools;
    const schema = tools.find((t: any) => t.name === "prepare_secretary_plan").inputSchema.properties.plan;
    expect(schema.required).not.toContain("secretaryOpening");
    expect(schema.properties.secretaryOpening.required).toEqual(["firstPhrase", "recipient", "address", "phoneSource"]);
    const value = { ...plan(), ownerFacts: [], sayAsk: ["Ask opening hours."], language: "en",
      secretaryOpening: { firstPhrase: "Hi, are you open today?", recipient: "Fixture Grill",
        address: null, phoneSource: null } };
    const prepared = await structured(token, input.clientRequestId, value);
    expect(prepared.isError).toBe(false);
    expect(backend.start).not.toHaveBeenCalled();
    expect(legacySecretaryPlan(prepared.structuredContent.call.instruction, value.targetPhone).secretaryOpening)
      .toEqual(value.secretaryOpening);
    expect((await tool("confirm_call_from_card", decision(prepared), token)).isError).toBe(false);
    expect(backend.start).toHaveBeenCalledTimes(1);
    const saved = backend.start.mock.calls[0][1];
    expect(legacySecretaryPlan(saved.instruction, saved.phoneNumber).secretaryOpening).toEqual(value.secretaryOpening);
    const model = vi.fn(async function* () { throw new Error("No model allowed for the exact opening"); });
    const engine = new SecretaryConversationEngine("fixture-owner", saved.instruction, model, true,
      undefined, [], undefined, undefined, "C", true, true);
    const speech: string[] = [];
    await engine.respond([{ role: "user", content: "Please hold. Press one for hours." }],
      new AbortController().signal, s => speech.push(s));
    expect(speech).toEqual([]);
    expect(model).not.toHaveBeenCalled();
    await engine.respond([{ role: "user", content: "Hello, how may I help you?" }],
      new AbortController().signal, s => speech.push(s));
    expect(speech).toEqual([value.secretaryOpening.firstPhrase]);
    expect(model).not.toHaveBeenCalled();
  });
  it.each([
    { firstPhrase: "", recipient: "Grill", address: null, phoneSource: null },
    { firstPhrase: "x".repeat(501), recipient: "Grill", address: null, phoneSource: null },
    { firstPhrase: "Hello", recipient: "Grill" },
    { firstPhrase: "Hello", recipient: "Grill", address: null, phoneSource: null, approved: true },
  ])("rejects an invalid structured opening without dialing", async secretaryOpening => {
    const { token } = await connect();
    expect((await structured(token, input.clientRequestId, { ...plan(), secretaryOpening })).isError).toBe(true);
    expect(backend.start).not.toHaveBeenCalled();
  });
  it("does not let a changed first phrase reuse another card's approval", async () => {
    const { token } = await connect();
    const base = { ...plan(), secretaryOpening: { firstPhrase: "Hi, are you open today?",
      recipient: "Fixture Grill", address: null, phoneSource: null } };
    const before = await structured(token, input.clientRequestId, base);
    const after = await structured(token, "22222222-2222-4222-8222-222222222222",
      { ...base, secretaryOpening: { ...base.secretaryOpening, firstPhrase: "Hi, what time do you close?" } });
    const oldCard = decision(before), newCard = decision(after);
    expect(oldCard.confirmation).not.toBe(newCard.confirmation);
    const mixed = await tool("confirm_call_from_card",
      { ...oldCard, confirmation: newCard.confirmation }, token);
    expect(mixed.isError).toBe(true);
    expect(backend.start).not.toHaveBeenCalled();
  });
  it.each(["x", "я"])("accepts signed %s plans larger than the old 16000 wire limit without losing fields", async letter => {
    const { token } = await connect();
    const result = await structured(token, input.clientRequestId, plan(letter));
    expect(result.isError).toBe(false);
    const args = decision(result);
    expect(args.confirmation.length).toBeGreaterThan(16000);
    // This is the old CARD_DECISION/credential limit, not the plan's limit.
    expect(JSON.stringify(plan(letter)).length).toBeLessThan(12000);
    expect((await tool("confirm_call_from_card", args, token)).isError).toBe(false);
    const call = backend.start.mock.calls[0][1];
    expect(JSON.parse(call.instruction.split("\n").slice(1).join("\n"))).toEqual(plan(letter));
  });
  it("prepares at 15:02 and 15:04 and accepts the exact earlier card, never the later plan", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(new Date("2026-11-09T21:02:00Z"));
    const { token } = await connect();
    const first = await structured(token, input.clientRequestId);
    vi.setSystemTime(new Date("2026-11-09T21:04:00Z"));
    const second = await structured(token, "22222222-2222-4222-8222-222222222222",
      { ...plan(), goal: "Ask a different question" });
    expect(second.isError).toBe(false);
    expect((await rpc("resources/read", { uri: CALL_APPROVAL_RESOURCE })).status).toBe(200);
    vi.setSystemTime(new Date("2026-11-09T21:04:51Z"));
    expect((await tool("confirm_call_from_card", decision(first), token)).isError).toBe(false);
    expect(backend.start.mock.calls[0][1].clientRequestId).toBe(input.clientRequestId);
  });
  it("rejects mixed card/draft with a clear plan-changed response", async () => {
    const { token } = await connect();
    const first = await structured(token, input.clientRequestId);
    const second = await structured(token, "22222222-2222-4222-8222-222222222222");
    const result = await tool("confirm_call_from_card", {
      ...decision(first), approvalToken: decision(second).approvalToken,
    }, token);
    expect(result.structuredContent).toMatchObject({ code: "PLAN_CHANGED", requestNotStarted: true });
    expect(result.content[0].text).toContain("План изменился");
    expect(backend.start).not.toHaveBeenCalled();
  });
  it("explains expiry with a fresh OAuth credential; never launches", async () => {
    const { token } = await connect();
    const claims = credentials.read(token, "access");
    const prepared = await structured(token, input.clientRequestId);
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(Date.now() + 601000);
    const refreshed = credentials.issue({ ...claims, exp: Date.now() + 600000 });
    const result = await tool("confirm_call_from_card", decision(prepared), refreshed);
    expect(result.structuredContent).toMatchObject({ code: "CREDENTIAL_EXPIRED", requestNotStarted: true });
    expect(result.content[0].text).toContain("Срок подтверждения истёк");
    expect(backend.start).not.toHaveBeenCalled();
  });
  it("logs schema code/field/verified UUID but never arbitrary keys, contents, tokens or phone", async () => {
    const { token } = await connect();
    const prepared = await structured(token, input.clientRequestId);
    const args = decision(prepared);
    const log = vi.spyOn(console, "info").mockImplementation(() => {});
    try {
      const result = await tool("confirm_call_from_card", {
        ...args, decision: "private-invalid-value", "private-key-must-not-appear": "private-value",
      }, token);
      expect(result.structuredContent).toMatchObject({
        code: "INVALID_CARD_ARGUMENTS", fields: expect.arrayContaining([{ field: "decision", rule: "invalid_enum_value" }]),
      });
      const output = JSON.stringify(log.mock.calls);
      expect(output).toContain(input.clientRequestId);
      for (const secret of [args.confirmation, args.approvalToken, "private-invalid-value",
        "private-key-must-not-appear", "private-value", input.phoneNumber, "ownerFacts"])
        expect(output).not.toContain(secret);
      expect(backend.start).not.toHaveBeenCalled();
    } finally { log.mockRestore(); }
  });
  it("rejects tampered HMAC and a credential from another resource", async () => {
    const { token } = await connect();
    const prepared = await structured(token, input.clientRequestId);
    const args = decision(prepared);
    const [prefix, body, signature] = args.confirmation.split(".");
    const foreign = new Credentials(config.signingKey, "https://other.test/api/chatgpt/mcp");
    const signedElsewhere = foreign.issue({ ...credentials.read(args.confirmation, "confirmation") });
    for (const confirmation of [`${prefix}.${body}.${signature[0] === "A" ? "B" : "A"}${signature.slice(1)}`, signedElsewhere]) {
      const result = await tool("confirm_call_from_card", { ...args, confirmation }, token);
      expect(result.isError).toBe(true);
      expect(result.structuredContent.requestNotStarted).toBe(true);
    }
    expect(backend.start).not.toHaveBeenCalled();
  });
  it("preserves the 12000 aggregate bound and strict plan fields", async () => {
    const { token } = await connect();
    for (const value of [
      { ...plan(), ownerFacts: Array.from({ length: 20 }, () => "x".repeat(500)), sayAsk: Array.from({ length: 10 }, () => "x".repeat(500)) },
      { ...plan(), unapprovedPermission: true },
    ]) expect((await structured(token, input.clientRequestId, value as any)).isError).toBe(true);
    expect(backend.start).not.toHaveBeenCalled();
  });
  it("accepts the exact 12000 boundary including native outgoing-source binding", async () => {
    const { token } = await connect();
    const value = plan();
    value.goal += "x".repeat(12000 - JSON.stringify(value).length);
    expect(JSON.stringify(value)).toHaveLength(12000);
    backend.prepare = vi.fn(async (_owner, call) => ({ ...call, voiceProvider: "retell",
      secretaryNumberId: "fixture-line", outgoingContextHash: "a".repeat(64),
      outgoingSummary: { fromNumber: "+12025550124", scope: "personal", personality: null } }));
    const prepared = await structured(token, input.clientRequestId, value);
    expect(prepared.isError).toBe(false);
    const args = decision(prepared);
    const claims = credentials.read(args.confirmation, "confirmation");
    const changedSource = credentials.issue({ ...claims, call: { ...claims.call!, outgoingContextHash: "b".repeat(64) } });
    const mismatch = await tool("confirm_call_from_card", { ...args, confirmation: changedSource }, token);
    expect(mismatch.structuredContent.code).toBe("PLAN_CHANGED");
    expect(backend.start).not.toHaveBeenCalled();
    expect((await tool("confirm_call_from_card", args, token)).isError).toBe(false);
    expect(backend.start.mock.calls[0][1]).toMatchObject({
      outgoingContextHash: "a".repeat(64), secretaryNumberId: "fixture-line", voiceProvider: "retell",
    });
  });
  it("logs backend 400 without claiming the backend was not invoked or leaking its message", async () => {
    const { token } = await connect();
    const prepared = await structured(token, input.clientRequestId);
    backend.start.mockRejectedValueOnce(Object.assign(new Error("private provider data"), { status: 400 }));
    const log = vi.spyOn(console, "info").mockImplementation(() => {});
    try {
      const result = await tool("confirm_call_from_card", decision(prepared), token);
      expect(result.isError).toBe(true);
      expect(result.structuredContent?.requestNotStarted).not.toBe(true);
      const output = JSON.stringify(log.mock.calls);
      expect(output).toContain("backend_start");
      expect(output).toContain(input.clientRequestId);
      expect(output).not.toContain("private provider data");
    } finally { log.mockRestore(); }
  });
  it.each(["list_agents", "get_agent", "unknown_retell", "unknown_error"])(
    "returns bounded %s failure through confirmation, without automatic start retry", async operation => {
      const { token } = await connect();
      const prepared = await structured(token, input.clientRequestId);
      const args = decision(prepared);
      const privateBody = `${input.phoneNumber} ${input.instruction} private-key private-agent-id`;
      const net = { fetch: vi.fn().mockResolvedValue(new Response(privateBody, { status: 400 })), socket: vi.fn() };
      const api = new RetellApi(net);
      // Even with no configured credentials, this fixture performs only injected offline I/O.
      const requestKey = vi.spyOn(api, "request");
      if (operation === "unknown_error")
        backend.start.mockRejectedValue(new Error(privateBody));
      else if (operation === "unknown_retell")
        backend.start.mockRejectedValue(new RetellApiError(400, privateBody, "private-operation", "private-reason"));
      else {
        // Stub credentials only for this injected transport; never read workspace secrets.
        vi.stubEnv("RETELL_API_KEY", "fake-offline-key");
        backend.start.mockImplementation(() => operation === "list_agents" ?
          api.listAgents() : api.inspectAgent("private-agent-id"));
      }
      const log = vi.spyOn(console, "info").mockImplementation(() => {});
      try {
        const result = await tool("confirm_call_from_card", args, token);
        expect(result.isError).toBe(true);
        expect(result.structuredContent?.requestNotStarted).toBeUndefined();
        if (operation === "unknown_error") {
          expect(result.structuredContent).toBeUndefined();
          expect(JSON.stringify(log.mock.calls)).toContain("backend_start");
        } else if (operation === "unknown_retell") {
          expect(result.structuredContent).toMatchObject({
            check: "retell_unknown_operation",
            retell: { operation: "unknown_operation", reason: "unknown_error" },
          });
        } else {
          expect(result.structuredContent).toMatchObject({
            check: `retell_${operation}`, retell: { operation, reason: "invalid_request" },
          });
          expect(result.content[0].text).toContain(operation);
          expect(result.content[0].text).toContain("invalid_request");
          expect(net.fetch).toHaveBeenCalledTimes(1);
          expect(requestKey).toHaveBeenCalledTimes(1);
        }
        expect(result.content[0].text).toContain("не запускайте повторный звонок");
        const output = JSON.stringify([result, log.mock.calls]);
        for (const secret of [input.phoneNumber, input.instruction, args.confirmation, args.approvalToken,
          token, "private-key", "private-agent-id", "fake-offline-key"])
          expect(output).not.toContain(secret);
        expect(backend.start).toHaveBeenCalledTimes(1);
        expect(net.socket).not.toHaveBeenCalled();
      } finally {
        log.mockRestore();
        requestKey.mockRestore();
        vi.unstubAllEnvs();
      }
    });
});
