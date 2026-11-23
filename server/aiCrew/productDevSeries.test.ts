import { it, expect, vi } from "vitest";
import { z } from "zod";
import { mkdtemp, readFile, writeFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { AnthropicCrewProvider, CREW_SYSTEM, CrewProviderError } from "./anthropic";
import { DevPaidSeries, inspectDevOutput, handoffStop, mariaDevSystem, continuationAuthority, sevaAssignmentInstruction } from "./productDevSeries";

const schema = z.object({ note: z.string().min(1).max(700) }).strict();
const stage = (role = "test") => ({ role, model: "claude-opus-5-5", maxTokens: 900, maxWireBytes: 10000, rate: 4, reserve: 100000 });
const response = (value: any) => ({ model: "claude-opus-5-5", text: JSON.stringify(value),
  usage: { input_tokens: 10, output_tokens: 20 }, stopReason: "end_turn" });
async function fixture(stages = [stage()]) {
  const root = await mkdtemp(join(tmpdir(), "product-series-"));
  const old = join(root, "old-ledger.json"), lock = join(root, "old.lock");
  await writeFile(old, '{"status":"invalid","knownMicroUsd":36160,"held":66970}');
  await writeFile(lock, "old locked");
  const provider = { listModels: vi.fn(), message: vi.fn(async () => response({ note: "x".repeat(958) })) };
  const s = new DevPaidSeries(join(root, "new"), stages, provider);
  await s.start("682-v2-free-test", [old, lock]);
  return { root, old, lock, provider, s };
}
it("a: note 958 passes with length warning, raw is lossless and next role runs", async () => {
  const f = await fixture([stage(), stage("second")]);
  try {
    const out = await f.s.run("test", "{}", "HEAD.06", schema);
    await f.s.run("second", "{}", "HEAD.06", schema);
    await f.s.finish();
    expect(out.note).toHaveLength(958);
    expect(f.s.ledger.entries[0].qualityNotes).toContainEqual({
      path: "note", status: "длинно", characters: 958, message: "длинно, 958 символов" });
    expect(JSON.parse(f.s.ledger.entries[0].raw).note).toBe(out.note);
    expect(f.s.ledger.status).toBe("completed");
    expect(f.provider.message).toHaveBeenCalledTimes(2);
  } finally { await rm(f.root, { recursive: true }); }
});
it("b: wrong department stops before Seva or any downstream request", async () => {
  const f = await fixture([stage("maria-plan"), stage("seva-ack")]);
  f.provider.message.mockResolvedValue(response({ assignedDepartments: ["hint"] }));
  try {
    await expect(f.s.run("maria-plan", "{}", "HEAD.06", z.object({ assignedDepartments: z.array(z.string()) })))
      .rejects.toThrow("WRONG_DEPARTMENT");
    await expect(f.s.run("seva-ack", "{}", "HEAD.06", schema)).rejects.toThrow("SERIES_STOPPED");
    expect(f.s.ledger.knownMicroUsd).toBe(440); expect(f.provider.message).toHaveBeenCalledTimes(1);
  } finally { await rm(f.root, { recursive: true }); }
});
it("c: old invalid series and held reserve do not block a separately authorised $3 series or change old files", async () => {
  const f = await fixture();
  try {
    await f.s.run("test", "{}", "HEAD.06", schema); await f.s.finish();
    expect(f.s.ledger.previousKnownMicroUsd).toBe(36160);
    expect(f.s.ledger.previousUnknownHeldMicroUsd).toBe(66970);
    expect(f.s.ledger.limitMicroUsd).toBe(3000000);
    expect(f.s.ledger.knownMicroUsd).toBe(440); expect(f.s.ledger.oldFilesUnchanged).toBe(true);
    expect(await readFile(f.lock, "utf8")).toBe("old locked");
    expect(await readFile(f.old, "utf8")).toBe('{"status":"invalid","knownMicroUsd":36160,"held":66970}');
    await expect(new DevPaidSeries(f.s.dir, [stage()], f.provider).start("682-v2-free-test", [f.old, f.lock])).rejects.toThrow();
  } finally { await rm(f.root, { recursive: true }); }
});
it.each([{}, { note: 10 }, null])("missing field or wrong type is technical: %j", value => {
  expect(inspectDevOutput(schema, value).technical.length).toBeGreaterThan(0);
});
it("unverified fact continues with an explicit note and no implicit acceptance", async () => {
  const f = await fixture();
  try {
    await f.s.run("test", "{}", "HEAD.06", schema, () => ["FACT_WITHOUT_SOURCE"]);
    expect(f.s.ledger.status).toBe("running");
    expect(f.s.ledger.entries[0].qualityNotes.at(-1).status).toBe("не проверено");
    expect(handoffStop("seva-ack", { department: "secretary", accepted: false })).toBe("SEVA_REFUSED");
    expect(handoffStop("seva-ack", { department: "hint", accepted: true })).toBe("WRONG_DEPARTMENT");
  } finally { await rm(f.root, { recursive: true }); }
});
it("Seva refusal stops the full series and never calls Gleb", async () => {
  const f = await fixture([stage("seva-ack"), stage("gleb")]);
  f.provider.message.mockResolvedValue(response({ department: "secretary", accepted: false, reason: "Нет достаточного входа" }));
  try {
    await expect(f.s.run("seva-ack", "{}", "HEAD.06", z.object({
      department: z.string(), accepted: z.boolean(), reason: z.string(),
    }))).rejects.toThrow("SEVA_REFUSED");
    await expect(f.s.run("gleb", "{}", "HEAD.06", schema)).rejects.toThrow("SERIES_STOPPED");
    expect(f.s.ledger.unstarted).toEqual(["gleb"]); expect(f.provider.message).toHaveBeenCalledTimes(1);
  } finally { await rm(f.root, { recursive: true }); }
});
it.each(["json", "type", "model", "timeout", "http"] as const)("technical %s stops without retry and retains unknown hold", async mode => {
  const f = await fixture();
  if (mode === "timeout" || mode === "http") f.provider.message.mockRejectedValue(new CrewProviderError(
    mode === "timeout" ? "aborted" : "http_rejected", { httpStatus: mode === "http" ? 503 : null, requestId: null }));
  else f.provider.message.mockResolvedValue({ ...response(mode === "type" ? { note: 4 } : { note: "ok" }),
    ...(mode === "json" ? { text: "{" } : {}), ...(mode === "model" ? { model: "other-model" } : {}) });
  try {
    await expect(f.s.run("test", "{}", "HEAD.06", schema)).rejects.toThrow();
    await expect(f.s.run("test", "{}", "HEAD.06", schema)).rejects.toThrow("SERIES_STOPPED");
    expect(f.provider.message).toHaveBeenCalledTimes(1);
    expect(f.s.ledger.unknownHeldMicroUsd).toBe(["model", "timeout", "http"].includes(mode) ? 100000 : 0);
  } finally { await rm(f.root, { recursive: true }); }
});
it("Maria uses HEAD.06 system on the actual HTTP wire; other callers retain generic default", async () => {
  const system = mariaDevSystem({ version: 8, visualPassport: { selectedName: "Мария Соболь", character: {} }, productResponsibilities: {} });
  const fetcher = vi.fn(async () => new Response(JSON.stringify({ model: "claude-opus-5-5",
    usage: { input_tokens: 1, output_tokens: 1 }, content: [{ type: "text", text: "{}" }], stop_reason: "end_turn" })));
  const p = new AnthropicCrewProvider(fetcher as any, () => "dummy-local-key");
  await p.message("claude-opus-5-5", "{}", 900, new AbortController().signal, { schema: {}, system });
  await p.message("claude-opus-5-5", "{}", 900, new AbortController().signal, { schema: {} });
  expect(JSON.parse(fetcher.mock.calls[0][1]!.body as string).system).toBe(system);
  expect(system).toContain("ПЕРВЫЕ ТРИ РЕАЛЬНЫХ"); expect(system).toContain("HEAD.06");
  expect(JSON.parse(fetcher.mock.calls[1][1]!.body as string).system).toBe(CREW_SYSTEM);
});
it("continuation carries $0.044394 inside the $3 group and reuses Maria without a provider call", async () => {
  const f = await fixture([stage("seva-ack")]);
  try {
    const prior = { id: "682-v2-old", status: "stopped_no_retry", failure: "SEVA_REFUSED", limitMicroUsd: 3000000,
      knownMicroUsd: 44394, unknownHeldMicroUsd: 0, entries: [{ role: "maria-plan", status: "done", costMicroUsd: 34516,
        actualModel: "claude-opus-5-5", raw: '{"note":"kept"}', output: { criteriaHash: "same", assignedDepartments: ["secretary"], note: "kept" } }] };
    const authority = continuationAuthority(prior, { criteriaHash: "same" });
    expect(authority.limitMicroUsd).toBe(2955606);
    const next = new DevPaidSeries(join(f.root, "continued"), [stage("seva-ack")], f.provider);
    await next.start("682-v2-continued", [f.old, f.lock], authority);
    expect(next.ledger.continuation.reusedReceipt.raw).toBe(prior.entries[0].raw);
    expect(next.ledger.continuation.reusedMariaChargedAgain).toBe(false);
    expect(next.ledger.limitMicroUsd).toBe(2955606);
    expect(next.ledger.unstarted).toEqual(["seva-ack"]);
    expect(f.provider.message).not.toHaveBeenCalled();
    const forbidden = new DevPaidSeries(join(f.root, "bad"), [stage("maria-plan")], f.provider);
    await expect(forbidden.start("682-v2-bad", [f.old], authority)).rejects.toThrow("SERIES_PREFLIGHT");
    for (const patch of [{ unknownHeldMicroUsd: 1 }, { failure: "aborted" }])
      expect(() => continuationAuthority({ ...prior, ...patch }, { criteriaHash: "same" })).toThrow("CONTINUATION_SOURCE_INVALID");
    expect(sevaAssignmentInstruction).toContain("НЕ результат");
    expect(sevaAssignmentInstruction).toContain("НЕ требуются");
    expect(sevaAssignmentInstruction).toContain("accepted=false");
  } finally { await rm(f.root, { recursive: true }); }
});
