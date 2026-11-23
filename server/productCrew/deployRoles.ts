import { z } from "zod";
import type { ModelCommand, ProjectModelState } from "../../shared/projectModel";
import { ModelError } from "../projectModel/modelError";
import { orgHash, orgTextHash } from "./approvedOrgR1324";

export const releaseRoles = {
  "head-product": { name: "Мария Соболь", client: "owner", checker: "head-engineering",
    actions: ["Принять пакет HEAD.07: было → стало, ожидание и проверки; записать гипотезу в существующие журнал и паспорт.",
      "Передать ожидания Севе и Паше; получить фактическое подтверждение, не сочинять принятие.",
      "По подтверждённым отчётам сравнить ожидание → факт; не выдавать старый звонок за эффект нового выпуска.",
      "Коротко написать владельцу; привязать да/нет к конкретному письму; новая версия паспорта с датой, приёмка отдельно."] },
  "secretary-intake": { name: "Глеб", client: "secretary-lab-engineer", checker: "secretary-qa",
    actions: ["Проверить, что первая фраза задана или подтверждена владельцем; источник — план чата/PREP.",
      "Проверить каждый sayAsk: одна мысль, до 8 учитываемых слов; номера, суммы, адреса, email и подтверждённые имена исключены.",
      "Проверить день/дату при времени визита; не превращать информационный вопрос о часах работы в визит.",
      "Проверить рамку владельца или только узнать; не больше двух реальных пробелов с путями в плане, без гипотетического допроса."] },
  "secretary-lab-engineer": { name: "Лёва", client: "secretary-project-head", checker: "secretary-qa",
    actions: ["Проверить исполнение всех пунктов плана точными цитатами, говорящим и индексом реплики.",
      "Проверить каждую реплику: число слов из кода; первая дословно; выявить пробу Hi, hello? до неё.",
      "Оценить естественно/нудно/не проверено с цитатой самой длинной реплики, без выдуманного слышимого звука.",
      "Проверить произнесение рамки только при фактическом вопросе; нет рамки/истории — не проверено."] },
  "secretary-qa": { name: "Тома", client: "secretary-project-head", checker: "head-engineering",
    actions: ["Независимо проверить каждое из четырёх действий Глеба по исходному плану.",
      "Независимо проверить каждое из четырёх действий Лёвы по транскрипту и кодовому аудиту.",
      "Проверить точность цитат/говорящего/индекса и чисел из кода; не принимать самоотчёт за доказательство.",
      "Отделить не проверено от не выполнено; отметить расхождения. Инженерия проверяет формат/источники, не подменяет независимую QA."] },
  "secretary-project-head": { name: "Сева", client: "head-product", checker: "head-engineering",
    actions: ["Принять ожидания Марии своим фактическим ответом; запись в существующую книжку.",
      "Сопоставить ожидание → факт только по проверенным входам команды; не переписывать выводы QA в успех.",
      "Составить письмо: что узнали — 3 строки, где сломалось — 1, одно улучшение ID — да/нет; полный разбор отдельно.",
      "Передать Марии план-факт и владельцу предложение, не утверждать за владельца. Инженерия проверяет формат, не объявляется независимой QA Севы."] },
  "product-manager-specialist": { name: "Паша", client: "head-product", checker: "lg-qa-role",
    actions: ["Принять применимые ожидания Марии своим ответом; неподходящее явно отметить, не менять Hint пакетом Секретаря.",
      "Передать применимые проверки Замиру, Фоме и Ване; результат — назначение проверки, не фиктивное выполнение.",
      "Получить независимый разбор Hint; сопоставить ожидание → факт с источниками.",
      "Передать Марии отчёт и предложение владельцу; подтверждение хранить в существующем рабочем пакете P.PRODUCT и общем журнале: отдельной книжки Паши сейчас нет."] },
} as const;
export function releaseRoleActions(roleId: keyof typeof releaseRoles) {
  const spec = releaseRoles[roleId];
  const checkerScope = roleId === "head-product" || roleId === "secretary-project-head" || roleId === "secretary-qa"
    ? "Код/формат/источники; не самоприёмка и не новая независимая LLM-QA" : "Независимая проверка по источникам";
  return spec.actions.map((description, i) => ({
    id: `release-learning-${roleId}-${i + 1}`, description,
    input: "Пакет HEAD.07 / подтверждённый план / расшифровка / кодовый аудит / фактический отчёт предыдущей роли — по действию",
    result: `${description.split(";")[0]}. Источник, дата, статус проверки, рапорт 1–3 строки.`,
    clientId: spec.client, checkerId: spec.checker, checkerScope, acceptorId: roleId === "head-product" ? "owner" :
      roleId === "secretary-intake" ? "secretary-project-head" : spec.client,
    prohibitions: ["не вносит изменения продукта без согласования владельца", "не включает агентов, звонки и Publish",
      "не выдумывает доказательства, клиентские ответы и приёмку", "не меняет характер, голос, доступы и рабочие промпты этим паспортом"],
  }));
}
export const releaseRoleHash = orgHash({ roles: releaseRoles,
  contracts: Object.fromEntries(Object.keys(releaseRoles).map(id =>
    [id, releaseRoleActions(id as keyof typeof releaseRoles)])) });
