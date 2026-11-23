import { z } from "zod";
import type { CrewState } from "./domain";
import { mariaSchema, MARIA_AGENT, digest, type DeployPacket } from "./deployPacket";
import { ProductCycle, type ProductCycleOptions, denverClock } from "./productCycle";
import { emptyProduct, bindProductPublication, packetForCard, type ProductRuntime } from "./productPlan";
import { secretaryMariaMonthlyCeiling, monthlyOnly } from "./sharedMonthlyBudget";

export type DepartmentFact = { id: string; department: "secretary" | "hint"; at: string;
  releaseId: string | null; confirmed: boolean; facts: unknown; source: string; retrospective?: boolean };
// Historical records remain readable, including their financial holds. The old
// event interpreter is deliberately not executable after this protocol upgrade.
type Event = { id: string; releaseId: string; kind: "publication" | "daily"; at: string;
  epoch?: number; generation?: number; nextReplyPollAt?: string;
  http?: { httpStatus: number | null; requestId: string | null };
  acknowledgements?: Record<string, {
    status: "running" | "done" | "invalid" | "unknown"; at: string; reserve: number; day: string; month: string;
    epoch: number; generation: number;
    input: string; raw?: string; output?: { role: string; releaseHash: string; accepted: boolean; checks: string[]; rapport: string };
    model?: string; usage?: { input_tokens: number; output_tokens: number }; cost?: number;
  }>;
  status: "queued" | "running" | "done" | "invalid" | "unknown";
  packet: DeployPacket; facts: DepartmentFact[]; input?: string; raw?: string; output?: z.infer<typeof mariaSchema>;
  reserve?: number; day?: string; month?: string; usage?: { input_tokens: number; output_tokens: number };
  cost?: number; model?: string; writeReceipts?: unknown[]; writeStatus?: "pending" | "done" | "blocked";
  mailStatus?: "sending" | "sent" | "unknown"; gmailId?: string; ownerDecision?: boolean;
  ownerDecisionRef?: string; decisionRecorded?: boolean; failure?: string };
export type DeploymentCycleState = {
  generation: number; enabled: boolean; ownerId: string; writesApproved: boolean; compactSecretaryEnabled: boolean;
  approvalRef: string; monthlyLimitMicroUsd: number; activeReleaseId: string | null;
  packets: DeployPacket[]; events: Event[]; facts: DepartmentFact[];
  budget: Record<string, { spent: number; reserved: number }>;
  product?: ProductRuntime;
};
export const cycleConfiguration = z.object({
  revision: z.number().int().nonnegative(), enabled: z.boolean(), writesApproved: z.boolean(),
  compactSecretaryEnabled: z.boolean(), approvalRef: z.string().min(1).max(1000),
  monthlyLimitMicroUsd: z.number().int().min(0).max(secretaryMariaMonthlyCeiling),
  permissions: z.object({ books: z.boolean(), mail: z.boolean(), operatorQuestions: z.boolean().optional() }).strict().optional(),
}).strict();
export function configureDeploymentCycle(s: CrewState, owner: string, raw: unknown) {
  const a = cycleConfiguration.parse(raw);
  if (s.deploymentCycle && s.deploymentCycle.ownerId !== owner) throw Error("CYCLE_OWNER_MISMATCH");
  if (a.enabled && (!s.control.enabled || !monthlyOnly(s, true) && !s.control.dailyLimitMicroUsd)) throw Error("CREW_BUDGET_REQUIRED");
  if (a.enabled && s.control.testSeriesId) throw Error("RESTRICTED_TEST_SERIES_ACTIVE");
  if (a.enabled && !a.monthlyLimitMicroUsd) throw Error("CYCLE_MONTHLY_BUDGET_REQUIRED");
  const agent = s.agents.find(agent => agent.agentId === MARIA_AGENT.agentId);
  if (a.enabled && agent && (agent.modelId !== MARIA_AGENT.modelId ||
    agent.inputMicroUsdPerToken !== MARIA_AGENT.inputMicroUsdPerToken || agent.outputMicroUsdPerToken !== MARIA_AGENT.outputMicroUsdPerToken))
    throw Error("MARIA_MODEL_APPROVAL_REQUIRED");
  if (a.enabled && !agent) s.agents.push({ ...MARIA_AGENT });
  s.deploymentCycle = { generation: 0, activeReleaseId: null, packets: [], events: [], facts: [], budget: {},
    ...s.deploymentCycle, enabled: a.enabled, ownerId: owner, writesApproved: a.writesApproved,
    compactSecretaryEnabled: a.compactSecretaryEnabled, approvalRef: a.approvalRef, monthlyLimitMicroUsd: a.monthlyLimitMicroUsd };
  const c = s.deploymentCycle; c.product ??= emptyProduct();
  // Omitting permissions never silently escalates from the former writesApproved.
  if (a.permissions) c.product.permissions = a.permissions;
  c.generation = (c.generation ?? 0) + 1;
}
export function observeDeployment(s: CrewState, build: any, at: string) {
  const c = s.deploymentCycle;
  if (!c?.enabled || !c.product) return;
  const card = bindProductPublication(c.product, build, at);
  if (!card) return; // Unregistered build is observed, not made into an approved plan.
  const p = packetForCard(card, build, at);
  if (!c.packets.some(x => x.id === p.id)) c.packets.push(p);
  c.activeReleaseId = p.id;
}
/** Compatibility inspection helper. Only ProductCycle actually schedules work. */
export function queueDailyReview(s: CrewState, at: string) {
  const c = s.deploymentCycle, clock = denverClock(at);
  return c?.enabled && c.product && clock.hour >= 20 ? `evening:${clock.day}` : null;
}
export class DeploymentCycle extends ProductCycle {
  constructor(o: ProductCycleOptions & {
    // Kept only as a typed migration boundary; never invoke legacy broad writes.
    persist?: (event: Event) => Promise<unknown[]>;
    deliver?: (event: Event, body: string) => Promise<string>;
    readReply?: (event: Event) => Promise<{ approved: boolean; reference: string } | null>;
  }) { super(o); }
}
export type DeploymentEvent = Event;
/** Historical archive renderer only; the v2 dispatcher never uses this decision format. */
export function mariaLetter(e: Pick<Event, "packet" | "output" | "id">) {
  return [...(e.output?.letter ?? ["Разбор не подтверждён."]),
    `Пакет: ${e.packet.id}. ${e.output?.finding ?? "не проверено"}.`,
    `Решение ${digest(e.id).slice(0, 12)} — да/нет? Ответьте на это письмо только «да» или «нет».`,
    "Без вашего ответа продукт и подтверждённые правила не меняются."].join("\n");
}
