import { beforeAll, afterAll, describe, expect, it } from "vitest";
import express from "express";
import type { Server } from "node:http";
import { randomUUID } from "node:crypto";
import { ProductCrewOAuth, sha } from "./oauth";
import { registerProductCrew } from "./routes";
import { ProductCrewService } from "./service";
import type { Marker, MarkerStore } from "../chatgpt/security";
import type { ModelRepository } from "../projectModel/repository";
import { initialModel } from "../projectModel/seed";
import { applyCommand } from "../projectModel/domain";
import { readHypothesis, applyHypothesisCommand } from "../projectModel/hypotheses";
import { ModelError } from "../projectModel/modelError";
import { defaultOperatingModel } from "../../shared/operatingModelTemplate";
import { buildCompanyStructure } from "../../shared/companyStructure";
import type { ModelCommand, ProjectModelState } from "../../shared/projectModel";
const origin = "https://crew.example.test", key = () => "product-crew-test-signing-key-".repeat(3);
class Store implements MarkerStore {
  values = new Map<string, Marker>();
  async put(m: Marker) { if (!this.values.has(m.id)) this.values.set(m.id, m); }
  async get(id: string) { const m = this.values.get(id); return m && m.expiresAt.getTime() > Date.now() ? m : undefined; }
  async consume(id: string) { const m = this.values.get(id); if (!m || m.expiresAt.getTime() <= Date.now()) return undefined; this.values.set(id, { ...m, expiresAt: new Date(0) }); return m; }
  async list(owner: string) { return Array.from(this.values.values()).filter(m => m.userId === owner); }
  async expire(id: string, owner: string) { if (this.values.get(id)?.userId === owner) this.values.delete(id); }
}
class Repository implements ModelRepository {
  roots = new Map<string, ProjectModelState>();
  constructor() {
    for (const owner of ["owner", "other"]) {
      const root = initialModel(), model = applyCommand(initialModel(), { type: "saveOperatingModel", baseVersion: 0, data: buildCompanyStructure(defaultOperatingModel()) }, owner);
      root.alternatives = [{ id: "new-country", title: "New", model }, { id: "untouched", title: "Other hypothesis", model: initialModel() }];
      this.roots.set(owner, root);
    }
  }
  async read(owner: string, h = "original") { return readHypothesis(this.roots.get(owner)!, h); }
  async update(owner: string, v: number, c: ModelCommand, h?: string) { return this.updateMany(owner, v, [c], h); }
  async updateMany(owner: string, v: number, cs: ModelCommand[], h = "original") {
    const original = this.roots.get(owner)!;
    if (original.revision !== v) throw new ModelError(409, "stale");
    const next = cs.reduce((s, c) => applyHypothesisCommand(s, h, c, owner), original);
    this.roots.set(owner, next); return readHypothesis(next, h);
  }
}
/** Current Hint role IDs, in memory only; the legacy seed does not contain them. */
function hintRepository() {
  const repo = new Repository();
  const model = repo.roots.get("owner")!.alternatives.find(a => a.id === "new-country")!.model;
  const data = model.operatingModel!.revisions.at(-1)!.data;
  const template = data.nodes.find(n => n.kind === "role")!;
  for (const [id, code, name, managerId] of [
    ["product-manager-specialist", "P.PRODUCT", "Паша", "head-product"],
    ["lg-qa-role", "P.LG.QA", "Фома", "head-engineering"],
    ["laboratory-engineer-role", "P.LAB", "Замир", "head-engineering"],
  ]) data.nodes.push({ ...structuredClone(template), id, code, name, managerId, executorId: null });
  return repo;
}
const verifier = "a".repeat(50);
async function login(auth: ProductCrewOAuth, owner = "owner", scope = "product:read product:write offline_access",
  callback = "https://chatgpt.com/connector_platform/oauth/callback") {
  const client = auth.register({ redirect_uris: [callback] });
  const uri = client.redirect_uris[0];
  const consent = await auth.prepare({ client_id: client.client_id, response_type: "code", redirect_uri: uri,
    code_challenge_method: "S256", code_challenge: sha(verifier), state: "unchanged-owner-state", scope }, owner);
  const redirect = new URL(await auth.approve(consent.token, owner));
  expect(redirect.searchParams.get("state")).toBe("unchanged-owner-state");
  return { client, uri, code: redirect.searchParams.get("code")! };
}
describe("product-only OAuth", () => {
  it("accepts the exact Replit callback with PKCE, rejects lookalikes, extra paths, query, ports and fragments", async () => {
    const auth = new ProductCrewOAuth(origin, key, new Store());
    const callback = "https://replit.com/connectors/oauth/callback";
    const l = await login(auth, "owner", "product:read product:write offline_access", callback);
    const token = await auth.exchange({ grant_type: "authorization_code", client_id: l.client.client_id,
      redirect_uri: callback, code: l.code, code_verifier: verifier });
    expect(await auth.authenticate(token.access_token, true)).toBe("owner");
    for (const uri of [callback + "?x=1", callback + "#x", callback + "/extra",
      "https://replit.com:444/connectors/oauth/callback", "https://replit.com.attacker.test/connectors/oauth/callback",
      "https://replit.com/other", "http://replit.com/connectors/oauth/callback"])
      expect(() => auth.register({ redirect_uris: [uri] })).toThrow();
  });
  it("enforces exact official callbacks, PKCE, owner consent, one-use code and scope", async () => {
    const auth = new ProductCrewOAuth(origin, key, new Store());
    expect(() => auth.register({ redirect_uris: ["https://chatgpt.com.attacker.test/callback"] })).toThrow();
    expect(() => auth.register({ redirect_uris: ["http://chatgpt.com/callback"] })).toThrow();
    const client = auth.register({ redirect_uris: ["https://chatgpt.com/callback"] });
    const c = await auth.prepare({ client_id: client.client_id, response_type: "code", redirect_uri: client.redirect_uris[0],
      code_challenge_method: "S256", code_challenge: sha(verifier), state: "state", scope: "product:read" }, "owner");
    await expect(auth.approve(c.token, "other")).rejects.toThrow("owner");
    await auth.approve(c.token, "owner");
    await expect(auth.approve(c.token, "owner")).rejects.toThrow("already used");
    const l = await login(auth, "owner", "product:read offline_access");
    const params = { grant_type: "authorization_code", client_id: l.client.client_id, redirect_uri: l.uri, code: l.code, code_verifier: verifier };
    await expect(auth.exchange({ ...params, resource: "https://other.test/mcp" })).rejects.toThrow("resource");
    await expect(auth.exchange({ ...params, code_verifier: "b".repeat(50) })).rejects.toThrow("PKCE");
    const tokens = await auth.exchange(params);
    await expect(auth.exchange(params)).rejects.toThrow("already used");
    expect(await auth.authenticate(tokens.access_token)).toBe("owner");
    await expect(auth.authenticate(tokens.access_token, true)).rejects.toThrow("scope");
    await expect(auth.authenticate("thcg.fake.signature")).rejects.toThrow("credential");
  });
  it("rotates refresh, rejects tamper/another audience, and revokes access immediately", async () => {
    const store = new Store(), auth = new ProductCrewOAuth(origin, key, store), l = await login(auth);
    const tokens = await auth.exchange({ grant_type: "authorization_code", client_id: l.client.client_id, redirect_uri: l.uri, code: l.code, code_verifier: verifier });
    const a = { grant_type: "refresh_token", client_id: l.client.client_id, refresh_token: tokens.refresh_token };
    const next = await auth.exchange(a);
    await expect(auth.exchange(a)).rejects.toThrow("already used");
    await expect(new ProductCrewOAuth("https://other.example.test", key, store).authenticate(next.access_token)).rejects.toThrow();
    await expect(auth.authenticate(`${next.access_token}x`)).rejects.toThrow();
    await auth.revoke(next.access_token);
    await expect(auth.authenticate(next.access_token)).rejects.toThrow("revoked");
  });
});

