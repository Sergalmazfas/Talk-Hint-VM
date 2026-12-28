import { createHash, randomUUID } from "node:crypto";
import { maskSensitiveText } from "../secretary/ownerLiveAssist";
import type { CrewState, Task } from "./domain";
import type { ProjectModelState } from "../../shared/projectModel";
import { HINT_AGENTS } from "./hintPilot";
import { validSecretaryOutput, secretaryOutputContract } from "./secretaryOutput";
import { intakeSource } from "../../shared/taskIntake";
import { roleChecksSchema } from "../../shared/roleChecks";
import { callPlanSchema } from "../../shared/callPlan";
import { splitCallChecklist, checklistItemKind, type ChecklistItemKind } from "../../shared/callChecklist";
import { validExpectationChecks, normalizeSecretaryMeasurements, type ExpectationSnapshot } from "./expectations";
import { voicemailAnnouncement, voicemailWasSkipped } from "../secretary/voicemail";
import { machineOpening, type openingTiming } from "../secretary/opening";
import { teamStandards, standardsFor, teamDuties, teamReviewRules, factReviewRules, normalizedRoleReport, teamAuthorSchema, teamQASchema,
  teamLetterSchema, teamReviewConfirmed, type TeamIntake } from "../../shared/teamReview";
import { compactInput, compactFailures } from "./secretaryCompact";
import { jointMonthlyReserveFits, queueMonthlyBudgetWarning, monthlyOnly, queueBudgetWait } from "./sharedMonthlyBudget";

export const SECRETARY_AGENTS = [
  { ...HINT_AGENTS[0], agentId: "secretary-lab-engineer" },
  { ...HINT_AGENTS[1], agentId: "secretary-qa" },
  { ...HINT_AGENTS[0], agentId: "secretary-project-head" },
] as const;
export type SecretaryEvidence = {
  reviewVersion?: 3;
  currentReviewCard?: { key: string; criteria: { id: string; text: string }[] };
  retrospective?: boolean;
  deploymentAssignment?: Pick<import("./deployPacket").DeployPacket, "id" | "hash" | "createdAt" | "change">;
  speechAudit?: import("./secretarySpeechAudit").SpeechAudit;
  callFacts?: import("../secretary/callRules").SecretaryCallFacts;
  intakeSource?: { entry: string | null; plan: unknown; plan_found: boolean; opening_ready: boolean | null;
    profession_card?: unknown; basis?: string };
  teamIntake?: { output: TeamIntake | null; primary?: unknown; note: string | null };
  version: 1; points: string[]; transcript: { speaker: string; text: string }[];
  pointKinds?: ChecklistItemKind[];
  voicemail?: boolean;
  voicemailSkipped?: boolean;
  lineEnd?: { reason: string; rule: string | null; phrase: string | null };
  openingReviewRequired?: boolean;
  openingTiming?: ReturnType<typeof openingTiming>;
  purposeFirst?: ReturnType<typeof import("../secretary/purposeFirstAudit").purposeFirstAudit>;
  measurements?: ReturnType<typeof import("../secretary/phoneMetrics").phoneMetrics>;
  ivrNavigation?: {
    source: "calls.metadata.secretaryIvr.events"; status: "recorded" | "no_events_recorded"; omitted: number;
    events: { kind: string; at: string; digits: string | null; heard: string; result: string;
      afterTurn: number | null; sentAt: string | null; reason: string;
      dispatchStatus?: string | null; destinationAccepted?: string | null; error?: unknown; attempts?: unknown }[];
  };
  codeVersion: string; limitations: string[];
  expectations?: ExpectationSnapshot;
  cRollout?: { ordinal: number; measurements: ReturnType<typeof import("../secretary/phoneMetrics").phoneMetrics> };
  preparation?: { source: "structured" | "free-text"; originalItems: number; checklistItems: number; paragraphExpanded: boolean;
    proposedChecklist: string[]; status: "proposed"; acceptor: "owner" };
};
export type SecretaryReview = {
  ownerId: string; callRef: string; evidence: SecretaryEvidence; evidenceHash: string;
  characters: Record<string, { traits: string[]; motto: string }>;
  status: "author" | "review" | "summary" | "reported" | "blocked";
  authorId?: string; reviewId?: string; summaryId?: string;
  verdict?: "confirmed" | "not_confirmed"; authorValid?: boolean; error?: string;
  validationFailures?: Partial<Record<"author" | "review" | "summary", string[]>>;
  outputVersion?: 2 | 3;
  factRecordedAt?: string;
};
export type SecretarySettings = { ownerId: string; enabled: boolean; activatedAt: string;
  monthlyLimitMicroUsd: number };
export type SecretaryBudget = Record<string, { spent: number; reserved: number; warning: boolean }>;
function sorted(v: any): any {
  return Array.isArray(v) ? v.map(sorted) : v && typeof v === "object"
    ? Object.fromEntries(Object.keys(v).sort().map(k => [k, sorted(v[k])])) : v;
}
export const secretaryHash = (v: unknown) => createHash("sha256").update(JSON.stringify(sorted(v))).digest("hex");

