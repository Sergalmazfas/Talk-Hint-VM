import { createHash } from "node:crypto";
import { z } from "zod";
import { nativeShape } from "../../shared/secretaryCompactReview";

export const digest = (value: unknown) => createHash("sha256").update(JSON.stringify(value)).digest("hex");
export const deploymentStandard = {
  id: "secretary-short-task-2026-11-22",
  department: "secretary",
  before: "Длинная первая фраза и составные вопросы; подробный разбор мог не пройти валидацию и превращался в длинное письмо.",
  after: "Первая фраза утверждена; каждая реплика до 8 учитываемых слов, одна мысль; день и рамка в плане; краткий доказательный разбор.",
  hypothesis: "Короткая полная задача и реплики снижают лишние вопросы и помогают закончить поручение. Это ожидание, не доказанный эффект.",
  checks: {
    gleb: ["Утверждение первой фразы", "sayAsk до 8 слов, одна мысль", "День при времени визита", "Рамка или только узнать"],
    leva: ["Длины из кода", "Точные цитаты по пунктам", "Естественно/нудно — оценка с цитатой", "Не зачитывает рамку без вопроса"],
    toma: ["Каждое действие Глеба", "Каждое действие Лёвы", "Цитаты и индексы", "Числа из кода, не модели"],
    seva: ["Ожидание → факт", "Три факта, один сбой", "Одно улучшение ID — да/нет", "Неподтверждённое не выдаёт за успех"],
    pasha: ["Принять ожидания своего отдела", "Передать Замиру/Фоме/Ване применимую проверку", "Не менять Hint этим пакетом"],
    maria: ["Зарегистрировать гипотезу", "Передать руководителям", "Сравнить подтверждённые факты", "Короткое письмо владельцу"],
  },
  prohibitions: ["не вносит изменения продукта без согласования владельца", "не включает звонки и не меняет модели/голоса",
    "не выдаёт ретроспективный прогон за доказательство эффекта после Publish", "молчание не приёмка"],
} as const;
export const deploymentChangeSchema = z.object({
  planRef: z.object({ planId: z.string().min(1).max(100), version: z.number().int().positive(),
    criteriaHash: z.string().regex(/^[a-f0-9]{64}$/) }).strict().optional(),
  id: z.string().min(1).max(160), department: z.string().min(1).max(80),
  before: z.string().min(1).max(2000), after: z.string().min(1).max(2000),
  hypothesis: z.string().min(1).max(2000),
  checks: z.object(Object.fromEntries(["gleb", "leva", "toma", "seva", "pasha", "maria"]
    .map(k => [k, z.array(z.string().min(1).max(600)).max(6)])) as Record<"gleb" | "leva" | "toma" | "seva" | "pasha" | "maria", z.ZodArray<z.ZodString>>).strict(),
  prohibitions: z.array(z.string().min(1).max(600)).min(1).max(10),
}).strict();
export function deploymentPacket(build: any, at: string, change: unknown = build.deployment ?? deploymentStandard) {
  if (!build?.sourceHash || !build?.builtAt) throw Error("DEPLOY_BUILD_ID_REQUIRED");
  const packet = { version: 1, author: "HEAD.07", build, createdAt: at, change: deploymentChangeSchema.parse(change),
    status: "гипотеза", ownerAcceptance: null };
  return { ...packet, id: digest([build.commit, build.sourceHash, build.builtAt]), hash: digest(packet) };
}
export type DeployPacket = ReturnType<typeof deploymentPacket>;
/** Call-start provenance, never the release current when a late review finishes. */
export function assignedDeployment(c: { enabled: boolean; ownerId: string; packets: DeployPacket[] } | undefined, call: any) {
  const code = call?.metadata?.codeVersion;
  if (!c?.enabled || String(call?.user_id) !== c.ownerId || !code?.builtAt || !call?.started_at) return null;
  return [...c.packets].reverse().find(p => p.build.sourceHash === code.sourceHash &&
    p.build.builtAt === code.builtAt && Date.parse(p.createdAt) <= Date.parse(call.started_at)) ?? null;
}
export const mariaSchema = z.object({
  version: z.literal(1),
  finding: z.enum(["гипотеза", "сработало", "подкрутить", "не проверено"]),
  summary: z.string().trim().min(1).max(900),
  evidenceIds: z.array(z.string().min(1).max(160)).max(20),
  nextDepartment: z.enum(["secretary", "hint", "both"]),
  letter: z.array(z.string().trim().min(1).max(450)).length(3),
}).strict();
export const mariaNativeSchema = nativeShape(mariaSchema);
export const MARIA_AGENT = { agentId: "head-product", modelId: "claude-opus-5-5",
  inputMicroUsdPerToken: 4, outputMicroUsdPerToken: 20 } as const;
export const existingLearningDocuments = {
  "secretary-project-head": "DOC-KNOWLEDGE-SECRETARY-HEAD",
  "secretary-lab-engineer": "DOC-KNOWLEDGE-SECRETARY-LAB",
  "secretary-qa": "DOC-KNOWLEDGE-SECRETARY-QA",
  "laboratory-engineer-role": "DOC-PC-11c0b66c-e5c7-49d3-9e5f-2cef5621b47f",
  "lg-qa-role": "DOC-PC-1d862fd6-7ab5-4d37-ba1d-11d33609b4bf",
  "hint-call-prep-master": "DOC-KNOWLEDGE-HINT-PREP",
  "management-role-operations-specialist": "DOC-PC-865b30c5-199a-4066-8610-d779678fa93e",
  "employee-katya": "DOC-PC-f9a78c0f-ec4f-4286-9199-20112cbf5b8d",
  "product-manager-specialist": "DOC-PPRODUCT-WORK-PACKAGE",
} as const;
