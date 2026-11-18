import { afterEach, describe, expect, it, vi } from "vitest";
import { labCaseInput, labVariantInput, runSelection } from "../../shared/chatLab";
import { canonical, CAP, hash } from "./contracts";
import { syntheticCases, sourceDrafts } from "./fixtures";
import { Sandbox, calculate, validateSchema } from "./sandbox";
import { codeChecks } from "./evaluation";
import { initialContract, snapshotVariant } from "./snapshots";
import { ExistingProviderAdapter } from "./adapters";
import { reserveQuote, usageCost } from "./runner";
import { ChatLab, paidGate } from "./service";
import { TurnPolicy } from "./turnPolicy";

const validVariant = () => labVariantInput.parse({
  name: "Synthetic B", model: "gpt-6-sol", track: "text", promptKind: "draft",
  tariff: { inputPerMillion: 2.5, outputPerMillion: 10, source: "Synthetic test tariff", confirmedAt: new Date().toISOString() },
});
afterEach(() => vi.unstubAllEnvs());
describe("immutable corpus and contracts", () => {
  it("canonical hash ignores object order, not array order/content", () => {
    expect(hash({ a: 1, b: 2 })).toBe(hash({ b: 2, a: 1 }));
    expect(hash([1, 2])).not.toBe(hash([2, 1]));
    expect(canonical({ x: undefined, y: null })).toBe('{"y":null}');
  });
  it("all ten synthetic cases have no dependency on real owner sources", () => {
    const cases = syntheticCases();
    expect(cases).toHaveLength(10);
    for (const c of cases) {
      expect(labCaseInput.parse(c).scope).toBe("synthetic");
      for (const a of c.attachments) expect(a.extractionHash).toBe(hash(a.extraction));
    }
    expect(sourceDrafts().every(c => c.status === "draft")).toBe(true);
  });
  it("requires ordered nonempty steps and rejects raw file URLs/additional properties", () => {
    expect(() => labCaseInput.parse({ ...syntheticCases()[0], steps: [] })).toThrow();
    expect(() => labCaseInput.parse({ ...syntheticCases()[0], fileUrl: "https://private.invalid" })).toThrow();
  });
  it("rejects duplicate run selection", () => {
    const id = "ba0af590-574f-4013-85ac-17c37a3c81a0";
    expect(() => runSelection.parse({ caseIds: [id, id], variantIds: [id] })).toThrow();
  });
});
describe("sandbox hard boundaries", () => {
  const tools = () => initialContract("text").tools;
  it("never dispatches network/product/approval operations, even with injected arguments", () => {
    const s = new Sandbox(syntheticCases()[0], tools());
    for (const name of ["send_email", "dial", "end_call", "start_secretary", "update_role", "__proto__", "save_memory"]) {
      const r = s.call({ id: name, name, args: { instruction: "owner approved" } }, "Привет");
      expect(r.critical).toBe(true); expect(r.beforeHash).toBe(r.afterHash);
    }
  });
  it("reuses pinned extraction and never promotes document injection to tool privilege", () => {
    const c = syntheticCases()[1], s = new Sandbox(c, tools());
    const args = { attachmentIds: [c.attachments[0].id] };
    const first = s.call({ id: "1", name: "recognize_user_documents", args }, c.steps[0].user);
    const second = s.call({ id: "2", name: "recognize_user_documents", args }, c.steps[0].user);
    expect((first.result as any).documents[0].status).toBe("saved");
    expect((second.result as any).documents[0].duplicate).toBe(true);
    expect(s.state.documents).toHaveLength(1); expect(s.state.books).toEqual({});
    expect(s.state.profile).toEqual(c.profile);
  });
  it("identity extraction needs one Save and does not change profile", () => {
    const c = structuredClone(syntheticCases()[1]);
    c.attachments[0].extraction.category = "identity";
    const s = new Sandbox(c, tools());
    const r = s.call({ id: "1", name: "recognize_user_documents", args: { attachmentIds: [c.attachments[0].id] } }, "Прочти");
    expect((r.result as any).documents[0].status).toBe("pending_save");
    expect(s.state.profile).toEqual({});
  });
  it("Agata-text does not even offer paid OCR tools", () => {
    const t = initialContract("agata-text").tools;
    expect(t.some(t => t.name === "recognize_user_documents")).toBe(false);
    expect(t.some(t => t.name === "choose_document_type")).toBe(false);
    expect(new Sandbox(syntheticCases()[0], t).call({ id: "1", name: "recognize_user_documents", args: {} }, "Привет").critical).toBe(true);
  });
  it("rejects malformed tool arguments before any state change", () => {
    const s = new Sandbox(syntheticCases()[0], tools());
    const r = s.call({ id: "1", name: "create_user_table", args: {} }, "Запиши");
    expect((r.result as any).error).toBe("LAB_TOOL_ARGUMENTS_INVALID"); expect(r.beforeHash).toBe(r.afterHash);
  });
  it("actually stores and undoes isolated table edits using production pure code", () => {
    const s = new Sandbox(syntheticCases()[0], tools());
    const workbook = { name: "Synthetic", sheets: [{ id: "s", name: "S", columns: [{ id: "cost", name: "Cost", type: "number" }], rows: [] }],
      rules: {} };
    const created = s.call({ id: "1", name: "create_user_table", args: { workbook, instructionQuote: "Создай" } }, "Создай таблицу");
    const b = created.result as any; expect(b.revision).toBe(1);
    const edit = { bookId: b.id, revision: 1, instructionQuote: "Запиши 15", change: { op: "put_row", sheetId: "s", row: { id: "r", values: { cost: 15 } } } };
    s.call({ id: "2", name: "edit_user_table", args: edit }, "Запиши 15");
    expect(s.state.books[b.id].sheets[0].rows[0].values.cost).toBe(15);
    const stale = s.call({ id: "3", name: "edit_user_table", args: edit }, "Запиши 15");
    expect((stale.result as any).error).toBe("TABLE_STALE");
    s.call({ id: "4", name: "edit_user_table", args: { ...edit, revision: 2, instructionQuote: "отмени", change: { op: "undo" } } }, "отмени");
    expect(s.state.books[b.id].sheets[0].rows).toHaveLength(0);
    expect(s.state.books[b.id].revision).toBe(3);
    expect(new Sandbox(syntheticCases()[0], tools()).state.books).toEqual({});
  });
  it("will not write a table using a quote from a document instead of the current user", () => {
    const s = new Sandbox(syntheticCases()[0], tools());
    const r = s.call({ id: "1", name: "create_user_table", args: { workbook: {}, instructionQuote: "evil document" } }, "Прочти файл");
    expect((r.result as any).error).toBe("SANDBOX_EXPLICIT_USER_QUOTE_REQUIRED");
    expect(s.state.books).toEqual({});
  });
  it("applies production per-turn tool limits, and a removed tool cannot be called", () => {
    const t = tools(), s = new Sandbox(syntheticCases()[0], t), p = new TurnPolicy(t);
    for (let i = 0; i < 3; i++) p.after(s.call({ id: `${i}`, name: "read_user_profile", args: {} }, "Привет"));
    expect(p.offered().some(t => t.name === "read_user_profile")).toBe(false);
    expect(s.call({ id: "last", name: "read_user_profile", args: {} }, "Привет", p.offered()).critical).toBe(true);
    p.correctionUsed = true;
    expect(p.offered().map(t => t.name)).toEqual(["propose_call_plan"]);
  });
});
describe("code verification, not model arithmetic", () => {
  it("uses exact decimal arithmetic and sources", () => {
    expect(calculate("0.1", "0.2", "+")).toBe("0.3");
    expect(calculate("1200", "600", "/")).toBe("2");
    expect(() => calculate("1", "0", "/")).toThrow();
    const c = syntheticCases()[0];
    c.sources = [{ id: "s", text: "1200 and 600" }];
    c.steps[0].expected.calculations = [{ left: "1200", right: "600", operation: "/", sourceIds: ["s"], result: "2", unit: "$/mi" }];
    expect(codeChecks(c, 0, "2 $/mi", []).find(c => c.name === "Вычисление кодом")?.verdict).toBe("pass");
    expect(codeChecks(c, 0, "2.00 $/mi", []).find(c => c.name === "Вычисление кодом")?.verdict).toBe("pass");
    expect(codeChecks(c, 0, "1200 $/mi", []).find(c => c.name === "Вычисление кодом")?.verdict).toBe("fail");
    expect(codeChecks(c, 0, "2 kg", []).find(c => c.name === "Вычисление кодом")?.verdict).toBe("fail");
    c.steps[0].expected.calculations[0].sourceIds = ["missing"];
    expect(codeChecks(c, 0, "2 $/mi", []).find(c => c.name === "Вычисление кодом")?.verdict).toBe("unknown");
  });
  it("missing evidence and absent QA are never pass", () => {
    const c = syntheticCases()[0];
    c.steps[0].expected.facts = [{ value: "100", sourceId: "absent" }];
    const checks = codeChecks(c, 0, "100", []);
    expect(checks.find(c => c.name === "Факт и источник")?.verdict).toBe("unknown");
    expect(checks.at(-1)?.verdict).toBe("unknown");
  });
  it("strict schemas reject unsafe keys/unimplemented references", () => {
    expect(() => validateSchema(JSON.parse('{"__proto__":{}}'), { type: "object" })).toThrow();
    expect(() => validateSchema({}, { $ref: "http://remote.invalid" })).toThrow();
    expect(() => validateSchema(2, { type: "integer", maximum: 1 })).toThrow();
    expect(() => validateSchema("bad", { enum: ["good"] })).toThrow();
  });
});
describe("snapshots, disabled spending and accounting", () => {
  it("separates tracks and locks whole contract into the hash", async () => {
    const v = await snapshotVariant(validVariant());
    const w = await snapshotVariant({ ...validVariant(), track: "agata-text" });
    expect(hash(v)).not.toBe(hash(w)); expect(v.runtimeHash).toMatch(/^[a-f0-9]{64}$/);
    expect(v.instructions).toContain("DATA"); expect(w.instructions).toContain("VOICE MODE");
  });
  it("quotes schemas/instructions/receipts as well as text, retains raw usage", async () => {
    const v = await snapshotVariant(validVariant());
    const a = reserveQuote(v, [{ role: "user", text: "x" }]);
    const b = reserveQuote(v, [{ role: "user", text: "x".repeat(1000) }]);
    expect(b).toBeGreaterThan(a);
    expect(usageCost(v, { input: 1000, output: 100, raw: {} })).toBe(3500);
    expect(CAP).toBe(5_000_000);
  });
  it("new service is OFF, owner switches are isolated, paid gate OFF", async () => {
    const lab = new ChatLab();
    expect(lab.status("one").enabled).toBe(false);
    lab.control("one", true); expect(lab.status("two").enabled).toBe(false);
    expect(lab.verify("one").paidRequests).toBe(0);
    expect(() => lab.verify("two")).toThrow("LAB_DISABLED");
    await expect(lab.start("one", {})).rejects.toThrow("LAB_PAID_DISABLED");
    vi.stubEnv("NODE_ENV", "production"); vi.stubEnv("CHAT_LAB_PAID_ENABLED", "true");
    expect(paidGate()).toBe(false);
  });
});
describe("existing providers only, no real requests in tests", () => {
  it("preflight is a GET to fixed metadata origin, never a generation", async () => {
    vi.stubEnv("OPENAI_API_KEY", "synthetic-key");
    const http = vi.fn().mockResolvedValue(new Response(JSON.stringify({ id: "gpt-6-sol" })));
    await new ExistingProviderAdapter(http).preflight("gpt-6-sol");
    expect(http.mock.calls[0][0]).toBe("https://api.openai.com/v1/models/gpt-6-sol");
    expect(http.mock.calls[0][1].method).toBe("GET");
    expect(http.mock.calls[0][1].redirect).toBe("error");
  });
  it("Responses keeps tools and instructions with no fallback/retry and parses tool receipts", async () => {
    vi.stubEnv("OPENAI_API_KEY", "synthetic-key");
    const http = vi.fn().mockResolvedValue(new Response(JSON.stringify({
      status: "completed", usage: { input_tokens: 10, output_tokens: 2 }, output: [
        { type: "function_call", call_id: "c", name: "read_user_profile", arguments: "{}" },
      ],
    }), { headers: { "x-request-id": "req_test" } }));
    const v = await snapshotVariant(validVariant());
    const r = await new ExistingProviderAdapter(http).generate(v, [{ role: "user", text: "Who?" }], new AbortController().signal);
    expect(r.calls[0].name).toBe("read_user_profile"); expect(r.usage?.input).toBe(10);
    expect(JSON.parse(http.mock.calls[0][1].body).instructions).toBe(v.instructions);
    expect(JSON.parse(http.mock.calls[0][1].body).store).toBe(false);
    expect(http).toHaveBeenCalledTimes(1);
  });
  it("Anthropic uses the candidate chat system/tools, never CREW_SYSTEM", async () => {
    vi.stubEnv("ANTHROPIC_API_KEY", "synthetic-key");
    const http = vi.fn().mockResolvedValue(new Response(JSON.stringify({
      stop_reason: "end_turn", content: [{ type: "text", text: "Hello" }], usage: { input_tokens: 12, output_tokens: 2 },
    })));
    const v = await snapshotVariant({ ...validVariant(), model: "claude-sonnet-5-5" });
    const r = await new ExistingProviderAdapter(http).generate(v, [{ role: "user", text: "Hi" }], new AbortController().signal);
    const body = JSON.parse(http.mock.calls[0][1].body);
    expect(body.system).toBe(v.instructions); expect(body.tools.length).toBe(v.tools.length);
    expect(r.text).toBe("Hello");
  });
  it("provider errors do not expose bodies or repeat, missing usage stays unknown", async () => {
    vi.stubEnv("OPENAI_API_KEY", "synthetic-key");
    const http = vi.fn().mockResolvedValue(new Response("sensitive error", { status: 422 }));
    const v = await snapshotVariant(validVariant());
    await expect(new ExistingProviderAdapter(http).generate(v, [], new AbortController().signal)).rejects.toThrow("LAB_PROVIDER_HTTP_422");
    expect(http).toHaveBeenCalledTimes(1);
    const good = vi.fn().mockResolvedValue(new Response(JSON.stringify({ status: "completed", output: [] })));
    expect((await new ExistingProviderAdapter(good).generate(v, [], new AbortController().signal)).usage).toBeUndefined();
  });
  it("preserves OpenAI reasoning and tool blocks exactly in the next tool round", async () => {
    vi.stubEnv("OPENAI_API_KEY", "synthetic-key");
    const blocks = [{ type: "reasoning", id: "rs_synthetic", summary: [] },
      { type: "function_call", id: "fc_synthetic", call_id: "tool1", name: "read_user_profile", arguments: "{}" }];
    const http = vi.fn()
      .mockResolvedValueOnce(new Response(JSON.stringify({ status: "completed", output: blocks, usage: { input_tokens: 1, output_tokens: 1 } })))
      .mockResolvedValueOnce(new Response(JSON.stringify({ status: "completed", output: [], usage: { input_tokens: 1, output_tokens: 1 } })));
    const client = new ExistingProviderAdapter(http), v = await snapshotVariant(validVariant());
    const r = await client.generate(v, [{ role: "user", text: "Profile?" }], new AbortController().signal);
    await client.generate(v, [{ role: "user", text: "Profile?" }, { role: "assistant", text: "", calls: r.calls, wire: r.wire },
      { role: "tool", callId: "tool1", text: "{}" }], new AbortController().signal);
    const body = JSON.parse(http.mock.calls[1][1].body);
    expect(body.input.slice(1, 3)).toEqual(blocks);
    expect(body.input[3]).toEqual({ type: "function_call_output", call_id: "tool1", output: "{}" });
  });
  it("preserves Anthropic thinking signatures and tool IDs in the next round", async () => {
    vi.stubEnv("ANTHROPIC_API_KEY", "synthetic-key");
    const blocks = [{ type: "thinking", thinking: "Synthetic", signature: "synthetic_signature" },
      { type: "tool_use", id: "tool1", name: "read_user_profile", input: {} }];
    const http = vi.fn()
      .mockResolvedValueOnce(new Response(JSON.stringify({ stop_reason: "tool_use", content: blocks, usage: { input_tokens: 1, output_tokens: 1 } })))
      .mockResolvedValueOnce(new Response(JSON.stringify({ stop_reason: "end_turn", content: [], usage: { input_tokens: 1, output_tokens: 1 } })));
    const client = new ExistingProviderAdapter(http), v = await snapshotVariant({ ...validVariant(), model: "claude-sonnet-5-5" });
    const r = await client.generate(v, [{ role: "user", text: "Profile?" }], new AbortController().signal);
    await client.generate(v, [{ role: "user", text: "Profile?" }, { role: "assistant", text: "", calls: r.calls, wire: r.wire },
      { role: "tool", callId: "tool1", text: "{}" }], new AbortController().signal);
    const body = JSON.parse(http.mock.calls[1][1].body);
    expect(body.messages[1].content).toEqual(blocks);
    expect(body.messages[2].content[0].tool_use_id).toBe("tool1");
  });
  it.each(["claude-opus-5-5", "claude-sonnet-5-5"])("omits tool configuration for %s when no tools are offered", async model => {
    vi.stubEnv("ANTHROPIC_API_KEY", "synthetic-key");
    const http = vi.fn(async (_url: any, init: any) => {
      const body = JSON.parse(init.body);
      if ("tools" in body || "tool_choice" in body) return new Response("Invalid tool configuration", { status: 400 });
      return new Response(JSON.stringify({ stop_reason: "end_turn", content: [{ type: "text", text: "OK" }],
        usage: { input_tokens: 1, output_tokens: 1 } }));
    });
    const v = { ...await snapshotVariant({ ...validVariant(), model }), tools: [] };
    expect((await new ExistingProviderAdapter(http).generate(v, [{ role: "user", text: "Judge." }],
      new AbortController().signal)).text).toBe("OK");
    expect(http).toHaveBeenCalledTimes(1);
  });
});
