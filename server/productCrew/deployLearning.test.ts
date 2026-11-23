import { randomUUID } from "node:crypto";
import { describe, it, expect } from "vitest";
import { initialModel } from "../projectModel/seed";
import { applyCommand } from "../projectModel/domain";
import { ProductCrewService } from "./service";
import { buildCompanyStructure } from "../../shared/companyStructure";
import { defaultOperatingModel } from "../../shared/operatingModelTemplate";
import { productBookText, readProductBook, productBookDocumentId, type ProductBook } from "../../shared/productBook";
import { journalDocumentId, textHash } from "./knowledgeAppend";
import { deployLearningCommands, verifiedOwnerLearningCommands } from "./deployLearning";
import { deployRoleCommands, releaseRoles, releaseRoleHash } from "./deployRoles";
import { orgHash } from "./approvedOrgR1324";
import { assertTransactionBatch } from "../projectModel/transactionBatch";
import type { ProjectModelState, ModelCommand } from "../../shared/projectModel";
const at = "2026-11-23T12:00:00.000Z";
const book: ProductBook = { version: 14, updatedAt: at, snapshotDate: at, status: "На согласовании",
  lifecycle: "В разработке", purpose: "TalkHint", vision: "Цель", b2c: "B2C", b2b: "B2B", current: "Факты",
  nextStage: "Проверки", completion: "Реальная приёмка", features: [], legal: "Не принято", finance: "Неизвестно",
  responsibilities: "Прежние роли", contradictions: "", roadmap: "Прежний план", previousPassport: "Оригинал, не стирать" };
