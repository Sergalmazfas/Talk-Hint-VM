import { createHash } from "node:crypto";
import { z } from "zod";
import type { ModelCommand, ProjectModelState } from "../../shared/projectModel";
import type { WorkNode } from "../../shared/operatingModel";
import { ModelError } from "../projectModel/modelError";

export const orgPackageId = "r1324_owner_corrections_named";
// SHA-256 of recursively key-sorted JSON. Exact owner-approved files, not a general importer.
export const approvedOrgHashes = {
  "chatterbox-document-specialist": "7d0aee277944ec1f6e1c77728df586a774b10335166910609f2f511af795c8e2",
  "chatterbox-intake": "9cbbe01a0b1a91cd7ee970d92cc211cd7a00db78f1a8ff2ced45f00fd41e74e3",
  "chatterbox-memory-keeper": "93a251f4b362c695badee3fd822ea679c7b2b05dfc0295062fc948e19a6463ce",
  "chatterbox-planner": "c54104ce2c100b04dfa1d3167f2e1d264d488b495fa55ea9336604290e5e419f",
  "chatterbox-postman": "06b2143c6ac935db9ab92a59da9865401f3beb82f9cef7db18e016d272c64f8b",
  "chatterbox-project-head": "dc704eb8e9cf9ae755fc4699da0bb118d49f9c6296096a4063d99e3eeb0e4c8d",
  "chatterbox-qa": "a687836b9bc1daaa14f4b9ba39e5fea6b5842cf42cac73f889f6b2d683e42e55",
  "chatterbox-review-engineer": "84333d6993a8ba8cf99e824ae22f1a09fe9b3cb27355d851e659d82b70f39fe9",
  "chatterbox-table-specialist": "795cad9dfec059d2589d7ee6c099239e6e9ed42df9e78bf91bef7488e99311be",
  "head-product": "10094d78387485ece0067c90c403cc1376971b6caa7048f53db11f82166ab0e8",
  "hint-call-prep-master": "e3ae6163af2c8c1804a31fb7b6f9d15395cdc0e0c852f04bcdcd0a97d45a29fd",
  "operations-role": "2c2ccc25a186f0fe98ad297fd532833cb4973206edd4687bfd27df3365134bf2",
  "secretary-intake": "c618a50ac1af724177764875bafafd16d28d0168e5b0480b4bf51569b243d6fd",
  "secretary-lab-engineer": "11c56f9cafbba8c9e9dd6cf505a525159f0d60a81a5a925a0b4b20841130da56",
  "secretary-project-head": "c4d2dc87fe9ee7a402936b34bc01b0d6691eaed63b3b81850235538cdd767897",
  "secretary-qa": "fb816fa7040807b34831359bfd1c059deda49b7f74efef34ea3e0a34d3ebec9d",
} as const;
export const orgNames = {
  "chatterbox-project-head": "Рома Болтунов",
  "chatterbox-review-engineer": "Стёпа Болтунов",
  "chatterbox-qa": "Вера Болтунова",
  "chatterbox-intake": "Миша Болтунов",
  "chatterbox-memory-keeper": "Лиза Болтунова",
  "chatterbox-document-specialist": "Галина (Галя) Болтунова",
  "chatterbox-table-specialist": "Костя Болтунов",
  "chatterbox-planner": "Поля Болтунова",
  "chatterbox-postman": "Петя Болтунов",
  "secretary-intake": "Глеб",
} as const;
export const approvedRoleJsonInput = z.string().min(2).max(40000);
const hashInput = z.string().regex(/^[a-f0-9]{64}$/);
export const approvedOrgPatchInput = z.object({
  revision: z.number().int().nonnegative(), requestId: z.string().uuid(),
  reason: z.string().trim().min(1).max(3000), ownerDecisionRef: z.string().trim().min(1).max(1000),
  roleId: z.enum(["head-product", "secretary-project-head", "secretary-lab-engineer",
    "secretary-qa", "hint-call-prep-master", "operations-role"]),
  nodeHash: hashInput, profileHash: hashInput.nullable(), approvedRoleJson: approvedRoleJsonInput,
}).strict();
const fail = (message: string): never => { throw new ModelError(409, message); };
function sorted(value: any): any {
  if (Array.isArray(value)) return value.map(sorted);
  if (value && typeof value === "object")
    return Object.fromEntries(Object.keys(value).sort().map(k => [k, sorted(value[k])]));
  return value;
}
export const orgHash = (value: unknown) =>
  createHash("sha256").update(JSON.stringify(sorted(value))).digest("hex");