describe("bounded production model tools", () => {
  it("changes one manager atomically, archives the prior operating revision, replays receipts and rejects stale/conflicting requests", async () => {
    const repo = hintRepository(), service = new ProductCrewService(repo, { production: true });
    const before = await repo.read("owner", "new-country");
    const data = before.operatingModel!.revisions.at(-1)!.data;
    const qa = data.nodes.find(n => n.code === "P.LG.QA")!;
    const product = data.nodes.find(n => n.code === "P.PRODUCT")!;
    const args = { revision: before.revision, requestId: randomUUID(), nodeId: qa.id, managerId: product.id,
      reason: "Проверяющий Hint под руководителем Hint", ownerDecisionRef: "Решение владельца — тест" };
    const saved = await service.call("owner", "update_structure", args);
    expect(saved.record.coordination.origin).toBe("owner_mcp");
    const after = await repo.read("owner", "new-country");
    expect(after.operatingModel!.revisions.at(-1)!.data.nodes.find(n => n.id === qa.id)!.managerId).toBe(product.id);
    expect(after.operatingModel!.revisions).toHaveLength(before.operatingModel!.revisions.length + 1);
    expect(before.operatingModel!.revisions.at(-1)!.data.nodes.find(n => n.id === qa.id)!.managerId).toBe(qa.managerId);
    expect((await service.call("owner", "update_structure", args)).replayed).toBe(true);
    await expect(service.call("owner", "update_structure", { ...args, reason: "Другое" })).rejects.toMatchObject({ status: 409 });
    await expect(service.call("owner", "update_structure", { ...args, requestId: randomUUID() })).rejects.toMatchObject({ status: 409 });
    await expect(service.call("owner", "update_structure", { ...args, revision: after.revision, requestId: randomUUID(),
      nodeId: product.id, managerId: qa.id })).rejects.toMatchObject({ status: 409 });
  });
  it("denies self-acceptance, empty/unknown/permission edits and every structural write in the legacy Dev service", async () => {
    const repo = new Repository(), service = new ProductCrewService(repo, { production: true });
    const before = await repo.read("owner", "new-country"), data = before.operatingModel!.revisions.at(-1)!.data;
    const action = data.nodes.find(n => n.kind === "action" && n.roleId)!;
    const base = { revision: before.revision, requestId: randomUUID(), nodeId: action.id,
      reason: "Тест", ownerDecisionRef: "Решение владельца — тест" };
    await expect(service.call("owner", "update_structure", { ...base, acceptorId: action.roleId })).rejects.toMatchObject({ status: 409 });
    await expect(service.call("owner", "update_structure", base)).rejects.toMatchObject({ status: 400 });
    await expect(service.call("owner", "update_structure", { ...base, acceptorId: "unknown" })).rejects.toMatchObject({ status: 400 });
    await expect(service.call("owner", "update_structure", { ...base, executorId: "attacker" })).rejects.toMatchObject({ status: 400 });
    await expect(new ProductCrewService(repo).call("owner", "update_structure", base)).rejects.toMatchObject({ status: 403 });
    expect((await repo.read("owner", "new-country")).revision).toBe(before.revision);
  });
  it("updates one task's customer and acceptor, but refuses two roles played by the same executor", async () => {
    const repo = new Repository(), service = new ProductCrewService(repo, { production: true });
    const before = await repo.read("owner", "new-country"), data = before.operatingModel!.revisions.at(-1)!.data;
    const action = data.nodes.find(n => n.kind === "action" && n.roleId)!;
    const recipient = data.nodes.find(n => n.kind === "role" && n.id !== action.roleId)!;
    const args = { revision: before.revision, requestId: randomUUID(), nodeId: action.id,
      clientId: recipient.id, acceptorId: recipient.id, reason: "Тест передачи",
      ownerDecisionRef: "Решение владельца — тест" };
    await service.call("owner", "update_structure", args);
    const after = await repo.read("owner", "new-country");
    const saved = after.operatingModel!.revisions.at(-1)!.data.nodes.find(n => n.id === action.id)!;
    expect(saved.clientId).toBe(recipient.id); expect(saved.acceptorId).toBe(recipient.id);
    const actual = repo.roots.get("owner")!.alternatives.find(a => a.id === "new-country")!.model.operatingModel!.revisions.at(-1)!.data;
    actual.nodes.find(n => n.id === action.roleId)!.executorId = "shared-executor";
    actual.nodes.find(n => n.id === recipient.id)!.executorId = "shared-executor";
    await expect(service.call("owner", "update_structure", { ...args, revision: after.revision,
      requestId: randomUUID() })).rejects.toMatchObject({ status: 409 });
  });
  it("changes exactly character fields, preserving name, prompt and activation state; missing profiles are not invented", async () => {
    const repo = hintRepository(), service = new ProductCrewService(repo, { production: true });
    const first = await repo.read("owner", "new-country");
    const role = first.operatingModel!.revisions.at(-1)!.data.nodes.find(n => n.code === "P.PRODUCT")!;
    const args = { revision: first.revision, requestId: randomUUID(), roleId: role.id,
      traits: ["Фокус", "Задачи", "Результат"], motto: "Каждый звонок лучше прошлого",
      reason: "Тест", ownerDecisionRef: "Решение владельца — тест" };
    await expect(service.call("owner", "update_team_character", args)).rejects.toMatchObject({ status: 409 });
    const original = { version: 1, status: "proposed_not_active",
      visualPassport: { roleId: role.id, selectedName: "Паша", ownerSelectionStatus: "accepted", character: { traits: [null, null, null], motto: null } },
      prompt: { system: "Не изменять", enabled: false } };
    const root = applyHypothesisCommand(repo.roots.get("owner")!, "new-country", { type: "createDocument",
      id: "DOC-TEAM-TEST", title: "Анкета", text: JSON.stringify(original), url: "", elementIds: [] }, "owner");
    repo.roots.set("owner", root);
    const current = await repo.read("owner", "new-country");
    const updatedArgs = { ...args, revision: current.revision };
    await service.call("owner", "update_team_character", updatedArgs);
    const saved = JSON.parse((await service.call("owner", "get_document", { documentId: "DOC-TEAM-TEST" })).text);
    expect(saved.visualPassport.character.traits).toEqual(args.traits);
    expect(saved.visualPassport.selectedName).toBe("Паша"); expect(saved.prompt).toEqual(original.prompt);
    expect(saved.status).toBe(original.status); expect(saved.version).toBe(2);
    expect((await service.call("owner", "update_team_character", updatedArgs)).replayed).toBe(true);
    await expect(service.call("owner", "update_team_character", { ...updatedArgs, prompt: "Включить" })).rejects.toMatchObject({ status: 400 });
  });
});

