import { z } from "zod";
import { deploymentChangeSchema, type DeployPacket } from "./deployPacket";
import { productHash as digest } from "./productHash";
import type { Usage, CrewHttp } from "./anthropic";

export const departments = ["secretary", "hint"] as const;
export type Department = typeof departments[number];
const source = z.object({ text: z.string().min(1).max(4000), ref: z.string().min(1).max(500),
  at: z.string().datetime() }).strict();
export const planInput = z.object({
  planId: z.string().regex(/^[a-zA-Z0-9_.-]{1,100}$/), version: z.number().int().positive(),
  ownerGoal: source, change: deploymentChangeSchema,
  departments: z.array(z.enum(departments)).min(1).max(2),
  criteria: z.array(z.object({ id: z.string().regex(/^[a-zA-Z0-9_.-]{1,100}$/),
    text: z.string().min(1).max(600), department: z.enum(departments),
    maxWords: z.number().int().positive().max(100).nullable(),
  }).strict()).min(1).max(12),
}).strict().superRefine((p, c) => {
  if (new Set(p.departments).size !== p.departments.length ||
    new Set(p.criteria.map(x => x.id)).size !== p.criteria.length ||
    p.criteria.some(x => !p.departments.includes(x.department)) ||
    p.change.planRef || p.change.department !== (p.departments.length === 2 ? "both" : p.departments[0]))
    c.addIssue({ code: "custom", message: "PLAN_SCOPE_INVALID" });
});
export type PlanInput = z.infer<typeof planInput>;
export type PlanCard = PlanInput & {
  key: string; criteriaHash: string; registeredAt: string; registrationRef: string;
  phase: "registered" | "accepted" | "rejected" | "released" | "superseded";
  maria?: { at: string; raw: unknown; note: string };
  heads: Partial<Record<Department, { at: string; accepted: boolean; reason: string; requestId: string }>>;
  publications: { id: string; observedAt: string; build: any }[];
};
export type ProductRequest = {
  unknownCharged?: number;
  id: string; role: "head-product" | "secretary-project-head" | "product-manager-specialist";
  kind: "plan" | "ack" | "evening" | "question" | "observation"; cardKey?: string; at: string;
  model: string; input: string; schema: unknown; maxTokens: number; reserve: number;
  day: string; month: string; generation: number; epoch: number;
  status: "running" | "done" | "invalid" | "unknown"; raw?: string; output?: any;
  usage?: Usage; cost?: number; http?: CrewHttp; failure?: string; errorText?: string;
  origin?: "runtime" | "imported-dev"; completedAt?: string;
  qualityNotes?: { path: string; status: "длинно"; characters: number; message: string }[];
};
export type BookSource = { id: string; revision: number; hash: string; updatedAt: string; text: string; url: string };
export type HeadReport = {
  id: string; cardKey: string; department: Department; at: string; releaseId: string;
  callId?: string; startedAt?: string;
  source: string; qaSource: string | null; qaAccepted: boolean; retrospective: boolean;
  headSummary?: string;
  facts: { criterionId: string; status: "подтверждено" | "не проверено"; text: string;
    sourceRefs: string[]; claimedMaxWords?: number; measuredMaxWords?: number; quote?: string }[];
};
export type ProductSources = { at: string; books: BookSource[]; reports: HeadReport[];
  standards: Partial<Record<Department, { text: string; ref: string }>>;
  competitors: { text: string; ref: string }[]; costs: { text: string; ref: string }[]; unavailable: string[] };
export type ProductNotice = { id: string; at: string; kind: "rejection" | "evening" | "budget" | "observation" | "observation_failure";
  budgetMonth?: string; budgetRound?: number;
  failureIds?: string[];
  subject: string; body: string; sourceIds: string[]; mail: "draft" | "sending" | "sent" | "unknown"; gmailId?: string;
  proposalId?: string; nextReplyPollAt?: string; replyRecorded?: boolean };
export type PassportProposal = { id: string; cardKey: string; beforeHash: string; text: string;
  criteriaHash?: string; snapshotHash?: string; secretaryBookBeforeHash?: string;
  at: string; sourceRefs: string[]; decision?: { accepted: boolean; ref: string; at: string } };
