import { describe, expect, it, vi } from "vitest";
import express from "express";
import request from "supertest";
import { randomUUID, createHash } from "node:crypto";
import { initialModel } from "../projectModel/seed";
import { applyCommand } from "../projectModel/domain";
import { buildCompanyStructure } from "../../shared/companyStructure";
import { defaultOperatingModel } from "../../shared/operatingModelTemplate";
import { productBookDocumentId, productBookMarker, readProductBook } from "../../shared/productBook";
import type { ModelCommand } from "../../shared/projectModel";
import { assertTransactionBatch } from "../projectModel/transactionBatch";
import { ModelError } from "../projectModel/modelError";
import { ProductCrewService } from "./service";
import { registerProductCrew } from "./routes";
import { ProductCrewOAuth } from "./oauth";
import { passportV16Approval, passportV16DocumentText } from "./approvedPassportV16";
import { approvedPassportV16Text } from "./approvedPassportV16Text";

// Synthetic v15, not a private production snapshot. Only this fixture's digest
// is substituted; approved v16 and every other hash use the real SHA-256.
const fixtureText = vi.hoisted(() => '<!-- TALKHINT-PRODUCT-BOOK-V2 -->\n{"version":15,"features":[],"previousPassport":""}');
vi.mock("node:crypto", async (original) => {
  const actual = await original<typeof import("node:crypto")>();
  return { ...actual, createHash: (...args: Parameters<typeof actual.createHash>) => {
    const hash = actual.createHash(...args);
    const update = hash.update.bind(hash), digest = hash.digest.bind(hash);
    let text = "";
    hash.update = ((input: any, encoding: any) => {
      text += String(input); update(input, encoding); return hash;
    }) as typeof hash.update;
    hash.digest = ((encoding: any) => text === fixtureText && encoding === "hex"
      ? "c83f6aa285c6a3d962b1941327513897ed615439b816abf45e1d618e8d65cc35"
      : digest(encoding)) as typeof hash.digest;
    return hash;
  } };
});
function host() {
  let state = applyCommand(initialModel(), { type: "saveOperatingModel", baseVersion: 0,
    data: buildCompanyStructure(defaultOperatingModel()) }, "owner");
  state = applyCommand(state, { type: "createDocument", id: productBookDocumentId, title: "Old v15",
    text: fixtureText, url: "", elementIds: [] }, "owner");
  let writes = 0, failCommit = false;
  const repo = {
    read: vi.fn(async (owner: string) => {
      if (owner !== "owner") throw new ModelError(403, "Scope denied");
      return structuredClone(state);
    }),
    update: vi.fn(async () => { throw Error("single write forbidden"); }),
    updateMany: vi.fn(async (owner: string, revision: number, commands: ModelCommand[], hypothesis = "new-country") => {
      if (owner !== "owner") throw new ModelError(403, "Scope denied");
      if (revision !== state.revision) throw new ModelError(409, "Stale");
      assertTransactionBatch(owner, revision, commands, hypothesis);
      const next = commands.reduce((s, c) => applyCommand(s, c, owner), state);
      if (failCommit) throw Error("Simulated transaction rollback");
      state = next; writes++;
      return structuredClone(state);
    }),
  };
  const service = new ProductCrewService(repo, { production: true, approvedPassportWrite: true });
  const args = () => ({ revision: state.revision, requestId: randomUUID(),
    documentHash: passportV16Approval.sourceHash, approvedTextHash: passportV16Approval.approvedTextHash,
    approvedDocumentHash: passportV16Approval.approvedDocumentHash,
    ownerDecisionRef: passportV16Approval.ownerDecisionRef,
    reason: "Сохранить утверждённый v16 и неизменный архив v15" });
  return { repo, service, args, state: () => state, writes: () => writes,
    mutate: (c: ModelCommand) => { state = applyCommand(state, c, "owner"); },
    rollback: () => { failCommit = true; } };
}
const tool = "save_approved_passport_v16" as const;
describe("fixed owner-approved product passport v16", () => {
  it("pins the verbatim owner text, stays below 20000 characters and opens in the existing book reader", () => {
    expect(createHash("sha256").update(approvedPassportV16Text).digest("hex")).toBe(passportV16Approval.approvedTextHash);
    expect(createHash("sha256").update(passportV16DocumentText()).digest("hex")).toBe(passportV16Approval.approvedDocumentHash);
    const text = passportV16DocumentText();
    expect(text.length).toBeLessThanOrEqual(20_000);
    expect(text).toContain("Утверждённый владельцем снимок; записан в new-country.");
    expect(text).not.toContain("Не записан в new-country.");
    const book = readProductBook({ text } as any)!;
    expect(book.version).toBe(16);
    expect(book.features.map(f => f.id)).toEqual(["secretary", "hint", "translator", "copilot", "chat", "ios"]);
    expect(book.features.find(f => f.id === "ios")!.actual).toContain("6a4fe3a");
    expect(book.previousPassport).toContain(passportV16Approval.archiveId);
    expect(book.previousPassport).not.toContain(productBookMarker);
    expect(book.archiveRef).toMatchObject({ version: 15, sha256: passportV16Approval.sourceHash });
  });
  it("archives exact v15, replaces only the current passport and adds a receipt in one three-command transaction", async () => {
    const h = host(), before = structuredClone(h.state()), a = h.args();
    const result = await h.service.call("owner", tool, a);
    expect(result.saved).toBe(true); expect(result.launched).toBe(false);
    expect(h.writes()).toBe(1);
    const batch = h.repo.updateMany.mock.calls[0][2];
    expect(batch.map(c => c.type)).toEqual(["createDocument", "saveDocument", "createElement"]);
    expect(h.state().documents.find(d => d.id === passportV16Approval.archiveId)!.text).toBe(fixtureText);
    expect(readProductBook(h.state().documents.find(d => d.id === productBookDocumentId))!.version).toBe(16);
    expect(h.state().operatingModel).toEqual(before.operatingModel);
    expect(h.state().elements).toHaveLength(before.elements.length + 1);
    expect(JSON.parse(result.record.details.evidence)).toMatchObject({
      beforeVersion: 15, afterVersion: 16, beforeHash: passportV16Approval.sourceHash,
      archiveId: passportV16Approval.archiveId, approvedTextHash: passportV16Approval.approvedTextHash,
      afterHash: createHash("sha256").update(passportV16DocumentText()).digest("hex"),
    });
    expect(h.state().revision).toBe(before.revision + 3);
    const archive = await h.service.call("owner", "get_document", { documentId: passportV16Approval.archiveId });
    const current = await h.service.call("owner", "get_document", { documentId: productBookDocumentId });
    expect(archive.snapshotHash).toBe(passportV16Approval.sourceHash);
    expect(current.text).toBe(passportV16DocumentText());
  });
  it("returns the receipt on identical retries, including a fresh revision; rejects reuse with changed content", async () => {
    const h = host(), a = h.args();
    await h.service.call("owner", tool, a);
    expect((await h.service.call("owner", tool, a)).replayed).toBe(true);
    expect((await h.service.call("owner", tool, { ...a, revision: h.state().revision })).replayed).toBe(true);
    expect(h.writes()).toBe(1);
    await expect(h.service.call("owner", tool, { ...a, approvedTextHash: "0".repeat(64) })).rejects.toMatchObject({ status: 400 });
  });
  it("rejects a second operation rather than creating another archive or version", async () => {
    const h = host(); await h.service.call("owner", tool, h.args());
    await expect(h.service.call("owner", tool, h.args())).rejects.toMatchObject({ status: 409 });
    expect(h.writes()).toBe(1);
  });
  it.each(["stale-revision", "changed-source", "archive-collision", "arbitrary-text", "wrong-owner",
    "wrong-full-hash", "missing-full-hash"] as const)(
    "fails closed without writes for %s", async kind => {
      const h = host(), a: any = h.args();
      if (kind === "stale-revision") a.revision--;
      if (kind === "changed-source") h.mutate({ type: "saveDocument", id: productBookDocumentId,
        title: "Changed", text: fixtureText + "\nchanged", url: "", elementIds: [] });
      if (kind === "archive-collision") h.mutate({ type: "createDocument", id: passportV16Approval.archiveId,
        title: "Collision", text: "do not overwrite", url: "", elementIds: [] });
      if (kind === "arbitrary-text") a.text = "arbitrary";
      if (kind === "wrong-full-hash") a.approvedDocumentHash = "0".repeat(64);
      if (kind === "missing-full-hash") delete a.approvedDocumentHash;
      if (kind !== "stale-revision") a.revision = h.state().revision;
      await expect(h.service.call(kind === "wrong-owner" ? "other" : "owner", tool, a)).rejects.toBeDefined();
      expect(h.writes()).toBe(0);
    });
  it("does not commit archive/current/receipt if the repository transaction fails", async () => {
    const h = host(), before = structuredClone(h.state()); h.rollback();
    await expect(h.service.call("owner", tool, h.args())).rejects.toThrow("rollback");
    expect(h.state()).toEqual(before); expect(h.writes()).toBe(0);
  });
  it("denies direct service use without the closed owner capability and in Dev", async () => {
    const h = host();
    for (const options of [{ production: true }, { production: false, approvedPassportWrite: true }])
      await expect(new ProductCrewService(h.repo, options).call("owner", tool, h.args())).rejects.toMatchObject({ status: 403 });
    expect(h.repo.read).not.toHaveBeenCalled();
  });
  it("hides and denies the tool in anonymous Dev, even if called by name", async () => {
    const h = host(), app = express();
    registerProductCrew(app, { origin: "https://fixture.example", key: () => "fixture-signing",
      store: { consume: async () => true } as any, repo: h.repo,
      admin: (_q, r) => { r.sendStatus(403); }, authorizedOwner: async () => true,
      publicDevOwner: async () => "owner", production: false });
    const list = await request(app).post("/api/product-crew/mcp").send({ jsonrpc: "2.0", id: 1, method: "tools/list" });
    expect(list.body.result.tools.map((t: any) => t.name)).not.toContain(tool);
    const call = await request(app).post("/api/product-crew/mcp").send({ jsonrpc: "2.0", id: 2, method: "tools/call",
      params: { name: tool, arguments: h.args() } });
    expect(call.body.result.isError).toBe(true); expect(h.writes()).toBe(0);
  });
  it("advertises and permits only the authenticated fixed-owner key path, not an absent credential", async () => {
    const h = host(), app = express();
    registerProductCrew(app, { origin: "https://fixture.example", key: () => "fixture-signing",
      store: { consume: async () => true } as any, repo: h.repo, production: true,
      admin: (_q, r) => { r.sendStatus(403); }, authorizedOwner: async o => o === "owner",
      ownerKey: { owner: "owner", keys: { authenticate: async (k: string) => {
        if (k !== "fixture-key") throw Object.assign(Error("Denied"), { status: 401 }); return "owner";
      } } as any } });
    const rpc = (method: string, params?: any) => ({ jsonrpc: "2.0", id: 1, method, params });
    const list = await request(app).post("/api/product-crew/mcp").set("x-api-key", "fixture-key").send(rpc("tools/list"));
    expect(list.body.result.tools.find((t: any) => t.name === tool).inputSchema.additionalProperties).toBe(false);
    const denied = await request(app).post("/api/product-crew/mcp").send(rpc("tools/call", { name: tool, arguments: h.args() }));
    expect(denied.status).toBe(401);
    const result = await request(app).post("/api/product-crew/mcp").set("x-api-key", "fixture-key")
      .send(rpc("tools/call", { name: tool, arguments: h.args() }));
    expect(result.body.result.isError).toBe(false); expect(h.writes()).toBe(1);
  });
  it("hides and rejects it for an authenticated OAuth owner with ordinary write access", async () => {
    const h = host(), app = express();
    const auth = vi.spyOn(ProductCrewOAuth.prototype, "authenticate").mockResolvedValue("owner");
    try {
      registerProductCrew(app, { origin: "https://fixture.example", key: () => "fixture-signing",
        store: { consume: async () => true } as any, repo: h.repo, production: true,
        admin: (_q, r) => { r.sendStatus(403); }, authorizedOwner: async o => o === "owner" });
      const list = await request(app).post("/api/product-crew/mcp").set("Authorization", "Bearer fixture-oauth")
        .send({ jsonrpc: "2.0", id: 1, method: "tools/list" });
      expect(list.body.result.tools.map((t: any) => t.name)).not.toContain(tool);
      const call = await request(app).post("/api/product-crew/mcp").set("Authorization", "Bearer fixture-oauth")
        .send({ jsonrpc: "2.0", id: 2, method: "tools/call", params: { name: tool, arguments: h.args() } });
      expect(call.body.result.isError).toBe(true); expect(h.writes()).toBe(0);
      expect(h.repo.read).not.toHaveBeenCalled();
    } finally { auth.mockRestore(); }
  });
});