/** Deliberately conservative: reject unsupported text shapes; never send raw task objects. */
export function secretaryEvidence(goal: string, transcript: unknown, codeVersion: string,
  names: string[] = [], ownerNames: string[] = [], ivrEvents?: unknown,
  lineEnd?: { reason?: string; rule?: string; phrase?: string }): SecretaryEvidence {
  const aliases = new Map<string, string>();
  const businessWords = new Set(("yes no okay ok new used available availability price tomorrow today tire tires " +
    "trailer truck wire wires installation tax taxes warranty cash card dollars usd am pm fuel restaurant parking " +
    "booking reservation ask call confirm please we you the this that hello thanks sure").split(" "));
  const preserved = new Set([...ownerNames, "Katya", "Катя", "Кати", "Катю",
    ...(ownerNames.some(n => /^Sergey\b/i.test(n)) ? ["Сергей"] : [])].map(n => n.trim().toLocaleLowerCase()));
  const alias = (s: string) => {
    if (preserved.has(s.trim().toLocaleLowerCase())) return s;
    const key = s.normalize("NFKC").trim().toLocaleLowerCase().replace(/’/g, "'");
    if (!aliases.has(key)) {
      const first = key.split(/\s+/)[0];
      const related = Array.from(aliases.entries()).filter(([k]) => k.split(/\s+/)[0] === first &&
        (!key.includes(" ") || !k.includes(" ")));
      aliases.set(key, related.length === 1 ? related[0][1] : `[ENTITY_${new Set(aliases.values()).size + 1}]`);
    }
    return aliases.get(key)!;
  };
  const redact = (s: string) => {
    for (const name of names.filter(n => n.trim().length > 1).sort((a, b) => b.length - a.length))
      s = s.replace(new RegExp(name.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"), "giu"), alias);
    return s.replace(/[\w.+-]+@[\w.-]+\.[a-z]{2,}/gi, alias)
      .replace(/(?<!\d)(?:\+?\d[\s().-]*){7,}(?!\d)/g, alias)
      .replace(new RegExp("(?:(?:[Mm]y name is|[Tt]his is|[Ss]peaking with|[Ii] am|[Ii]['’]m|[Мм]еня зовут|[Aa]sk for|[Ss]peak to|[Tt]alk to|[Hh]is name is|[Hh]er name is)\\s+)([\\p{Lu}][\\p{L}'-]*(?:\\s+[\\p{Lu}][\\p{L}'-]*)?)", "gu"),
        (whole, person) => /^(?:Pilot(?:FlyingJ)?|Flying|Michelin|Goodyear|TA|Travel|NEW|USED|Yes|No)\b/i.test(person) ? whole :
          businessWords.has(person.toLowerCase()) ? whole : whole.replace(person, alias(person)))
      .replace(new RegExp("(^|[.!?]\\s+)([\\p{Lu}][\\p{Ll}]+):", "gu"),
        (whole, prefix, person) => businessWords.has(person.toLowerCase()) ? whole : prefix + alias(person) + ":")
      .replace(new RegExp("(?:my home address is|my personal address is|i live at|мой домашний адрес|я живу)\\s*[:—-]?\\s*[^\\n.!?]+", "giu"), alias);
  };
  if (!goal.trim() || goal.length > (goal.startsWith("Owner-approved call plan.") ? 12000 : 4000) || !Array.isArray(transcript) ||
      transcript.length === 0 || transcript.length > 150) throw Error("SECRETARY_SOURCE_UNAVAILABLE");
  if (/\b(?:password|social security|credit card|diagnosis|medical record|my wife|my husband|my mother|my father)\b|парол|диагноз|медицинск/i.test(
    goal + JSON.stringify(transcript))) throw Error("SECRETARY_PRIVATE_SOURCE_REJECTED");
  const turns = transcript.map(t => {
    if (!t || typeof t.text !== "string" || !t.text.trim() || t.text.length > 3000)
      throw Error("SECRETARY_SOURCE_UNAVAILABLE");
    const speaker = /^(secretary|agent|assistant|katya|катя)$/i.test(t.speaker ?? t.role ?? "") ? "secretary"
      : /^(user|caller|guest|human|собеседник)$/i.test(t.speaker ?? t.role ?? "") ? "guest" : "unknown";
    return { speaker, text: redact(maskSensitiveText(t.text)) };
  });
  let items = [goal], source: "structured" | "free-text" = "free-text";
  let savedPlan: unknown = null;
  let prohibitions: string[] = [];
  if (goal.startsWith("Owner-approved call plan.")) {
    try {
      const plan = callPlanSchema.parse(JSON.parse(goal.slice(goal.indexOf("\n") + 1)));
      savedPlan = JSON.parse(JSON.stringify(plan, (_key, value) => typeof value === "string" ? redact(value) : value));
      items = plan.sayAsk.length ? plan.sayAsk : [plan.goal]; source = "structured";
      prohibitions = [...plan.disclosurePolicy.forbidden, ...(plan.voicemail === "skip" ? ["Skip voicemail"] : [])];
    } catch { throw Error("SECRETARY_SOURCE_UNAVAILABLE"); }
  }
  // Structured items have already been approved: preserve their boundaries.
  const rawPoints = source === "structured" ? [...items, ...prohibitions.filter(p => !items.includes(p))] : splitCallChecklist(items);
  const points = rawPoints.map(redact);
  if (points.length > 40 || Buffer.byteLength(JSON.stringify(turns), "utf8") > 24000)
    throw Error("SECRETARY_SOURCE_TOO_LARGE");
  const audit = Array.isArray(ivrEvents) ? ivrEvents.filter(e => e && typeof e === "object" &&
    ["press", "observed", "help", "reached", "push_failed"].includes(e.kind) &&
    typeof e.at === "string" && Number.isFinite(Date.parse(e.at))) : [];
  const ivrNavigation: SecretaryEvidence["ivrNavigation"] = {
    source: "calls.metadata.secretaryIvr.events", status: audit.length ? "recorded" : "no_events_recorded",
    omitted: Math.max(0, audit.length - 60),
    events: audit.slice(-60).map(e => ({
      kind: e.kind, at: e.at, digits: typeof e.digits === "string" && /^[0-9*#]{1,5}$/.test(e.digits) ? e.digits : null,
      heard: redact(String(e.heard ?? "").slice(0, 600)), result: redact(String(e.result ?? "").slice(0, 120)),
      reason: redact(String(e.reason ?? "").slice(0, 300)),
      dispatchStatus: typeof e.dispatchStatus === "string" ? e.dispatchStatus : null,
      destinationAccepted: typeof e.destinationAccepted === "string" ? e.destinationAccepted : null,
      error: e.error ? redact(JSON.stringify(e.error).slice(0, 600)) : null,
      attempts: e.attempts ? redact(JSON.stringify(e.attempts).slice(0, 1500)) : null,
      afterTurn: Number.isInteger(e.afterTurn) && e.afterTurn >= 0 ? e.afterTurn : null,
      sentAt: typeof e.sentAt === "string" && Number.isFinite(Date.parse(e.sentAt)) ? e.sentAt : null,
    })),
  };
  return { version: 1, ...(ivrEvents !== undefined ? { ivrNavigation } : {}),
    ...(lineEnd?.reason ? { lineEnd: { reason: redact(lineEnd.reason), rule: lineEnd.rule ? redact(lineEnd.rule) : null,
      phrase: lineEnd.phrase ? redact(lineEnd.phrase.slice(0, 1000)) : null } } : {}),
    intakeSource: intakeSource({ plan: savedPlan, goal: redact(goal),
      origin: (savedPlan as any)?.intakeOrigin }),
    points, pointKinds: rawPoints.map(p => prohibitions.includes(p) ? "prohibition" : checklistItemKind(p)), transcript: turns,
    voicemail: voicemailAnnouncement([...turns].reverse().find(t => t.speaker === "guest")?.text ?? ""),
    voicemailSkipped: voicemailWasSkipped(goal, turns),
    codeVersion: /^[a-zA-Z0-9._:+-]{1,120}$/.test(codeVersion) ? codeVersion : "unknown",
    preparation: { source, originalItems: items.length, checklistItems: points.length, paragraphExpanded: points.length > items.length,
      proposedChecklist: points, status: "proposed", acceptor: "owner" },
    limitations: ["PII redacted; compare only the supplied excerpt", "No audio proof of pauses, accent or recognition errors",
      "Unknown names/private facts cannot be certified absent by regex; source must be an explicitly approved business-call excerpt"] };
}
export function secretaryCharacters(model: ProjectModelState): SecretaryReview["characters"] {
  return Object.fromEntries(SECRETARY_AGENTS.map(a => {
    const docs = model.documents.flatMap(d => {
      try { const p = JSON.parse(d.text); return p.visualPassport?.roleId === a.agentId ? [p] : []; } catch { return []; }
    });
    const c = docs[0]?.visualPassport?.character;
    if (docs.length !== 1 || c?.traits?.length !== 3 || !c.traits.every((x: unknown) => typeof x === "string" && x) ||
        typeof c.motto !== "string" || !c.motto) throw Error("SECRETARY_OWNER_CHARACTER_UNAVAILABLE");
    return [a.agentId, { traits: [...c.traits], motto: c.motto }];
  }));
}
/** Cheap read-only preflight; configureSecretary repeats it inside the CAS lock. */
export function assertSecretaryConfigurationState(s: CrewState, enabled: boolean, ownerId: string,
  dailyLimitMicroUsd?: number) {
  if (s.secretarySettings && s.secretarySettings.ownerId !== ownerId) throw Error("SECRETARY_OWNER_MISMATCH");
  if (enabled && s.control.testSeriesId) throw Error("HINT_PILOT_REQUIRES_SEPARATE_OWNER_DECISION");
  if (enabled && !s.control.enabled) {
    if (s.schedules.length || s.runs.some(r => ["queued", "running"].includes(r.status) &&
      !s.tasks.find(t => t.id === r.taskId)?.secretaryReview)) throw Error("OTHER_CREW_WORK_REQUIRES_OWNER_DECISION");
  } else if (enabled && dailyLimitMicroUsd !== undefined && s.control.dailyLimitMicroUsd !== dailyLimitMicroUsd) {
    throw Error("GLOBAL_LIMIT_CHANGE_REQUIRES_SEPARATE_OWNER_DECISION");
  }
}
export function configureSecretary(s: CrewState, enabled: boolean, limit: number, ownerId: string, at: string, models: string[],
  dailyLimitMicroUsd?: number) {
  if (enabled && !SECRETARY_AGENTS.every(a => models.includes(a.modelId))) throw Error("SECRETARY_MODELS_UNVERIFIED");
  assertSecretaryConfigurationState(s, enabled, ownerId, dailyLimitMicroUsd);
  if (enabled && !s.control.enabled) {
    s.control.enabled = true; s.control.dailyLimitMicroUsd = dailyLimitMicroUsd ?? 1e6; s.control.epoch++;
  }
  s.secretarySettings = { ownerId, enabled, monthlyLimitMicroUsd: limit,
    activatedAt: s.secretarySettings?.enabled || !enabled ? s.secretarySettings?.activatedAt ?? at : at };
  if (!enabled) for (const task of s.tasks.filter(t => t.secretaryReview && !["reported", "blocked"].includes(t.secretaryReview.status))) {
    task.secretaryReview!.status = "blocked"; task.secretaryReview!.error = "OWNER_DISABLED";
    for (const run of s.runs.filter(r => r.taskId === task.id && r.status === "queued")) {
      run.status = "discarded"; run.cost = 0; run.completedAt = at;
    }
  }
  if (enabled) for (const a of SECRETARY_AGENTS)
    s.agents = [...s.agents.filter(old => old.agentId !== a.agentId), { ...a }];
}
export function queueSecretaryReview(s: CrewState, ownerId: string, callSid: string, evidence: SecretaryEvidence,
  characters: SecretaryReview["characters"], at: string): Task {
  if (!s.control.enabled || !s.secretarySettings?.enabled || s.secretarySettings.ownerId !== ownerId ||
      (!monthlyOnly(s) && s.secretarySettings.monthlyLimitMicroUsd <= 0) || s.control.testSeriesId) throw Error("SECRETARY_DISABLED");
  const callRef = secretaryHash([ownerId, callSid]);
  const existing = s.tasks.find(t => t.secretaryReview?.callRef === callRef);
  if (existing) return existing; // Including unknown/blocked: never recreate a paid attempt.
  const task: Task = { id: randomUUID(), title: "Разбор завершённого звонка Секретаря", phase: "analysis", closed: false,
    steps: [{ phase: "problem", holder: ownerId, actor: "call-lab", updatedAt: at, note: "Звонок завершён; проверить поручение" },
      { phase: "analysis", holder: SECRETARY_AGENTS[0].agentId, actor: "call-lab", updatedAt: at, note: "Лёва → Тома → Сева; только предложения" }],
    secretaryReview: { ownerId, callRef, evidence, evidenceHash: secretaryHash(evidence), characters, status: "author" } };
  s.tasks.push(task);
  enqueue(s, task, 0, at);
  return task;
}
function enqueue(s: CrewState, task: Task, i: number, at: string) {
  const agentId = SECRETARY_AGENTS[i].agentId;
  s.runs.push({ id: randomUUID(), taskId: task.id, agentId, eventId: `secretary:${task.id}:${i}`, at, status: "queued" });
  task.steps.at(-1)!.holder = agentId;
}
export function secretaryInput(s: CrewState, task: Task, agentId: string, modelId: string) {
  const p = task.secretaryReview!, index = ["author", "review", "summary"].indexOf(p.status), a = SECRETARY_AGENTS[index];
  const agent = s.agents.find(x => x.agentId === agentId);
  if (!a || a.agentId !== agentId || a.modelId !== modelId || agent?.inputMicroUsdPerToken !== a.inputMicroUsdPerToken ||
      agent.outputMicroUsdPerToken !== a.outputMicroUsdPerToken || secretaryHash(p.evidence) !== p.evidenceHash ||
      s.runs.some(r => r.taskId === task.id && r.status === "unknown")) throw Error("SECRETARY_ASSIGNMENT_OR_EVIDENCE_CHANGED");
  if (p.evidence.reviewVersion === 3) return compactInput(s, p, task.id);
  const doc = (id?: string) => id ? s.documents.find(d => d.id === id && d.taskId === task.id)?.text : undefined;
  const instruction = index === 0
    ? 'Лёва: каждый пункт поручения, тип, цитата и индекс реплики. Ответ JSON: {"points":[{"index":0,"kind":"say|ask|unknown","status":"выполнено|частично|нет|не проверено","quote":"","turn":0,"reason":""}],"openingLanguage":"en|ru|es|unknown","recognitionIssues":[],"unverified":[]}. Паузы/акцент без аудио не проверены.'
    : index === 1
      ? 'Тома: независимо проверь ВСЕ пункты и типы по исходной расшифровке, а не доверию Лёве. Ответ JSON: {"verdict":"confirmed|not_confirmed","checks":[{"index":0,"kind":"say|ask|unknown","quote":"","turn":0,"reason":""}],"disagreements":[],"unverified":[]}. Неверный/неполный разбор не подтверждать.'
      : 'Сева: сведи разбор и независимую проверку. Ответ JSON: {"outcome":"","agreed":[],"remaining":[],"unverified":[]}. Неподтверждённые выводы не объявляй договорённостью. Получатель Мария и письмо владельцу; это не приёмка продукта.';
  return JSON.stringify({ ownerCharacter: p.characters[agentId],
    ...(p.evidence.teamIntake ? { outputContract: secretaryOutputContract(p.status),
      wireInstruction: "Нативный JSON-объект по outputContract. Никакого JSON внутри строк. teamReview НЕ включай: действия проверяются отдельным нативным запросом. КОРОТКО: 1–2 предложения на поле, до 5 замечаний/предложений; ideal до 4 реплик. Не пересказывай весь источник.",
      ...(index === 1 ? { factReviewRules,
        receiver_report: normalizedRoleReport("Глеб", teamDuties.gleb, p.evidence.teamIntake.output ?? p.evidence.teamIntake.primary) } : {}),
    } : {}),
    ...(p.evidence.teamIntake ? { teamContract: {
      rules: teamReviewRules, standards: standardsFor("secretary", p.evidence.intakeSource),
      duties: index === 0 ? teamDuties.leva : index === 1 ? teamDuties.toma : teamDuties.seva,
      ...(index === 1 ? { intakeDuties: teamDuties.gleb, authorDuties: teamDuties.leva } : {}),
      instruction: "Сейчас только основной разбор по outputContract. Блок teamReview будет отдельным нативным запросом; не дублируй его. Только факты, коротко.",
    } } : {}),
    instruction: instruction +
    (index < 2 ? " expectationChecks: для КАЖДОЙ цели из evidence.expectations.targets вернуть {entryId,metric,actual:number|null," +
    "status:сошлось|не сошлось|не проверено,reason}. Точный факт сравнить с operator/value/unit из журнала. " +
    "Тома независимо пересчитывает показатели, а не копирует Лёву. Неизвестный показатель — null/не проверено с причиной. " +
    "Нет заранее записанного ожидания — пустой список, цифры не выдумывать. Неуспех ожидания НЕ означает, что сам разбор неверен. " :
    " Сева: в трёх строках сводки отличать подтверждённый разбор от достижения числовых целей. " +
    "Если ожидание не сошлось или не проверено — явно указать это и причину; не писать «всё выполнено». ") +
    " Для КАЖДОЙ строки points/checks и dialogue.checklist укажи kind: say|ask|prohibition|unknown согласно evidence.pointKinds " +
    "(для старой выдержки без pointKinds классифицируй исходную мысль; не придумывай факт). " +
    "say = «сказать»: закрыт только после произнесения Катей полного смысла, quote/turn — из secretary. " +
    "Если evidence.voicemail=true, ASK: status=«не применимо», dialogue.answer=«не применимо», closed=false, quote пустая и turn=-1. Это НЕ незакрытое поручение и НЕ провал; SAY проверяй по фактической речи. Оставленное сообщение не означает согласие или решение вопроса. " +
    "ask = «спросить»: закрыт после ответа собеседника или честного «не знаю», quote/turn — из guest. " +
    "prohibition = «запрет»: отдельно от сказать/спросить. Закрыт = не нарушен за весь наблюдаемый звонок. " +
    "Проверь ВСЮ расшифровку, не выдумывай отсутствие внешних действий. При неполных данных — не проверено/closed=false. " +
    "Если нарушения нет: quote пустая, turn=-1, reason/answer объясняет проверку; если есть — точная цитата нарушения. " +
    "Если evidence.voicemailSkipped=true: исход — «не дозвонились: автоответчик, skip», НЕ провал Кати. Невыполнение разговора с человеком не равно ошибке сотрудника; отдельно проверяй соблюдение skip. " +
    "Если evidence.purposeFirst присутствует: сравни первую реплику с expectedFirstPhrase и проверь лишний текст до сути; firstTranscriptText не доказывает звук. " +
    "Сначала учти фактический вопрос собеседника: на Who's calling допустимо короткое представление вместо цели, на прямой вопрос об AI — честный Yes. " +
    "Отчёт владельцу: что узнали, подтверждённое имя, к кому подойти; полная запись только если действительно доступна, иначе явно неизвестно. " +
    "Предложи не более одной следующей правки с ID, форматом «ID — да/нет» и цитатой-доказательством; автоматически ничего не изменяй. " +
    "Начало звонка ОБЯЗАТЕЛЬНО независимо проверить Лёве и Томе: opening={answeredBy:human|ai_operator|recording|ivr|voicemail|silence|unknown, " +
    "katyaDecision:spoke|listened|voicemail_policy|unknown, " +
    "firstSpeaker:secretary|guest|unknown,spokeOverRecording:boolean|null,quote,turn,reason}. " +
    "Решение по КОНЦУ законченного приветствия: how can I help / how may I direct your call / what can I do for you / who are you calling for / обращённый вопрос — диалог. " +
    "AI-оператор с предложением помощи — ai_operator, не запись/автоответчик. for calling и предупреждение записи в начале не отменяют вопрос в конце. " +
    "В конце press/hold/stay on the line — ivr/recording. Leave a message внутри меню — только пункт IVR, НЕ voicemail. " +
    "Явное mailbox/unavailable/after the tone без вариантов меню — voicemail; сомнение означает слушать. " +
    "ОБЯЗАТЕЛЬНО проверь evidence.lineEnd: фактическая причина завершения, правило и фраза; отсутствие данных обозначь, не угадывай. " +
    "Укажи фактическое решение Кати (говорила/слушала/voicemail_policy/неизвестно), не подменяй его ожидаемым решением evidence.openingTiming.openingClassification. " +
    "Ожидаемое сравни с фактом в reason, включая ошибочное молчание перед AI-оператором. Неизвестный тип не угадывай. " +
    "Кто говорил первым и наложение — по evidence.openingTiming (word clocks), при отсутствии — по порядку исходных реплик. Наложение звука без времён не проверено, null, НЕ false. " +
    "В reason укажи, говорила ли Катя до окончания записи по доступным данным и что не проверено; Тома отражает пропуск в disagreements. " +
    "IVR/DTMF ОБЯЗАТЕЛЬНО независимо проверить по evidence.ivrNavigation: какая цифра, at/sentAt, " +
    "после какого heard меню и afterTurn, result. afterTurn — индекс исходного Retell-снимка, не номер строки выдержки. " +
    "Это реальные события инструмента, не речь Кати. " +
    "dispatch_pending не доказывает отправку; command_sent_destination_acceptance_unknown доказывает только отправку команды, " +
    "НЕ приём меню или соединение с человеком. Отсутствие событий отметить отдельно, не скрывать за «данных нет» " +
    "и не приравнивать его к успешному нажатию. При omitted>0 явно отметить неполноту. Вывод включить в reason/unverified/disagreements. " +
    "Сам вопрос Кати не закрывает ask; повтор факта собеседником не закрывает say. " +
    "unknown/смешанный пункт не закрывать, указать неопределённость. Состав/границы/порядок исходных пунктов не менять. " +
    " dialogue: checklist[{index,kind,answer,closed,quote,turn}], katyaTurns, excessTurns, hypothetical=true, " +
    "ideal[{speaker:secretary|guest,text,sourceTurns:[индексы]}]. Для каждого пункта: точный ответ и закрыт ли он; " +
    "«не знаю» закрывает вопрос как unknown, но НЕ означает успех поручения. " +
    "katyaTurns — фактическое число реплик secretary в выдержке; excessTurns — доказуемо лишние. " +
    "ideal — только гипотетическая короткая версия, guest.text должен дословно встречаться в sourceTurns. " +
    "Тома независимо пересчитывает и проверяет достижимость идеальной версии. " +
    "Лёва и Сева могут предложить до 5 конкретных правил: proposals[{status:proposed,acceptor:owner," +
    "target:katya_checklist|preparation,rule,before,after}]. Это предложения, не внедрение. " +
    "Не предлагать изменения начала/приветствия, голоса, языка, IVR или безопасности. " +
    " Оцени манеру: manners — шесть отдельных измерений repeat_questions (повторы вопросов), multi_questions " +
    "(максимум вопросов в одной реплике), repeat_intro (повтор вступления), recap_words (число слов итогового пересказа), " +
    "thank_you, got_it (число лишних/повторных благодарностей и связок). Каждый: kind, value (целое либо null если не измерено), " +
    "quote, turn, reason. Тома пересчитывает по исходным репликам, сверяет цитаты и указывает расхождения. " +
    "Если value>0 — обязательна точная цитата и индекс; нулевой результат тоже объясни; null не равен нулю. " +
    "Сева: добавь learned / wentWrong / nextAction — три короткие строки владельцу. " +
    "Будущие звонки 2–5 — последующее наблюдение, НЕ недостающие данные этого звонка; не включать их в unverified." +
    (p.evidence.cRollout ? " Контроль первых пяти звонков C: разложи задержку по доступным этапам, перезапуски и связки; " +
      "сверь все числа/суммы после исправлений собеседника. Тома проверяет это независимо по исходным данным. " +
      "Замеры не выдумывать: TTFT не звук; отсутствие аудио отмечать «не измерено». " +
      "Результаты включи в reason/recognitionIssues/unverified/disagreements штатного JSON." : ""), evidence: p.evidence,
    ...(index > 0 ? (p.evidence.teamIntake ? { author: normalizeSecretaryMeasurements(JSON.parse(doc(p.authorId) ?? "null"),
      p.evidence.transcript.filter(t => t.speaker === "secretary").length) } :
      { untrustedAuthor: doc(p.authorId) }) : {}),
    ...(index > 1 ? (p.evidence.teamIntake ? { review: JSON.parse(doc(p.reviewId) ?? "null"), verdict: p.verdict } :
      { untrustedReview: doc(p.reviewId), verdict: p.verdict }) : {}) });
}
/** Absence is a transcript fact, not an invented quotation. Unknown/empty transcripts prove nothing. */
export function unaskedTranscriptEvidence(row: any, p: SecretaryReview): boolean {
  return ["не спрошен", "нет"].includes(row?.status) && Number.isInteger(row.index) &&
    row.index >= 0 && row.index < p.evidence.points.length && ["ask", "unknown"].includes(pointKind(p, row.index)) &&
    p.evidence.transcript.some(t => t.speaker === "guest" && t.text.trim()) &&
    p.evidence.transcript.every(t => !t.text.trim() || t.speaker === "guest") &&
    row.turn === -1 && row.quote === "";
}
function citationsValid(rows: any, p: SecretaryReview, allowUnverified = true) {
  return Array.isArray(rows) && rows.length === p.evidence.points.length &&
    new Set(rows.map(r => r?.index)).size === rows.length && rows.every(r => r && Number.isInteger(r.index) &&
      r.index >= 0 && r.index < p.evidence.points.length && typeof r.reason === "string" && r.reason.trim() &&
      (p.outputVersion !== 2 || r.kind === pointKind(p, r.index) &&
        (!["выполнено", "частично"].includes(r.status) || closureSpeakerValid(r, p))) &&
      (unaskedTranscriptEvidence(r, p) ||
      pointKind(p, r.index) === "prohibition" && ["выполнено", "не проверено", undefined].includes(r.status) &&
        r.turn === -1 && r.quote === "" &&
        p.evidence.transcript.length > 0 ||
      p.evidence.voicemail && pointKind(p, r.index) === "ask" &&
        (r.status === undefined || r.status === "не применимо") ||
      allowUnverified && r.status === "не проверено" || typeof r.quote === "string" && r.quote.trim() &&
        Number.isInteger(r.turn) && p.evidence.transcript[r.turn]?.text.includes(r.quote)));
}
function pointKind(p: SecretaryReview, index: number): ChecklistItemKind {
  return p.evidence.pointKinds?.[index] ?? checklistItemKind(p.evidence.points[index]);
}
function closureSpeakerValid(row: any, p: SecretaryReview): boolean {
  const kind = pointKind(p, row.index);
  // Negative obligations need a full-call review, not a quote pretending an action.
  if (kind === "prohibition") return p.evidence.transcript.length > 0 &&
    typeof (row.reason ?? row.answer) === "string" && (row.reason ?? row.answer).trim().length > 0;
  return kind !== "unknown" && p.evidence.transcript[row.turn]?.speaker === (kind === "say" ? "secretary" : "guest");
}
export function openingValidationFailures(result: any, p: SecretaryReview): string[] {
  if (!p.evidence.openingReviewRequired || p.status === "summary") return [];
  const failures: string[] = [];
  const o = result?.opening, first = p.evidence.transcript.find(t => t.speaker !== "unknown" && t.text.trim());
  const guest = p.evidence.transcript.find(t => t.speaker === "guest");
  const timing = p.evidence.openingTiming;
  if (!o) failures.push("OPENING_MISSING");
  if (o?.firstSpeaker !== (timing?.firstSpeaker ?? first?.speaker ?? "unknown")) failures.push("OPENING_FIRST_SPEAKER_MISMATCH");
  if (typeof o?.reason !== "string" || !o.reason.trim()) failures.push("OPENING_REASON_MISSING");
  if ((timing ? timing.recordingTurns.length : guest && machineOpening(guest.text)) &&
    !["recording_ivr", "recording", "ivr", "ai_operator"].includes(o?.answeredBy)) failures.push("OPENING_RECORDING_CATEGORY_INVALID");
  if (timing?.openingClassification && !["spoke", "listened", "voicemail_policy", "unknown"].includes(o?.katyaDecision)) failures.push("OPENING_DECISION_INVALID");
  if (timing?.openingClassification?.answeredBy === "ai_operator" && o?.answeredBy !== "ai_operator") failures.push("OPENING_AI_OPERATOR_MISMATCH");
  if (o && o.answeredBy !== "unknown" && o.answeredBy !== "silence" &&
    (typeof o.quote !== "string" || !o.quote.trim() || !p.evidence.transcript[o.turn]?.text.includes(o.quote))) failures.push("OPENING_CITATION_INVALID");
  if (o?.spokeOverRecording !== (timing?.spokeOverRecording ?? null)) failures.push("OPENING_OVERLAP_MISMATCH");
  return failures;
}
function recordValidation(p: SecretaryReview, checks: Record<string, boolean>, openingFailures: string[] = []) {
  const failures = [...Object.entries(checks).filter(([, valid]) => !valid).map(([code]) => code), ...openingFailures];
  const stage = p.status as "author" | "review" | "summary";
  (p.validationFailures ??= {})[stage] = failures;
  // Codes only: no transcript, plan, owner identity or provider credentials.
  if (failures.length) console.warn("[ai-crew] secretary_review_validation_failed", { stage, reasons: failures });
  return failures.length === 0;
}
export function finishSecretaryRun(s: CrewState, task: Task, documentId: string, text: string, at: string) {
  const p = task.secretaryReview!;
  let result: any; try { result = JSON.parse(text); } catch { result = null; }
  if (p.evidence.reviewVersion === 3) {
    const stage = p.status as "author" | "review" | "summary";
    const failures = compactFailures(stage, result, p.evidence);
    (p.validationFailures ??= {})[stage] = failures;
    if (stage === "author") {
      p.authorId = documentId; p.authorValid = failures.length === 0;
      p.status = "review"; enqueue(s, task, 1, at);
    } else if (stage === "review") {
      p.reviewId = documentId;
      p.verdict = !failures.length && p.authorValid && !!p.evidence.teamIntake?.output &&
        result.checks.every((c: any) => c.confirmed === true) ? "confirmed" : "not_confirmed";
      p.status = "summary"; enqueue(s, task, 2, at);
    } else if (stage === "summary") {
      p.summaryId = documentId; p.status = "reported"; task.steps.at(-1)!.holder = "head-product";
      if (failures.length) p.error = "SUMMARY_FORMAT_UNVERIFIED";
    } else throw Error("SECRETARY_STATE_CHANGED");
    return;
  }
  const originalResult = result;
  const secretaryTurns = p.evidence.transcript.filter(t => t.speaker === "secretary").length;
  result = normalizeSecretaryMeasurements(result, secretaryTurns);
  if (p.status === "review" && p.evidence.teamIntake && result?.roleChecks) {
    p.reviewId = documentId;
    p.verdict = recordValidation(p, {
      RECEIVER_CHECK_SCHEMA_INVALID: roleChecksSchema.safeParse(result.roleChecks.receiver).success,
      CONTROLLER_CHECK_SCHEMA_INVALID: roleChecksSchema.safeParse(result.roleChecks.controller).success,
      TEAM_REVIEW_SCHEMA_INVALID: teamQASchema.safeParse(result.teamReview).success,
      AUTHOR_NOT_VALID: p.authorValid === true,
      INTAKE_OUTPUT_MISSING: !!p.evidence.teamIntake.output,
      TEAM_REVIEW_NOT_CONFIRMED: teamReviewConfirmed(result.teamReview),
    }) ? "confirmed" : "not_confirmed";
    p.status = "summary"; enqueue(s, task, 2, at);
    return;
  }
  // Evaluate every independent guard, even when an earlier schema/guard failed.
  const openingFailures = openingValidationFailures(result, p);
  const formatChecks = {
    OUTPUT_SCHEMA_INVALID: p.outputVersion !== 2 || validSecretaryOutput(p.status, originalResult),
    TEAM_REVIEW_SCHEMA_INVALID: !p.evidence.teamIntake || (p.status === "author" ? teamAuthorSchema : p.status === "review" ? teamQASchema :
      teamLetterSchema).safeParse(result?.teamReview).success,
  };
  const expectationsValid = p.outputVersion !== 2 || p.status === "summary" ||
    validExpectationChecks(p.evidence.expectations, result, p.evidence.transcript.filter(t => t.speaker === "secretary").length);
  // Normalizing an unmeasurable value must never hide a fabricated positive claim/citation.
  const mannerEvidence = p.outputVersion !== 2 || (Array.isArray(originalResult?.manners) &&
    originalResult.manners.every((m: any) => m && (m.value === null || m.value === 0 ||
      typeof m.quote === "string" && m.quote.trim() && Number.isInteger(m.turn) &&
      p.evidence.transcript[m.turn]?.text.includes(m.quote))));
  const d = result?.dialogue;
  const dialogueValid = p.outputVersion !== 2 || p.status === "summary" || !!d &&
    d.katyaTurns === p.evidence.transcript.filter(t => t.speaker === "secretary").length &&
    d.excessTurns <= d.katyaTurns && Array.isArray(d.checklist) &&
    d.checklist.length === p.evidence.points.length && new Set(d.checklist.map((r: any) => r.index)).size === d.checklist.length &&
    d.checklist.every((r: any) => r && Number.isInteger(r.index) && r.index >= 0 && r.index < p.evidence.points.length &&
      r.kind === pointKind(p, r.index) &&
      (p.evidence.voicemail && r.kind === "ask" ? !r.closed && r.answer === "не применимо" :
      (!r.closed || typeof r.answer === "string" && r.answer.trim() && closureSpeakerValid(r, p) &&
        (r.kind === "prohibition" && r.turn === -1 && r.quote === "" ||
          typeof r.quote === "string" && r.quote.trim() && p.evidence.transcript[r.turn]?.text.includes(r.quote))))) &&
    Array.isArray(d.ideal) && d.ideal.every((r: any) => r && Array.isArray(r.sourceTurns) &&
      r.sourceTurns.every((i: number) => Number.isInteger(i) && !!p.evidence.transcript[i]) &&
      (r.speaker !== "guest" || r.sourceTurns.some((i: number) => p.evidence.transcript[i]?.text.includes(r.text))));
  if (p.status === "author") {
    p.authorId = documentId;
    p.authorValid = recordValidation(p, { ...formatChecks,
      EXPECTATIONS_INVALID: expectationsValid, MANNER_EVIDENCE_INVALID: mannerEvidence,
      DIALOGUE_INVALID: dialogueValid, POINT_CITATIONS_INVALID: citationsValid(result?.points, p),
      POINT_STATUS_INVALID: Array.isArray(result?.points) && result.points.every((r: any) => r &&
        ["выполнено", "частично", "нет", "не спрошен", "не проверено", ...(p.evidence.voicemail && r.kind === "ask" ? ["не применимо"] : [])].includes(r.status) &&
        (p.outputVersion !== 2 || r.status !== "выполнено" || Array.isArray(d?.checklist) &&
          d.checklist.some((item: any) => item?.index === r.index && item.closed))),
    }, openingFailures);
    p.status = "review"; enqueue(s, task, 1, at);
  } else if (p.status === "review") {
    p.reviewId = documentId;
    const author = s.documents.find(d => d.id === p.authorId && d.taskId === task.id);
    let sameFacts = true;
    if (p.outputVersion === 2 && p.evidence.expectations?.targets.length) {
      try {
        const a = normalizeSecretaryMeasurements(JSON.parse(author?.text ?? "null"), secretaryTurns);
        sameFacts = p.evidence.expectations.targets.every(t => {
          const find = (v: any) => v?.expectationChecks?.find((r: any) => r.entryId === t.entryId && r.metric === t.metric);
          return find(a)?.actual === find(result)?.actual && find(a)?.status === find(result)?.status;
        });
      } catch { sameFacts = false; }
    }
    p.verdict = recordValidation(p, { ...formatChecks,
      EXPECTATIONS_INVALID: expectationsValid, EXPECTATION_FACTS_MISMATCH: sameFacts,
      MANNER_EVIDENCE_INVALID: mannerEvidence, DIALOGUE_INVALID: dialogueValid, AUTHOR_NOT_VALID: p.authorValid === true,
      TEAM_REVIEW_NOT_CONFIRMED: !p.evidence.teamIntake || !!p.evidence.teamIntake.output && teamReviewConfirmed(result?.teamReview),
      MODEL_VERDICT_NOT_CONFIRMED: result?.verdict === "confirmed",
      CHECK_CITATIONS_INVALID: citationsValid(result?.checks, p, false),
      DISAGREEMENTS_PRESENT: Array.isArray(result?.disagreements) && result.disagreements.length === 0,
    }, openingFailures)
      ? "confirmed" : "not_confirmed";
    p.status = "summary"; enqueue(s, task, 2, at);
  } else if (p.status === "summary") {
    p.summaryId = documentId;
    task.steps.at(-1)!.holder = "head-product";
    const summaryValid = recordValidation(p, { ...formatChecks,
      SUMMARY_OUTCOME_INVALID: typeof result?.outcome === "string", SUMMARY_AGREED_INVALID: Array.isArray(result?.agreed),
      SUMMARY_REMAINING_INVALID: Array.isArray(result?.remaining), SUMMARY_UNVERIFIED_INVALID: Array.isArray(result?.unverified),
    }, openingFailures);
    p.status = "reported";
    if (!summaryValid) p.error = "SUMMARY_FORMAT_UNVERIFIED";
  } else throw Error("SECRETARY_STATE_CHANGED");
}
export function secretaryReserve(s: CrewState, reserve: number, month: string, at = new Date().toISOString()) {
  const b = (s.secretaryBudget ??= {})[month] ??= { spent: 0, reserved: 0, warning: false };
  if (!s.secretarySettings?.enabled || !jointMonthlyReserveFits(s, month, reserve, at) ||
      (!monthlyOnly(s) && b.spent + b.reserved + reserve > s.secretarySettings.monthlyLimitMicroUsd)) {
    queueBudgetWait(s, month, at); return false;
  }
  b.reserved += reserve;
  queueMonthlyBudgetWarning(s, month, at);
  return true;
}
export function secretarySettle(s: CrewState, month: string, reserve: number, cost: number, at = new Date().toISOString()) {
  const b = s.secretaryBudget![month]; b.reserved -= reserve; b.spent += cost;
  if (b.spent >= s.secretarySettings!.monthlyLimitMicroUsd * .8) b.warning = true;
  queueMonthlyBudgetWarning(s, month, at);
}
export function secretaryReviewComplete(s: CrewState, task: Task) {
  const p = task.secretaryReview;
  if (p?.status !== "reported") return false;
  const ids = [p.authorId, p.reviewId, p.summaryId];
  return ids.every((id, i) => {
    const d = s.documents.find(d => d.id === id && d.taskId === task.id && d.agentId === SECRETARY_AGENTS[i].agentId);
    return !!d && s.runs.some(r => r.id === d.runId && r.status === "done" && r.modelId === SECRETARY_AGENTS[i].modelId);
  });
}
