import { randomUUID } from "node:crypto";
import { describe, expect, it, vi } from "vitest";
import approvedHead from "./approvedOrgR1324.fixture.json";
import approvedTables from "../../docs/org-r1324/roles/chatterbox-table-specialist.json";
import approvedExisting from "./approvedOrgR1324.existing.fixture.json";
import canonicalPrep from "../../shared/hintCallPrepProfile.json";
import { approvedOrgHashes, orgHash, orgTextHash, orgNames, createApprovedOrgRole } from "./approvedOrgR1324";
import { buildTeamChange } from "./teamChanges";
import { initialModel } from "../projectModel/seed";
import { applyCommand } from "../projectModel/domain";
import { buildCompanyStructure } from "../../shared/companyStructure";
import { defaultOperatingModel } from "../../shared/operatingModelTemplate";
import type { ModelCommand, ProjectModelState } from "../../shared/projectModel";
import { ProductCrewService, inputs, productionTeamTools, writeTools } from "./service";
import { assertTransactionBatch } from "../projectModel/transactionBatch";
import { PgModelRepository } from "../projectModel/repository";
import { CompanyModelRepository } from "../companyData/repository";
import { CommandCompanyRepository } from "../companyData/v3/commands";
import { businessTables, project, type Schema } from "../companyData/relational";

function fixture() {
  const s = applyCommand(initialModel(), { type: "saveOperatingModel", baseVersion: 0,
    data: buildCompanyStructure(defaultOperatingModel()) }, "owner");
  s.operatingModel!.revisions.at(-1)!.data.nodes.find(n => n.id === "head-product")!.managerId = "owner";
  return s;
}
function host() {
  let state = fixture(), writes = 0, commands: ModelCommand[] = [];
  const repo = {
    read: async () => structuredClone(state),
    update: async () => { throw Error("single write forbidden"); },
    updateMany: async (owner: string, revision: number, batch: ModelCommand[], hypothesis?: string) => {
      expect(owner).toBe("owner"); expect(revision).toBe(state.revision);
      assertTransactionBatch(owner, revision, batch, hypothesis!);
      const next = batch.reduce((s, c) => applyCommand(s, c, owner), state);
      state = next; writes++; commands = batch;
      return structuredClone(state);
    },
  };
  return { service: new ProductCrewService(repo, { production: true }), repo,
    state: () => state, writes: () => writes, commands: () => commands };
}
const prepProposal = approvedExisting.find(p => p.role_id === "hint-call-prep-master")!;
const mariaProposal = approvedExisting.find(p => p.role_id === "head-product")!;
const glebProposal = approvedExisting.find(p => p.role_id === "secretary-intake")!;
function addProfile(s: ProjectModelState, id: string, value: unknown) {
  return applyCommand(s, { type: "createDocument", id, title: id,
    text: JSON.stringify(value), url: "", elementIds: [] }, "owner");
}
function patchArgs(s: ProjectModelState, p: any) {
  const n = s.operatingModel!.revisions.at(-1)!.data.nodes.find(n => n.id === p.role_id)!;
  const doc = s.documents.find(d => { try { return JSON.parse(d.text).visualPassport?.roleId === n.id; } catch { return false; } });
  return { revision: s.revision, requestId: randomUUID(), reason: "Решение владельца",
    ownerDecisionRef: "Утверждённый пакет", roleId: p.role_id, nodeHash: orgHash(n),
    profileHash: doc ? orgTextHash(doc.text) : null, approvedRoleJson: JSON.stringify(p) };
}
function projected(s: ProjectModelState) {
  const schema: Schema = Object.fromEntries(businessTables.map(t => [t, { keys: ["source_pointer"], columns: [] }]));
  schema.company_extra_fields = { keys: ["workspace_id", "revision", "hypothesis_id", "source_path"],
    columns: ["workspace_id", "revision", "hypothesis_id", "source_path", "value_type", "string_value"]
      .map(name => ({ name, type: "text", nullable: true, defaultValue: null })) };
  for (const table of ["company_roles", "company_employee_profiles"]) {
    const keys = ["workspace_id", "hypothesis_id", "operating_version", "entity_id"];
    const columns = [...keys, "profile_version", "mode", "mode_source", "display_name", "trait_1", "trait_2",
      "trait_3", "motto", "owner_selection_status", "source_document_id", "accepted_by", "accepted_at"];
    schema[table] = { keys, columns: columns.map(name => ({ name, type: "text", nullable: true, defaultValue: null })) };
  }
  return project(JSON.parse(JSON.stringify(s)), "offline", schema).tables;
}
const args = (revision: number) => ({ revision, requestId: randomUUID(),
  reason: "Утверждённый пакет, без включения", ownerDecisionRef: "Явное решение владельца",
  id: approvedHead.role_id, mode: "chatterbox", title: approvedHead.title,
  managerId: "head-product", approvedRoleJson: JSON.stringify(approvedHead) });