describe("production MCP protocol boundary", () => {
  let server: Server, url: string, token: string, readToken: string, otherToken: string;
  beforeAll(async () => {
    const store = new Store(), repo = new Repository(), auth = new ProductCrewOAuth(origin, key, store), app = express();
    registerProductCrew(app, { origin, key, store, repo, production: true,
      admin: (_req, res) => { res.sendStatus(403); }, authorizedOwner: async owner => owner === "owner" });
    server = app.listen(0); await new Promise<void>(r => server.once("listening", r));
    url = `http://127.0.0.1:${(server.address() as any).port}`;
    for (const [owner, scope] of [["owner", "product:read product:write"], ["owner", "product:read"], ["other", "product:read product:write"]]) {
      const l = await login(auth, owner, scope, "https://replit.com/connectors/oauth/callback");
      const t = await auth.exchange({ grant_type: "authorization_code", client_id: l.client.client_id,
        redirect_uri: l.uri, code: l.code, code_verifier: verifier });
      if (owner === "other") otherToken = t.access_token; else if (scope.includes("write")) token = t.access_token; else readToken = t.access_token;
    }
  });
  afterAll(async () => { await new Promise<void>(r => server.close(() => r())); });
  const request = (credential: string, method: string, params?: unknown, reqOrigin = "https://replit.com") =>
    fetch(`${url}/api/product-crew/mcp`, { method: "POST", headers: { "Content-Type": "application/json",
      Authorization: `Bearer ${credential}`, Origin: reqOrigin },
      body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params }) });
  it("requires OAuth, owner binding and write scope; rejects hostile origins", async () => {
    expect((await request("", "tools/list")).status).toBe(401);
    expect((await request(otherToken, "tools/list")).status).toBe(403);
    expect((await request(readToken, "tools/call", { name: "update_structure", arguments: {} })).status).toBe(403);
    expect((await request(token, "tools/list", undefined, "https://replit.com.attacker.test")).status).toBe(403);
  });
  it("advertises bounded writes but never owner review; forged owner-review calls fail before reading the model", async () => {
    const initialized = await (await request(token, "initialize")).json() as any;
    expect(initialized.result.instructions).toContain("активную production-модель");
    expect(initialized.result.instructions).not.toContain("Расходы, production, публикация");
    const list = await (await request(token, "tools/list")).json() as any;
    const names = list.result.tools.map((t: any) => t.name);
    expect(names).toHaveLength(31); expect(names).toContain("update_structure"); expect(names).not.toContain("review_result");
    expect(names).toEqual(expect.arrayContaining(["record_deploy_learning", "apply_release_role_contract"]));
    const deploy = list.result.tools.find((t: any) => t.name === "record_deploy_learning").inputSchema;
    expect(deploy.properties.entry.properties.ownerDecision.anyOf[0]).toEqual({ type: "boolean" });
    expect(deploy.properties.entry.properties.at.format).toBe("date-time");
    const plannedSchema = list.result.tools.find((t: any) => t.name === "create_planned_role").inputSchema;
    expect(plannedSchema.properties.mode.enum).toEqual(["secretary", "copilot", "translator", "chatterbox"]);
    expect(plannedSchema.properties.approvedRoleJson.maxLength).toBe(40000);
    const patchSchema = list.result.tools.find((t: any) => t.name === "apply_approved_org_role_patch").inputSchema;
    expect(patchSchema.properties.roleId.enum).toHaveLength(6);
    expect(patchSchema.additionalProperties).toBe(false);
    for (const name of ["append_journal_entries", "append_knowledge_lessons", "bind_employee_knowledge_book"])
      expect(names).toContain(name);
    const lessonSchema = list.result.tools.find((t: any) => t.name === "append_knowledge_lessons")
      .inputSchema.properties.lessons.items;
    expect(lessonSchema.properties.status.enum).toEqual(["proposed"]);
    expect(lessonSchema.properties.acceptedAt).toEqual({ type: "null" });
    expect(lessonSchema.additionalProperties).toBe(false);
    expect(names).toContain("approve_secretary_name");
    for (const name of ["apply_approved_org_role_patch", "apply_owner_product_change_policy", "create_planned_role", "update_role_title", "update_employee_sections", "set_projection_manager", "replace_employee_profile", "add_competitor", "update_maria_profile", "create_secretary_department_structure"])
      expect(names).toContain(name);
    const character = list.result.tools.find((t: any) => t.name === "update_team_character");
    expect(character.inputSchema.properties.traits).toMatchObject({ minItems: 3, maxItems: 3 });
    const sections = list.result.tools.find((t: any) => t.name === "update_employee_sections").inputSchema;
    const policy = list.result.tools.find((t: any) => t.name === "apply_owner_product_change_policy").inputSchema;
    expect(policy.properties.target.enum).toEqual(["company_passport", "ai_crew_rules", "employee_profile"]);
    expect(policy.additionalProperties).toBe(false);
    expect(policy.properties).not.toHaveProperty("text");
    expect(policy.properties).not.toHaveProperty("prompt");
    expect(sections.properties.sections.properties.modelRecommendation.properties.enabled)
      .toEqual({ type: "boolean", enum: [false] });
    expect(sections.properties.repairReportsTo).toEqual({ type: "boolean", enum: [true] });
    expect(sections.properties.sections.properties.workplace.properties.laboratory.anyOf[1]).toEqual({ type: "null" });
    const denied = await (await request(token, "tools/call", { name: "review_result", arguments: {} })).json() as any;
    expect(denied.result.isError).toBe(true); expect(JSON.parse(denied.result.content[0].text).status).toBe(403);
  });
  it("denies each new write tool to anonymous, read-only and non-owner credentials", async () => {
    for (const name of ["apply_approved_org_role_patch", "apply_owner_product_change_policy", "create_planned_role", "update_role_title", "update_employee_sections", "set_projection_manager", "replace_employee_profile", "add_competitor", "update_maria_profile", "create_secretary_department_structure"]) {
      const params = { name, arguments: {} };
      expect((await request("", "tools/call", params)).status).toBe(401);
      expect((await request(readToken, "tools/call", params)).status).toBe(403);
      expect((await request(otherToken, "tools/call", params)).status).toBe(403);
    }
  });
});
const fixtureProcess = buildCompanyStructure(defaultOperatingModel()).nodes.find(n => n.kind === "process")!.id;
const workInput = () => ({ revision: 0, requestId: randomUUID(), title: "Проверить входящую находку", description: "Тестовая запись, не реальное исследование",
  client: "Менеджер продукта", need: "Понять ограничение", roleId: "head-engineering", processId: fixtureProcess,
  relatedIds: [], nextStep: "Подготовить результат", expectedResult: "Документ с основаниями", acceptance: "Источники и пробелы обозначены" });