export const orgTextHash = (value: string) => createHash("sha256").update(value).digest("hex");
function approved(raw: string, id: string): any {
  let p: any;
  try { p = JSON.parse(raw); } catch { return fail("Нужен JSON утверждённой должности."); }
  const expected = approvedOrgHashes[id as keyof typeof approvedOrgHashes];
  if (!expected || !p || p.role_id !== id || orgHash(p) !== expected)
    return fail("JSON не совпадает с утверждённым пакетом r1324 и именами владельца; произвольные изменения запрещены.");
  return p;
}
function oneProfile(state: ProjectModelState, roleId: string) {
  const found = state.documents.flatMap(doc => {
    try {
      const profile = JSON.parse(doc.text);
      return profile.visualPassport?.roleId === roleId ? [{ doc, profile }] : [];
    } catch { return []; }
  });
  if (found.length > 1) return fail("Найдено несколько анкет роли; нужна отдельная сверка.");
  return found[0];
}
const blankSchedule = () => ({ days: [], hours: "", timezone: "", trigger: "", deadline: "" });

/** Two model commands + the service's atomic receipt = ordinary three-command limit. */
export function createApprovedOrgRole(state: ProjectModelState, a: {
  id: string; title: string; mode: string; managerId: string; approvedRoleJson?: string;
}) {
  const p = approved(a.approvedRoleJson ?? "", a.id);
  if (!Object.hasOwn(orgNames, a.id) || p.operation !== "propose_new_role" ||
      a.title !== p.title || a.managerId !== p.manager_id ||
      a.mode !== (a.id === "secretary-intake" ? "secretary" : "chatterbox"))
    return fail("Разрешены только десять утверждённых должностей с точными ID, отделом и руководителем.");
  const revision = state.operatingModel!.revisions.at(-1)!;
  const data = structuredClone(revision.data);
  const manager = data.nodes.find(n => n.id === a.managerId && n.kind === "role");
  if (!manager) return fail("Сначала нужна существующая должность руководителя.");
  if (a.id !== "chatterbox-project-head" && manager.managerId !== "head-product")
    return fail("Руководитель отдела должен подчиняться Марии.");
  if (a.id === "chatterbox-project-head" && manager.managerId !== "owner")
    return fail("Нужна существующая Мария под владельцем.");
  const docId = `DOC-PLANNED-${a.id}`, linkId = `line-${a.id}`;
  const used = [...data.nodes, ...data.links, ...state.elements, ...state.documents];
  if (used.some(n => [a.id, docId, linkId].includes(n.id)) ||
      data.nodes.some(n => n.code === p.code) || oneProfile(state, a.id))
    return fail("ID/код/анкета уже заняты; существующее не заменено.");
  const node: WorkNode = {
    id: a.id, code: p.code, name: p.title, kind: "role", parentId: manager.parentId,
    managerId: manager.id, status: "proposal", description: `${p.person_name} — ${p.title}. Только описание, исполнитель выключен.`,
    clientId: null, acceptorId: p.accepted_by, recipientId: null, roleId: null, executorId: null,
    nextId: null, resourceIds: [], referenceIds: [], inputs: [], schedule: blankSchedule(),
    purpose: "", procedure: "", rules: "", constraints: p.prohibitions.join("\n"),
    success: "", storage: "", delivery: "", exceptions: "", questions: "", resourceState: null,
  };
  data.nodes.push(node);
  data.links.push({ id: linkId, from: node.id, to: manager.id, kind: "accountable_to",
    reason: "Утверждённая оргструктура; имя принято, должность proposed, исполнитель выключен." });
  const profile = {
    format: "talkhint.employee.profile", version: 1, mode: a.mode, plannedRole: true,
    status: "proposed", enabled: false, activation: false,
    model: null, prompt: null, executor: null, schedule: null,
    visualPassport: { roleId: a.id, position: p.title, selectedName: p.person_name,
      ownerSelectionStatus: "accepted", nameProposal: { value: p.person_name, status: "accepted" },
      character: { traits: [null, null, null], motto: null }, portrait: { asset: null } },
    duties: p.actions, clients: p.client_ids, checkedBy: p.checked_by, acceptedBy: p.accepted_by,
    prohibitions: p.prohibitions, orgPackage: { id: orgPackageId, hash: orgHash(p), source: p },
    ...(a.id === "chatterbox-project-head" ? { personaCatalog: {
      kind: "catalog_not_positions", members: [{ key: "agata", name: "Агата", form: "шар" },
        { key: "hinty", name: "Hinty", form: "зверёк", status: "future" }] } } : {}),
  };
  const commands: ModelCommand[] = [
    { type: "saveOperatingModel", baseVersion: revision.version, data },
    { type: "createDocument", id: docId, title: p.title, url: "", elementIds: [],
      text: JSON.stringify(profile, null, 2) },
  ];
  return { commands, roleId: a.id, targetId: a.id };
}