describe("fixed owner-approved Chatterbox package", () => {
  it("replaces only Kostya's hash-lock with the approved table duties and two owner corrections", () => {
    expect(orgHash(approvedTables)).toBe(approvedOrgHashes["chatterbox-table-specialist"]);
    expect(approvedTables.actions).toHaveLength(8);
    expect(approvedTables.check_criteria).toContain("Удаление по команде пользователя — сначала скрытие; окончательное стирание — только отдельной явной командой пользователя");
    expect(approvedTables.prohibitions).toContain("Не выдумывает цифры и суммы; числа — только из вычислителя кода");
    expect(approvedTables.prohibitions).not.toContain("не выдумывает цифры");
    let s = fixture();
    const head = createApprovedOrgRole(s, { id: approvedHead.role_id, title: approvedHead.title,
      mode: "chatterbox", managerId: "head-product", approvedRoleJson: JSON.stringify(approvedHead) });
    s = head.commands.reduce((state, command) => applyCommand(state, command, "owner"), s);
    const a = { id: approvedTables.role_id, title: approvedTables.title, mode: "chatterbox",
      managerId: approvedTables.manager_id, approvedRoleJson: JSON.stringify(approvedTables) };
    const created = createApprovedOrgRole(s, a);
    const result = created.commands.reduce((state, command) => applyCommand(state, command, "owner"), s);
    const profile = JSON.parse(result.documents.find(d => d.id === "DOC-PLANNED-chatterbox-table-specialist")!.text);
    expect(profile).toMatchObject({ enabled: false, model: null, prompt: null, executor: null, status: "proposed" });
    expect(profile.duties).toHaveLength(8);
    expect(profile.orgPackage.source.check_criteria).toEqual(approvedTables.check_criteria);
    const outdated = structuredClone(approvedTables); outdated.check_criteria.pop();
    expect(() => createApprovedOrgRole(s, { ...a, approvedRoleJson: JSON.stringify(outdated) })).toThrow();
    expect(created.commands.some(c => c.type === "createDocument")).toBe(true);
  });
  it("pins Secretary intake and existing-role fixtures too", () => {
    for (const p of approvedExisting)
      expect(orgHash(p)).toBe(approvedOrgHashes[p.role_id as keyof typeof approvedOrgHashes]);
  });
  it("creates Gleb separately under Seva, never repurposing Hint P.PREP", () => {
    const s = fixture(), data = s.operatingModel!.revisions.at(-1)!.data;
    const template = structuredClone(data.nodes.find(n => n.id === "head-product")!);
    data.nodes.push({ ...template, id: "secretary-project-head", code: "PLAN.SECRETARY", managerId: "head-product" });
    const p = glebProposal;
    const result = buildTeamChange(s, "create_planned_role", inputs.create_planned_role.parse({
      ...args(s.revision), id: p.role_id, title: p.title, managerId: "secretary-project-head",
      mode: "secretary", approvedRoleJson: JSON.stringify(p),
    }));
    const after = result.commands.reduce((v, c) => applyCommand(v, c, "owner"), s);
    expect(after.operatingModel!.revisions.at(-1)!.data.nodes.find(n => n.id === p.role_id))
      .toMatchObject({ managerId: "secretary-project-head", executorId: null, status: "proposal" });
    expect(JSON.parse(after.documents.at(-1)!.text).duties).toHaveLength(4);
    expect(data.nodes.some(n => n.code === "P.PREP")).toBe(false);
  });
  it("patches only Maria client/acceptor, retaining old duties, prompts, personality and model", () => {
    const s = addProfile(fixture(), "DOC-MARIA", { format: "talkhint.employee.profile", version: 7,
      visualPassport: { roleId: "head-product", character: { traits: ["A", "B", "C"] } },
      duties: ["keep"], prompt: { exact: "keep" }, model: "keep", enabled: false });
    const old = structuredClone(s.operatingModel!.revisions.at(-1)!.data.nodes.find(n => n.id === "head-product")!);
    const a = patchArgs(s, mariaProposal);
    const r = buildTeamChange(s, "apply_approved_org_role_patch", a);
    expect(r.commands).toHaveLength(2);
    const after = r.commands.reduce((v, c) => applyCommand(v, c, "owner"), s);
    expect(after.operatingModel!.revisions.at(-1)!.data.nodes.find(n => n.id === "head-product"))
      .toEqual({ ...old, clientId: "owner", acceptorId: "owner" });
    expect(JSON.parse(after.documents.at(-1)!.text)).toMatchObject({
      version: 8, duties: ["keep"], prompt: { exact: "keep" }, model: "keep", enabled: false,
    });
    for (const changes of [{ nodeHash: "0".repeat(64) }, { profileHash: "0".repeat(64) },
      { roleId: "head-engineering" }, { approvedRoleJson: JSON.stringify({ ...mariaProposal, proposed_patch: { model: "changed" } }) }])
      expect(() => buildTeamChange(s, "apply_approved_org_role_patch", { ...a, ...changes })).toThrow();
    expect(() => buildTeamChange(after, "apply_approved_org_role_patch", patchArgs(after, mariaProposal))).toThrow();
    const malformed = structuredClone(s);
    const brokenProfile = JSON.parse(malformed.documents.at(-1)!.text);
    brokenProfile.version = 0; malformed.documents.at(-1)!.text = JSON.stringify(brokenProfile);
    expect(() => buildTeamChange(malformed, "apply_approved_org_role_patch", patchArgs(malformed, mariaProposal))).toThrow();
  });
  it("renames P.PREP in its single existing profile, leaves the graph and runtime intact", () => {
    const s = fixture(), data = s.operatingModel!.revisions.at(-1)!.data;
    data.nodes.push({ ...structuredClone(data.nodes.find(n => n.id === "head-product")!),
      id: "product-manager-specialist", code: "P.PRODUCT", managerId: "head-product" });
    data.nodes.push({ ...structuredClone(data.nodes.find(n => n.id === "head-product")!),
      id: "hint-call-prep-master", code: "P.PREP", managerId: "product-manager-specialist" });
    const withDoc = addProfile(s, "DOC-HINT-CALL-PREP-MASTER", canonicalPrep);
    const r = buildTeamChange(withDoc, "apply_approved_org_role_patch", patchArgs(withDoc, prepProposal));
    expect(r.commands).toHaveLength(1); expect(r.commands[0].type).toBe("saveDocument");
    const after = r.commands.reduce((v, c) => applyCommand(v, c, "owner"), withDoc);
    const p = JSON.parse(after.documents.at(-1)!.text);
    expect(p.visualPassport).toMatchObject({ selectedName: "Ваня Хинтович", nameStatus: "accepted" });
    expect(p.duties).toEqual(canonicalPrep.duties);
    expect(p.executor).toEqual(canonicalPrep.executor);
    expect(p.character).toEqual(canonicalPrep.character);
    expect(after.operatingModel).toEqual(withDoc.operatingModel);
    expect(projected(after).get("company_employee_profiles")!.find(r => r.entity_id === "hint-call-prep-master"))
      .toMatchObject({ display_name: "Ваня Хинтович", owner_selection_status: "accepted", trait_1: null });
  });
  it("pins sixteen source files and ten accepted names, independent of JSON whitespace/key ordering", () => {
    expect(Object.keys(approvedOrgHashes)).toHaveLength(16);
    expect(Object.keys(orgNames)).toHaveLength(10);
    expect(orgHash(approvedHead)).toBe(approvedOrgHashes["chatterbox-project-head"]);
    expect(orgHash(Object.fromEntries(Object.entries(approvedHead).reverse()))).toBe(orgHash(approvedHead));
    expect(inputs.create_planned_role.safeParse({ ...args(1), enabled: true }).success).toBe(false);
    expect(productionTeamTools.has("apply_approved_org_role_patch")).toBe(true);
    expect(writeTools.has("apply_approved_org_role_patch")).toBe(true);
  });
  it("creates disabled proposed role, full approved duties and accepted name atomically with receipt/history", async () => {
    const h = host(), before = structuredClone(h.state()), a = args(before.revision);
    const result = await h.service.call("owner", "create_planned_role", a);
    expect(result).toMatchObject({ saved: true, launched: false });
    expect(h.state().revision).toBe(before.revision + 3);
    expect(h.commands()).toHaveLength(3);
    const doc = h.state().documents.find(d => d.id === `DOC-PLANNED-${a.id}`)!;
    const p = JSON.parse(doc.text);
    expect(p).toMatchObject({ status: "proposed", enabled: false, activation: false, model: null,
      prompt: null, executor: null, schedule: null, orgPackage: { source: approvedHead },
      visualPassport: { selectedName: "Рома Болтунов", ownerSelectionStatus: "accepted" } });
    expect(p.duties).toEqual(approvedHead.actions);
    const nodes = h.state().operatingModel!.revisions.at(-1)!.data.nodes;
    expect(nodes.find(n => n.id === a.id)).toMatchObject({
      status: "proposal", managerId: "head-product", executorId: null, procedure: "", resourceIds: [],
    });
    for (const n of before.operatingModel!.revisions.at(-1)!.data.nodes)
      expect(nodes.find(v => v.id === n.id)).toEqual(n);
    const team = await h.service.call("owner", "get_team", { roleId: a.id });
    expect(team.roles[0].employeeProfiles[0]).toMatchObject({
      selectedName: "Рома Болтунов", enabled: false, orgPackageId: "r1324_owner_corrections_named",
    });
    expect(await h.service.call("owner", "create_planned_role", a)).toMatchObject({ replayed: true });
    expect(h.writes()).toBe(1);
    await expect(h.service.call("owner", "create_planned_role", { ...a, title: "changed" }))
      .rejects.toMatchObject({ status: 409 });
    await expect(h.service.call("owner", "create_planned_role", args(before.revision)))
      .rejects.toMatchObject({ status: 409 });
  });
  it.each(["name", "duties", "enabled", "model", "extra", "role", "manager", "title", "mode", "missing"])
    ("denies %s changes before any write", async variant => {
      const h = host(), a = args(h.state().revision), p: any = structuredClone(approvedHead);
      if (variant === "name") p.person_name = "Someone else";
      if (variant === "duties") p.actions.pop();
      if (variant === "enabled") p.enabled = true;
      if (variant === "model") p.model = "changed";
      if (variant === "extra") p.prompt = "execute";
      a.approvedRoleJson = JSON.stringify(p);
      if (variant === "role") a.id = "arbitrary-role";
      if (variant === "manager") a.managerId = "head-engineering";
      if (variant === "title") a.title = "arbitrary";
      if (variant === "mode") a.mode = "secretary";
      if (variant === "missing") delete (a as any).approvedRoleJson;
      await expect(h.service.call("owner", "create_planned_role", a)).rejects.toThrow();
      expect(h.writes()).toBe(0);
    });
  it("rejects duplicates and Dev transport, preserving the production write guard", async () => {
    const h = host();
    await expect(new ProductCrewService(h.repo).call("owner", "create_planned_role", args(h.state().revision)))
      .rejects.toMatchObject({ status: 403 });
    await h.service.call("owner", "create_planned_role", args(h.state().revision));
    await expect(h.service.call("owner", "create_planned_role", args(h.state().revision))).rejects.toThrow();
    expect(h.writes()).toBe(1);
  });
  it.each(["pg", "normalized", "v3-update", "v3-write"])("actual %s repository guard accepts full packet plus receipt", async kind => {
    const h = host(); await h.service.call("owner", "create_planned_role", args(h.state().revision));
    const boundary = new Error("storage boundary"), reached = vi.fn().mockRejectedValue(boundary);
    const r = kind === "pg" ? new PgModelRepository(reached) :
      kind === "normalized" ? new CompanyModelRepository(reached, "production") :
      new CommandCompanyRepository({ commitDelta: reached, pool: { query: reached }, environment: "production" } as any);
    const call = kind === "v3-write" ? (r as CommandCompanyRepository).writeMany.bind(r) : r.updateMany!.bind(r);
    await expect(call("owner", fixture().revision, h.commands(), "new-country")).rejects.toBe(boundary);
    expect(reached).toHaveBeenCalledOnce();
  });
  it("passes actual normalized projection with accepted name, unset character and chatterbox mode", async () => {
    const h = host(); await h.service.call("owner", "create_planned_role", args(h.state().revision));
    const rows = projected(h.state());
    expect(rows.get("company_roles")!.find(r => r.entity_id === approvedHead.role_id)).toMatchObject({ mode: "chatterbox" });
    expect(rows.get("company_employee_profiles")!.find(r => r.entity_id === approvedHead.role_id))
      .toMatchObject({ display_name: "Рома Болтунов", owner_selection_status: "accepted", trait_1: null });
  });
});