function fixture() {
  let state = applyCommand(initialModel(), { type: "saveOperatingModel", baseVersion: 0,
    data: buildCompanyStructure(defaultOperatingModel()) }, "owner");
  const data = structuredClone(state.operatingModel!.revisions.at(-1)!.data);
  for (const id of ["secretary-project-head", "secretary-lab-engineer", "secretary-qa", "head-engineering", "lg-qa-role", "product-manager-specialist"])
    if (!data.nodes.some(n => n.id === id)) data.nodes.push({ ...structuredClone(data.nodes.find(n => n.kind === "role")!),
      id, code: id, name: id, managerId: "head-product" });
  state = applyCommand(state, { type: "saveOperatingModel", data, baseVersion: 1 }, "owner");
  for (const id of Object.keys(releaseRoles).filter(id => id !== "secretary-intake"))
    state = applyCommand(state, { type: "createDocument", id: `DOC-PROFILE-${id}`, title: id, url: "", elementIds: [],
      text: JSON.stringify({ format: "talkhint.employee.profile", version: 1, untouched: "Keep me",
        visualPassport: { roleId: id, name: "Canonical owner name", character: { traits: ["a", "b", "c"], motto: "Untouched" } } }) }, "owner");
  for (const [id, text] of [[journalDocumentId, JSON.stringify({ format: "talkhint.improvement-journal", cases: ["old"], crewJournalEntries: [] })],
    [productBookDocumentId, productBookText(book)]])
    state = applyCommand(state, { type: "createDocument", id, title: id, url: "", elementIds: [], text }, "owner");
  return state;
}
function args(s: ProjectModelState, id = journalDocumentId) {
  return { revision: s.revision, requestId: randomUUID(), reason: "Approved release cycle", ownerDecisionRef: "Owner permission",
    documentId: id, documentHash: textHash(s.documents.find(d => d.id === id)!.text),
    entry: { id: "entry-one", releaseId: "a".repeat(64), at, kind: "hypothesis", author: "Мария Соболь",
      status: "гипотеза", text: "Проверяем короткие реплики, эффект не доказан.", sourceRefs: ["approved-deploy-packet"],
      ownerDecision: null, decisionRef: null } };
}
describe("existing documents, revisions and receipts", () => {
  it("appends without deleting prior cases, history or accepted material", () => {
    const s = fixture(), a = args(s), change = deployLearningCommands(s, a);
    expect(change.commands).toHaveLength(1);
    const c: any = change.commands[0], parsed = JSON.parse(c.text);
    expect(c.type).toBe("saveDocument"); expect(parsed.cases).toEqual(["old"]);
    expect(parsed.crewJournalEntries[0].ownerDecision).toBeNull();
    expect(s.documents.find(d => d.id === journalDocumentId)!.text).not.toBe(c.text);
  });
  it("rejects stale hashes and arbitrary new books", () => {
    const s = fixture(), a = args(s);
    expect(() => deployLearningCommands(s, { ...a, documentHash: "0".repeat(64) })).toThrow();
    expect(() => deployLearningCommands(s, { ...a, documentId: "NEW-JOURNAL" })).toThrow();
  });
  it("does not let an MCP model mint owner acceptance", () => {
    const s = fixture(), a = args(s);
    expect(() => deployLearningCommands(s, { ...a, entry: { ...a.entry, kind: "owner_decision",
      status: "принято владельцем", ownerDecision: true, decisionRef: "I say owner said yes" } })).toThrow();
  });
  it("round-trips visible passport and retains original canonical data", () => {
    const s = fixture(), a = args(s, productBookDocumentId);
    expect(() => deployLearningCommands(s, a)).toThrow();
    const c: any = verifiedOwnerLearningCommands(s, { ...a, entry: { ...a.entry, kind: "owner_decision",
      ownerDecision: true, decisionRef: "owner-api:exact-proposal", status: "принято владельцем" } }).commands[0];
    const next = readProductBook({ ...s.documents.find(d => d.id === productBookDocumentId)!, text: c.text })!;
    expect(next.version).toBe(15); expect(next.current).toContain("принято владельцем");
    expect(next.previousPassport).toBe(book.previousPassport);
    expect(next.features).toEqual(book.features);
  });
  it("normal service commits journal and receipt atomically, with replay/CAS", async () => {
    let s = fixture(), writes = 0;
    const repo = { read: async () => structuredClone(s), update: async () => { throw Error("single forbidden"); },
      updateMany: async (owner: string, revision: number, commands: ModelCommand[], hypothesis?: string) => {
        expect(revision).toBe(s.revision); assertTransactionBatch(owner, revision, commands, hypothesis!);
        s = commands.reduce((next, c) => applyCommand(next, c, owner), s); writes++; return structuredClone(s);
      } };
    const service = new ProductCrewService(repo, { production: true }), a = args(s);
    const r = await service.call("owner", "record_deploy_learning", a);
    expect(r.saved).toBe(true); expect(writes).toBe(1);
    expect((await service.call("owner", "record_deploy_learning", a)).replayed).toBe(true); expect(writes).toBe(1);
    await expect(service.call("owner", "record_deploy_learning", { ...a, requestId: randomUUID() })).rejects.toThrow();
  });
});
describe("fixed release role package", () => {
  it("applies all six through real domain validation; preserves character, no activation", () => {
    let s = fixture();
    for (const roleId of Object.keys(releaseRoles)) {
      const doc = s.documents.find(d => { try { return JSON.parse(d.text).visualPassport?.roleId === roleId; } catch { return false; } });
      const a = { revision: s.revision, requestId: randomUUID(), reason: "Owner approved preparation",
        ownerDecisionRef: "Owner, writes separately", roleId, packageHash: releaseRoleHash,
        documentHash: doc ? textHash(doc.text) : null,
        nodeHash: s.operatingModel!.revisions.at(-1)!.data.nodes.some(n => n.id === roleId) ?
          orgHash(s.operatingModel!.revisions.at(-1)!.data.nodes.find(n => n.id === roleId)) : null };
      const change = deployRoleCommands(s, a);
      expect(change.commands.length).toBe(2);
      s = change.commands.reduce((next, c) => applyCommand(next, c, "owner"), s);
      const after = s.documents.find(d => { try { return JSON.parse(d.text).visualPassport?.roleId === roleId; } catch { return false; } })!;
      const p = JSON.parse(after.text);
      expect(p.releaseLearning.actions).toHaveLength(4);
      expect(p.enabled).toBe(false);
      if (doc) { expect(p.visualPassport.character).toEqual(JSON.parse(doc.text).visualPassport.character); expect(p.untouched).toBe("Keep me"); }
    }
    expect(s.operatingModel!.revisions.at(-1)!.data.nodes.find(n => n.id === "secretary-intake")?.managerId).toBe("secretary-project-head");
    for (const n of s.operatingModel!.revisions.at(-1)!.data.nodes.filter(n => n.id.startsWith("release-learning-"))) {
      expect(n.status).toBe("proposal"); expect(n.schedule.days).toEqual([]);
      expect(n.reporting).toBeUndefined(); expect(n.register).toBeUndefined(); expect(n.resourceIds).toEqual([]);
    }
  });
  it("rejects arbitrary role/contract hashes and does not change inputs", () => {
    const s = fixture(), before = JSON.stringify(s);
    expect(() => deployRoleCommands(s, { revision: s.revision, requestId: randomUUID(), reason: "x",
      ownerDecisionRef: "x", roleId: "head-product", packageHash: "0".repeat(64), documentHash: null })).toThrow();
    expect(JSON.stringify(s)).toBe(before);
  });
});