describe("shared owner/hypothesis coordination", () => {
  it("saves idempotently, rejects reused IDs/stale writes, reads after new service and preserves other data", async () => {
    const repo = new Repository(), snapshot = structuredClone(repo.roots.get("owner")!), other = structuredClone(repo.roots.get("other")!);
    const service = new ProductCrewService(repo), a = workInput();
    const result = await service.call("owner", "create_work", a);
    expect(result.saved).toBe(true); expect(result.launched).toBe(false);
    expect((await service.call("owner", "create_work", a)).replayed).toBe(true);
    await expect(service.call("owner", "create_work", { ...a, title: "Different" })).rejects.toThrow("requestId");
    await expect(service.call("owner", "create_work", { ...a, requestId: randomUUID() })).rejects.toThrow("изменилась");
    const restored = new ProductCrewService(repo);
    expect((await restored.call("owner", "get_work", { recordId: result.record.id })).record.title).toBe(a.title);
    await expect(restored.call("other", "get_work", { recordId: result.record.id })).rejects.toThrow("не найдена");
    expect(repo.roots.get("owner")!.alternatives![1]).toEqual(snapshot.alternatives![1]);
    expect(repo.roots.get("other")).toEqual(other);
    expect(repo.roots.get("owner")!.elements).toEqual(snapshot.elements);
    expect((await restored.call("owner", "start_work", { recordId: result.record.id })).started).toBe(false);
  });
  it("saves one result and review with durable duplicate protection; cannot accept absent result", async () => {
    const repo = new Repository(), s = new ProductCrewService(repo), created = await s.call("owner", "create_work", workInput());
    await expect(s.call("owner", "review_result", { revision: created.revision, requestId: randomUUID(), recordId: created.record.id,
      verdict: "accepted", reason: "Хорошо", nextStep: "Закрыть" })).rejects.toThrow("Нет сохранённого");
    const p = { revision: created.revision, requestId: randomUUID(), recordId: created.record.id, title: "Результат теста",
      text: "Данные этого теста синтетические. Crew не запускалась.", nextStep: "Владельцу на приёмку" };
    const submitted = await s.call("owner", "submit_result", p);
    expect(submitted.record.coordination.state).toBe("awaiting_review");
    expect((await s.call("owner", "submit_result", p)).replayed).toBe(true);
    const saved = await repo.read("owner", "new-country");
    expect(saved.documents.filter(d => d.id === `DOC-PC-${p.requestId}`)).toHaveLength(1);
    const accepted = await s.call("owner", "review_result", { revision: submitted.revision, requestId: randomUUID(), recordId: created.record.id,
      verdict: "accepted", reason: "Проверено только сохранение", nextStep: "Следующая работа" });
    expect(accepted.record.coordination.state).toBe("accepted");
    const doc = await s.call("owner", "get_document", { documentId: `DOC-PC-${p.requestId}` });
    expect(doc.text).toBe(p.text);
    await expect(s.call("other", "get_document", { documentId: doc.id })).rejects.toThrow("не найден");
  });
  it("rolls back a document and its status together when the second command fails", async () => {
    const repo = new Repository(), s = new ProductCrewService(repo), created = await s.call("owner", "create_work", workInput());
    const before = structuredClone(repo.roots.get("owner")!);
    await expect(repo.updateMany("owner", created.revision, [
      { type: "createDocument", id: "DOC-ATOMIC-TEST", title: "Synthetic", text: "Not committed", url: "", elementIds: [created.record.id] },
      { type: "saveElement", id: "NONEXISTENT", element: { ...before.alternatives![0].model.elements[0] } },
    ], "new-country")).rejects.toThrow();
    expect(repo.roots.get("owner")).toEqual(before);
  });
  it("records sourced intake without upgrading a claimed fact or executing anything", async () => {
    const repo = new Repository(), s = new ProductCrewService(repo);
    const { expectedResult, acceptance, ...common } = workInput();
    const a = { ...common, source: "Owner message", sourceDate: "2026-10-25", evidence: "Unverified report", classification: "fact" };
    const r = await s.call("owner", "record_information", a);
    expect(r.record.coordination.classification).toBe("fact");
    expect(r.record.coordination.state).toBe("received");
    const saved = await repo.read("owner", "new-country");
    expect(saved.elements.find(e => e.id === r.record.id)!.contentStatus).toBe("hypothesis");
    expect((await s.call("owner", "record_information", a)).replayed).toBe(true);
    const triaged = await s.call("owner", "update_work", { revision: r.revision, requestId: randomUUID(), recordId: r.record.id,
      roleId: "head-product", state: "triaged", reason: "Нужно продуктовое рассмотрение", nextStep: "Создать связанную работу" });
    expect(triaged.record.coordination.state).toBe("triaged");
    expect(triaged.record.coordination.roleId).toBe("head-product");
    await expect(s.call("owner", "record_information", { ...a, requestId: randomUUID(), revision: triaged.revision, roleId: "someone-else" })).rejects.toThrow("Роль");
  });
  it("keeps one versioned role passport and reads it from get_team, without changing reporting or enabling resources", async () => {
    const repo = new Repository(), s = new ProductCrewService(repo), before = (await repo.read("owner", "new-country")).operatingModel;
    const args = { revision: 0, requestId: randomUUID(), roleId: "head-engineering", processId: fixtureProcess,
      client: "Продукт", need: "Техническая оценка", actions: "Проверить архитектуру по коду", inputs: "Разрешённый checkout",
      output: "Ограничения и доказательства", acceptance: "Прослеживаемость", resources: "Нужен read-only adapter",
      permissions: "Без production", handoff: "Продукту", unknown: "Доступы не выданы", nextStep: "Принять границы" };
    const saved = await s.call("owner", "update_role_passport", args);
    const again = await s.call("owner", "update_role_passport", { ...args, requestId: randomUUID(), revision: saved.revision, actions: "Выполнить дополнительную проверку" });
    const team = await s.call("owner", "get_team", { roleId: args.roleId });
    expect(team.roles[0].passport.version).toBe(2);
    expect(team.roles[0].passport.details.procedure).toContain("дополнительную");
    expect((await repo.read("owner", "new-country")).operatingModel).toEqual(before);
    expect((await s.call("owner", "update_role_passport", { ...args, revision: saved.revision })).replayed).toBe(true);
    expect(again.launched).toBe(false);
  });
});
describe("owner-approved public Dev MCP", () => {
  it("reads and writes only the bound workspace without credentials, keeps replay protection and protected admin downloads", async () => {
    const repo = new Repository(), other = structuredClone(repo.roots.get("other"));
    const app = express();
    registerProductCrew(app, { origin, key, store: new Store(), repo,
      admin: (_req, res) => { res.sendStatus(403); },
      authorizedOwner: async id => id === "owner", publicDevOwner: async () => "owner" });
    const server = await new Promise<Server>(resolve => { const s = app.listen(0, "127.0.0.1", () => resolve(s)); });
    const url = `http://127.0.0.1:${(server.address() as any).port}`;
    const call = async (method: string, params?: unknown) => {
      const r = await fetch(`${url}/api/product-crew/mcp`, { method: "POST",
        headers: { "Content-Type": "application/json" }, body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params }) });
      expect(r.status).toBe(200);
      return (await r.json() as any).result;
    };
    try {
      expect((await call("initialize")).instructions).toContain("публичный");
      const tools = (await call("tools/list")).tools;
      expect(tools).toHaveLength(13);
      expect(tools.every((t: any) => t.securitySchemes[0].type === "noauth")).toBe(true);
      expect((await fetch(`${url}/.well-known/oauth-protected-resource/api/product-crew/mcp`)).status).toBe(404);
      expect((await call("tools/call", { name: "get_team", arguments: {} })).isError).toBe(false);
      const args = workInput();
      const created = (await call("tools/call", { name: "create_work", arguments: args })).structuredContent.result;
      expect(created.saved).toBe(true);
      expect((await call("tools/call", { name: "create_work", arguments: args })).structuredContent.result.replayed).toBe(true);
      const result = (await call("tools/call", { name: "submit_result", arguments: {
        revision: created.revision, requestId: randomUUID(), recordId: created.record.id,
        title: "Fixture result", text: '{"version":1,"executed":false}', nextStep: "Review" } })).structuredContent.result;
      const docId = result.record.coordination.resultDocumentId;
      const doc = (await call("tools/call", { name: "get_document", arguments: { documentId: docId } })).structuredContent.result;
      expect(doc.downloadPath).toContain("/api/product-crew/documents/");
      expect(await (await fetch(`${url}${doc.downloadPath}`)).text()).toBe('{"version":1,"executed":false}');
      const jsonDownload = await fetch(`${url}${doc.downloadPath}?format=json`);
      expect(jsonDownload.headers.get("Content-Type")).toContain("application/json");
      expect(jsonDownload.headers.get("Content-Disposition")).toContain(".json");
      expect(await jsonDownload.json()).toEqual({ version: 1, executed: false });
      expect((await fetch(`${url}/api/admin/product-crew/documents/${docId}/download`)).status).toBe(403);
      expect((await call("tools/call", { name: "get_team", arguments: { owner: "other" } })).isError).toBe(true);
      expect(repo.roots.get("other")).toEqual(other);
    } finally { await new Promise<void>(resolve => server.close(() => resolve())); }
  });
  it("never enables the public option in production", async () => {
    const previous = process.env.NODE_ENV;
    process.env.NODE_ENV = "production";
    let resolved = false;
    const app = express();
    registerProductCrew(app, { origin, key, store: new Store(), repo: new Repository(),
      admin: (_req, res) => { res.sendStatus(403); }, authorizedOwner: async () => true,
      publicDevOwner: async () => { resolved = true; return "owner"; } });
    process.env.NODE_ENV = previous;
    const server = await new Promise<Server>(resolve => { const s = app.listen(0, "127.0.0.1", () => resolve(s)); });
    try {
      const r = await fetch(`http://127.0.0.1:${(server.address() as any).port}/api/product-crew/mcp`, {
        method: "POST", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/list" }) });
      expect(r.status).toBe(401);
      expect(resolved).toBe(false);
    } finally { await new Promise<void>(resolve => server.close(() => resolve())); }
  });
});
describe("HTTP plugin contract", () => {
  let server: Server, baseURL: string, access: string, writeAccess: string;
  const store = new Store(), repo = new Repository();
  beforeAll(async () => {
    const app = express();
    // Fixture-only session and admin gate. Not imported by the application.
    app.use((req, _res, next) => {
      if (req.get("x-test-owner") === "owner")
        req.user = { id: "owner", email: "fixture@example.test", language: "ru", plan: null };
      next();
    });
    const admin: express.RequestHandler = (req, res, next) => { if (req.get("x-test-owner") !== "owner") { res.sendStatus(403); return; } req.user = { id: "owner", email: "fixture@example.test", language: "ru", plan: null }; next(); };
    registerProductCrew(app, { origin, key, store, repo, admin, authorizedOwner: async id => id === "owner" });
    await new Promise<void>(resolve => { server = app.listen(0, "127.0.0.1", resolve); });
    baseURL = `http://127.0.0.1:${(server.address() as any).port}`;
    const auth = new ProductCrewOAuth(origin, key, store);
    for (const scope of ["product:read offline_access", "product:read product:write offline_access"]) {
      const l = await login(auth, "owner", scope), t = await auth.exchange({ grant_type: "authorization_code", client_id: l.client.client_id,
        redirect_uri: l.uri, code: l.code, code_verifier: verifier });
      if (scope.includes("product:write")) writeAccess = t.access_token; else access = t.access_token;
    }
  });
  afterAll(async () => { await new Promise<void>(resolve => server.close(() => resolve())); });
  it("renders a nonce-protected single-submit form; redirects once via 303, preserving PKCE/state and rejecting replay", async () => {
    const callback = "https://replit.com/connectors/oauth/callback";
    const registered = await fetch(`${baseURL}/api/product-crew/register`, {
      method: "POST", headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ redirect_uris: [callback], client_name: "<script>bad()</script>" }),
    });
    const client = await registered.json() as any;
    const query = new URLSearchParams({
      client_id: client.client_id, response_type: "code", redirect_uri: callback,
      code_challenge_method: "S256", code_challenge: sha(verifier),
      state: "exact-owner-state", scope: "product:read product:write offline_access",
    });
    const page = await fetch(`${baseURL}/api/product-crew/authorize?${query}`, {
      headers: { "x-test-owner": "owner" },
    });
    expect(page.status).toBe(200);
    expect(page.headers.get("cache-control")).toBe("no-store");
    const html = await page.text();
    const nonce = html.match(/<script nonce="([^"]+)">/)![1];
    const policy = page.headers.get("content-security-policy")!;
    expect(policy).toContain(`script-src 'nonce-${nonce}'`);
    expect(policy).not.toContain("script-src 'unsafe-inline'");
    expect(policy).toContain("form-action 'self' https://replit.com/connectors/oauth/callback https://chatgpt.com https://chat.openai.com;");
    expect(policy).toContain("frame-ancestors 'none'");
    expect(policy).toContain("base-uri 'none'");
    expect(html).toContain('method="post" action="/api/product-crew/authorize"');
    expect(html).toContain('aria-live="polite"');
    expect(html).toContain("&lt;script&gt;bad()&lt;/script&gt;");
    const secondPage = await fetch(`${baseURL}/api/product-crew/authorize?${query}`, {
      headers: { "x-test-owner": "owner" },
    });
    expect(await secondPage.text()).not.toContain(`nonce="${nonce}"`);
    const consent = html.match(/name="consent" value="([^"]+)"/)![1];
    const submit = (owner = "owner", requestOrigin = origin) => fetch(`${baseURL}/api/product-crew/authorize`, {
      method: "POST", redirect: "manual",
      headers: { "Content-Type": "application/x-www-form-urlencoded", "x-test-owner": owner, Origin: requestOrigin },
      body: new URLSearchParams({ consent }),
    });
    // Failed owner/origin checks must not consume consent.
    expect((await submit("other")).status).toBe(403);
    expect((await submit("owner", "https://attacker.test")).status).toBe(403);
    const attempts = await Promise.all([submit(), submit()]);
    expect(attempts.map(r => r.status).sort()).toEqual([303, 401]);
    const approved = attempts.find(r => r.status === 303)!;
    expect(approved.headers.get("cache-control")).toBe("no-store");
    expect(approved.headers.get("content-security-policy")).toContain("https://replit.com/connectors/oauth/callback");
    const redirect = new URL(approved.headers.get("location")!);
    expect(`${redirect.origin}${redirect.pathname}`).toBe(callback);
    expect(redirect.searchParams.get("state")).toBe("exact-owner-state");
    const code = redirect.searchParams.get("code")!;
    const exchange = (codeVerifier: string) => fetch(`${baseURL}/api/product-crew/token`, {
      method: "POST", headers: { "Content-Type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({
        grant_type: "authorization_code", client_id: client.client_id,
        redirect_uri: callback, code, code_verifier: codeVerifier,
      }),
    });
    expect((await exchange("b".repeat(50))).status).toBe(400);
    const token = await exchange(verifier);
    expect(token.status).toBe(200);
    expect((await token.json() as any).scope).toBe("product:read product:write offline_access");
    expect((await exchange(verifier)).status).toBe(401);
    const replay = await submit();
    expect(replay.status).toBe(401);
    expect(replay.headers.get("location")).toBeNull();
    expect(await replay.json()).toEqual({ error: "Consent expired or already used" });
  });
  it("serves independent discovery and validates advertised tool schemas; anonymous and read-only writes denied", async () => {
    const discovery = await (await fetch(`${baseURL}/.well-known/oauth-protected-resource/api/product-crew/mcp`)).json() as any;
    expect(discovery.resource).toBe(`${origin}/api/product-crew/mcp`);
    const request = async (token: string, method: string, params?: any, reqOrigin?: string) => fetch(`${baseURL}/api/product-crew/mcp`, {
      method: "POST", headers: { "Content-Type": "application/json", Authorization: `Bearer ${token}`, ...(reqOrigin ? { Origin: reqOrigin } : {}) },
      body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params }) });
    const denied = await request("", "tools/list");
    expect(denied.status).toBe(401); expect(denied.headers.get("www-authenticate")).toContain("product-crew");
    const initialized = await (await request(access, "initialize")).json() as any;
    expect(initialized.result.instructions).toContain("Должности определяются из действий");
    const tools = await (await request(access, "tools/list")).json() as any;
    expect(tools.result.tools).toHaveLength(13);
    for (const tool of tools.result.tools) expect(tool.inputSchema.type).toBe("object");
    expect((await request(access, "tools/call", { name: "create_work", arguments: workInput() })).status).toBe(403);
    expect((await request(writeAccess, "tools/call", {}, "https://attacker.test")).status).toBe(403);
    const result = await (await request(writeAccess, "tools/call", { name: "create_work", arguments: workInput() })).json() as any;
    expect(result.result.structuredContent.result.saved).toBe(true);
    const deniedDownload = await fetch(`${baseURL}/api/admin/product-crew/documents/guessed/download`);
    expect(deniedDownload.status).toBe(403);
  });
});