export const deployRoleInput = z.object({
  revision: z.number().int().nonnegative(), requestId: z.string().uuid(), reason: z.string().min(1).max(3000),
  ownerDecisionRef: z.string().min(1).max(1000),
  roleId: z.enum(Object.keys(releaseRoles) as [keyof typeof releaseRoles, ...(keyof typeof releaseRoles)[]]),
  packageHash: z.literal(releaseRoleHash), documentHash: z.string().regex(/^[a-f0-9]{64}$/).nullable(),
  nodeHash: z.string().regex(/^[a-f0-9]{64}$/).nullable(),
}).strict();
export function deployRoleCommands(s: ProjectModelState, raw: unknown) {
  const a = deployRoleInput.parse(raw), spec = releaseRoles[a.roleId];
  const fail = (m: string): never => { throw new ModelError(409, m); };
  const revision = s.operatingModel?.revisions.at(-1) ?? fail("Нет оргструктуры");
  const data = structuredClone(revision.data);
  const found = s.documents.flatMap(doc => {
    try { const p = JSON.parse(doc.text); return p.visualPassport?.roleId === a.roleId ? [{ doc, p }] : []; }
    catch { return []; }
  });
  if (found.length > 1) fail("Неоднозначный паспорт");
  const before = found[0];
  if ((before ? orgTextHash(before.doc.text) : null) !== a.documentHash) fail("Паспорт изменился");
  let role = data.nodes.find(n => n.id === a.roleId);
  if ((role ? orgHash(role) : null) !== a.nodeHash) fail("Узел роли изменился; перечитайте before/after");
  if (!role) {
    if (a.roleId !== "secretary-intake") fail("Отсутствующую роль нельзя подставить");
    const base = data.nodes.find(n => n.id === "secretary-lab-engineer") ?? fail("Нет команды Секретаря");
    role = { ...structuredClone(base), id: a.roleId, name: "Приёмщик Секретаря", code: "PLAN.SECRETARY.INTAKE",
      description: "Глеб — утверждённое имя; обязанности отдельно от технического включения.",
      managerId: "secretary-project-head", clientId: spec.client, acceptorId: "secretary-project-head",
      status: "proposal", referenceIds: [], inputs: [], procedure: "", rules: "", constraints: "", questions: "", resourceIds: [],
      schedule: { days: [], hours: "", timezone: "", trigger: "", deadline: "" } };
    delete role.reporting; delete role.register;
    data.nodes.push(role);
    data.links.push({ id: "line-secretary-intake", from: role.id, to: role.managerId!, kind: "accountable_to",
      reason: "Глеб подчиняется Севе; паспорт proposed, исполнитель выключен." });
  }
  for (const id of [spec.client, spec.checker, "owner"])
    if (!data.nodes.some(n => n.id === id)) fail(`Не найден участник ${id}`);
  const baseAction = data.nodes.find(n => n.kind === "action") ?? fail("Нет шаблона узла действия");
  const baseResult = data.nodes.find(n => n.kind === "result") ?? fail("Нет шаблона узла результата");
  const actions = releaseRoleActions(a.roleId), checkerScope = actions[0].checkerScope;
  for (const [i, act] of Array.from(actions.entries())) {
    const resultId = `${act.id}-result`;
    const common = { parentId: a.roleId, roleId: a.roleId, executorId: a.roleId,
      clientId: act.clientId, acceptorId: act.acceptorId, managerId: null, recipientId: act.clientId,
      inputs: [], referenceIds: [], resourceIds: [], resourceState: null, nextId: null, exceptions: "",
      status: "proposal" as const, schedule: { days: [], hours: "", timezone: "", trigger: "", deadline: "" },
      storage: "Существующая книжка / журнал улучшений / паспорт; новая книжка не создаётся", success: "Результат проверен и передан клиенту",
      rules: checkerScope, constraints: act.prohibitions.join("\n"), questions: "", description: act.description };
    const nodes = [{ ...structuredClone(baseAction), ...common, id: act.id, kind: "action" as const,
      code: `REL.${a.roleId}.${i + 1}`.slice(0, 80), name: act.description.slice(0, 180),
      purpose: act.result, procedure: act.description, delivery: act.result },
    { ...structuredClone(baseResult), ...common, id: resultId, kind: "result" as const,
      code: `REL.R.${a.roleId}.${i + 1}`.slice(0, 80), name: `Результат: ${act.description}`.slice(0, 180),
      purpose: act.result, procedure: act.description, delivery: `Клиент ${act.clientId}; проверяет ${act.checkerId}; ${checkerScope}` }];
    for (const n of nodes) { delete n.reporting; delete n.register;
      const k = data.nodes.findIndex(x => x.id === n.id); if (k < 0) data.nodes.push(n); else data.nodes[k] = n; }
    for (const link of [
      { id: `produces:${act.id}:${resultId}`, from: act.id, to: resultId, kind: "produces" as const, reason: "Результат действия выпуска" },
      { id: `acceptance:${resultId}:${act.checkerId}`, from: resultId, to: act.checkerId, kind: "acceptance" as const, reason: checkerScope },
    ]) if (!data.links.some(l => l.id === link.id)) data.links.push(link);
  }
  const profile = before ? structuredClone(before.p) : {
    format: "talkhint.employee.profile", version: 0, mode: "secretary", plannedRole: true,
    status: "proposed", enabled: false, activation: false, model: null, prompt: null, executor: null, schedule: null,
    visualPassport: { roleId: a.roleId, position: "Приёмщик Секретаря", selectedName: spec.name,
      ownerSelectionStatus: "accepted", nameProposal: { value: spec.name, status: "accepted" },
      character: { traits: [null, null, null], motto: null }, portrait: { asset: null } },
    duties: actions.map(act => ({ action: act.description, input: [act.input], result: act.result,
      client: [act.clientId, "owner"], checked_by: act.checkerId, accepted_by: act.acceptorId })),
    clients: [spec.client, "owner"], checkedBy: spec.checker, acceptedBy: "secretary-project-head",
    prohibitions: actions[0].prohibitions,
  };
  profile.version = (profile.version ?? 0) + 1;
  profile.releaseLearning = { version: 1, packageHash: releaseRoleHash, actions, ownerDecisionRef: a.ownerDecisionRef };
  profile.enabled = before?.p.enabled ?? false; // Never launch by modifying the passport.
  const id = before?.doc.id ?? "DOC-PLANNED-secretary-intake";
  if (!role.referenceIds.includes(id)) role.referenceIds.push(id);
  const commands: ModelCommand[] = [
    before ? { type: "saveDocument", id, title: before.doc.title, text: JSON.stringify(profile),
      url: before.doc.url, elementIds: before.doc.elementIds } :
      { type: "createDocument", id, title: "Глеб — приёмщик Секретаря", text: JSON.stringify(profile), url: "", elementIds: [] },
    { type: "saveOperatingModel", data, baseVersion: revision.version },
  ];
  return { commands, roleId: a.roleId, targetId: id };
}