/** Exact six existing targets. Never writes arbitrary node fields or changes runtime. */
export function patchApprovedOrgRole(state: ProjectModelState, input: unknown) {
  const a = approvedOrgPatchInput.parse(input), p = approved(a.approvedRoleJson, a.roleId);
  const revision = state.operatingModel!.revisions.at(-1)!;
  const data = structuredClone(revision.data);
  const matches = data.nodes.filter(n => n.kind === "role" &&
    (a.roleId === "operations-role" ? n.code === "P.OPS" : n.id === a.roleId));
  if (matches.length !== 1) return fail("Нужна одна существующая должность; алиас P.OPS не создаёт новую.");
  const node = matches[0];
  if (orgHash(node) !== a.nodeHash) return fail("Узел изменился; перечитайте get_team.");
  const found = oneProfile(state, node.id);
  if (!found && state.documents.some(d => d.id === `DOC-ORG-${node.id}-CHATTERBOX-ADDENDUM`))
    return fail("Дополнение P.OPS уже существует; перечитайте его, повторно не создавайте.");
  if ((found ? orgTextHash(found.doc.text) : null) !== a.profileHash)
    return fail("Анкета изменилась; перечитайте get_document.");
  if (found?.profile.orgPackage?.id === orgPackageId)
    return fail("Этот пакет уже записан для роли; повторно не применяется.");
  const commands: ModelCommand[] = [];
  if (a.roleId === "head-product") {
    if (node.code !== "HEAD.06" || node.managerId !== "owner")
      return fail("Нужна существующая Мария HEAD.06 под владельцем.");
    node.clientId = "owner"; node.acceptorId = "owner";
  } else if (a.roleId.startsWith("secretary-")) {
    if (node.managerId !== (a.roleId === "secretary-project-head" ? "head-product" : "secretary-project-head"))
      return fail("Подчинение Секретаря расходится с пакетом; не меняется молча.");
    node.description = p.proposed_patch.description;
  }
  const graphChanged = a.roleId !== "hint-call-prep-master" && a.roleId !== "operations-role";
  if (graphChanged) commands.push({ type: "saveOperatingModel", baseVersion: revision.version, data });
  if (!found && a.roleId !== "operations-role") return fail("Нужна существующая анкета роли; дубль не создаётся.");
  const value = found ? structuredClone(found.profile) : {
    format: "talkhint.org-role.addendum", version: 0, roleId: node.id,
  };
  if (!Number.isSafeInteger(value.version) || value.version < (found ? 1 : 0) ||
      value.version >= Number.MAX_SAFE_INTEGER)
    return fail("Некорректная версия анкеты.");
  if (a.roleId === "hint-call-prep-master") {
    if (node.code !== "P.PREP" || node.managerId !== "product-manager-specialist")
      return fail("Нужна существующая P.PREP под Пашей.");
    const v = value.visualPassport;
    const oldName = v.selectedName ?? (typeof v.nameProposal === "string" ? v.nameProposal : v.nameProposal?.value);
    if (oldName !== "Глеб Хинтович") return fail("Прежнее имя P.PREP изменилось; нужна сверка.");
    v.nameProposal = "Ваня Хинтович"; v.nameStatus = "accepted";
    v.selectedName = "Ваня Хинтович"; v.ownerSelectionStatus = "accepted";
  }
  value.version++;
  // Approved descriptive source only; never overwrite old duties, prompts, model or executor.
  value.orgPackage = { id: orgPackageId, hash: orgHash(p), source: p };
  commands.push({ type: found ? "saveDocument" : "createDocument",
    id: found?.doc.id ?? `DOC-ORG-${node.id}-CHATTERBOX-ADDENDUM`,
    title: found?.doc.title ?? "Тихон — контроль писем по чату",
    text: JSON.stringify(value, null, 2), url: found?.doc.url ?? "", elementIds: found?.doc.elementIds ?? [] });
  return { commands, roleId: node.id, targetId: node.id };
}