export type ProductRuntime = {
  observation682?: { activationId: string; slots: { callId: string; startedAt: string; releaseId: string }[]; sealed: boolean };
  version: 2; cards: Record<string, PlanCard>; requests: Record<string, ProductRequest>;
  // Due summaries waiting for funding, not paid attempts. Survives day changes/restarts.
  pendingEvenings?: string[];
  notices: ProductNotice[]; sources: ProductSources; seenPublications: string[];
  proposals: PassportProposal[]; receipts: Record<string, unknown>;
  // Legacy writesApproved is deliberately NOT a permission for this flow.
  permissions: { books: boolean; mail: boolean; operatorQuestions?: boolean };
};
export function emptyProduct(): ProductRuntime {
  return { version: 2, cards: {}, requests: {}, notices: [], proposals: [], receipts: {}, seenPublications: [],
    permissions: { books: false, mail: false },
    sources: { at: "", books: [], reports: [], standards: {}, competitors: [], costs: [], unavailable: ["Источники ещё не прочитаны"] } };
}
export const cardKey = (id: string, version: number) => `${id}@${version}`;
export function registerProductPlan(runtime: ProductRuntime, raw: unknown, at: string, registrationRef: string, verifiedBootstrap = false) {
  const p = planInput.parse(raw), key = cardKey(p.planId, p.version), criteriaHash = digest(p);
  const previous = runtime.cards[key];
  if (previous) {
    if (previous.criteriaHash !== criteriaHash) throw Error("PLAN_HASH_CONFLICT");
    return previous;
  }
  if (!registrationRef.trim() || !Number.isFinite(Date.parse(at))) throw Error("PLAN_SOURCE_REQUIRED");
  const older = Object.values(runtime.cards).filter(x => x.planId === p.planId);
  const last = Math.max(0, ...older.map(x => x.version));
  // A verified pre-Publish receipt can be the first imported version in a fresh
  // environment. Never invent earlier cards or allow gaps in an existing plan.
  if ((p.version !== last + 1 && !(verifiedBootstrap && last === 0)) ||
      Object.keys(runtime.cards).length >= 200) throw Error("PLAN_VERSION_OR_CAPACITY");
  for (const c of older) if (!c.publications.length && c.phase !== "rejected") c.phase = "superseded";
  return runtime.cards[key] = { ...p, key, criteriaHash, registeredAt: at, registrationRef,
    phase: "registered", heads: {}, publications: [] };
}
export function bindProductPublication(runtime: ProductRuntime, build: any, at: string): PlanCard | null {
  if (!build?.sourceHash || !build?.builtAt) throw Error("DEPLOY_BUILD_ID_REQUIRED");
  const id = digest([build.commit, build.sourceHash, build.builtAt]);
  const ref = build.deployment?.planRef;
  const c = ref ? runtime.cards[cardKey(ref.planId, ref.version)] : null;
  const { planRef: _ref, ...publishedChange } = build.deployment ?? {};
  if (!c || c.criteriaHash !== ref.criteriaHash || !["accepted", "released"].includes(c.phase) ||
    digest(publishedChange) !== digest(c.change) ||
    !c.departments.every(d => c.heads[d]?.accepted &&
      Date.parse(c.heads[d]!.at) <= Date.parse(build.builtAt))) {
    if (!runtime.seenPublications.includes(id)) runtime.seenPublications.push(id);
    return null;
  }
  if (!c.publications.some(p => p.id === id)) c.publications.push({ id, build, observedAt: at });
  if (!runtime.seenPublications.includes(id)) runtime.seenPublications.push(id);
  c.phase = "released"; return c;
}
export function packetForCard(c: PlanCard, build: any, at: string): DeployPacket {
  const packet = { version: 1, author: "HEAD.07", build, createdAt: at, change: c.change,
    status: "гипотеза", ownerAcceptance: null };
  return { ...packet, id: digest([build.commit, build.sourceHash, build.builtAt]), hash: digest(packet) };
}
export const planReceiptSchema = (c: PlanCard, allowLongImportedNote = false) => z.object({ version: z.literal(2),
  criteriaHash: z.literal(c.criteriaHash), hypothesis: z.literal(c.change.hypothesis),
  assignedDepartments: z.array(z.enum(departments)),
  note: allowLongImportedNote ? z.string().min(1) : z.string().min(1).max(700) }).strict();
export const headReceiptSchema = (c: PlanCard, d: Department, allowLongImportedReason = false) => z.object({ version: z.literal(2),
  criteriaHash: z.literal(c.criteriaHash), department: z.literal(d), accepted: z.boolean(),
  reason: allowLongImportedReason ? z.string().min(1) : z.string().min(1).max(700) }).strict();
/** Full hash stays in storage; the role sees only the affected departments. */
export function productCardView(c: PlanCard, department?: Department) {
  const scope = department ? [department] : c.departments;
  const keys = ["maria", ...(scope.includes("secretary") ? ["gleb", "leva", "toma", "seva"] : []),
    ...(scope.includes("hint") ? ["pasha"] : [])];
  return { key: c.key, criteriaHash: c.criteriaHash, ownerGoal: c.ownerGoal, registrationRef: c.registrationRef,
    departments: scope, criteria: c.criteria.filter(x => scope.includes(x.department)),
    change: { ...c.change, checks: Object.fromEntries(Object.entries(c.change.checks).filter(([key]) => keys.includes(key))) },
    phase: c.phase, publicationCount: c.publications.length,
    projectionOnly: "Показана только часть по затронутым отделам; хэш относится к полной утверждённой карточке" };
}
