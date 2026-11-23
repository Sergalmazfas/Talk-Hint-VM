import { z } from "zod";
import type { ModelCommand, ProjectModelState } from "../../shared/projectModel";
import { readProductBook, productBookDocumentId, productBookText } from "../../shared/productBook";
import { ModelError } from "../projectModel/modelError";
import { textHash, journalDocumentId } from "./knowledgeAppend";
import { existingLearningDocuments } from "../aiCrew/deployPacket";
import { documentTextLimit } from "../projectModel/documentVolumes";

const allowed = [journalDocumentId, productBookDocumentId, ...Object.values(existingLearningDocuments)] as [string, ...string[]];
export const deployLearningInput = z.object({
  revision: z.number().int().nonnegative(), requestId: z.string().uuid(),
  reason: z.string().min(1).max(3000), ownerDecisionRef: z.string().min(1).max(1000),
  documentId: z.enum(allowed), documentHash: z.string().regex(/^[a-f0-9]{64}$/),
  entry: z.object({
    id: z.string().regex(/^[a-zA-Z0-9:_.-]{1,180}$/),
    releaseId: z.string().regex(/^[a-f0-9]{64}$/), at: z.string().datetime(),
    kind: z.enum(["hypothesis", "department_ack", "plan_fact", "owner_decision"]),
    author: z.enum(["Мария Соболь", "Сева", "Паша"]),
    status: z.enum(["гипотеза", "сработало", "подкрутить", "не проверено", "принято владельцем", "отклонено владельцем"]),
    text: z.string().min(1).max(6000), sourceRefs: z.array(z.string().min(1).max(500)).min(1).max(30),
    ownerDecision: z.boolean().nullable(), decisionRef: z.string().min(1).max(1000).nullable(),
  }).strict(),
}).strict();
function build(state: ProjectModelState, raw: unknown, verifiedOwner = false) {
  const a = deployLearningInput.parse(raw);
  const fail = (message: string): never => { throw new ModelError(409, message); };
  const doc = state.documents.find(d => d.id === a.documentId) ?? fail("Существующая книжка недоступна; новая не создаётся.");
  if (textHash(doc.text) !== a.documentHash) fail("Документ изменился; перечитайте revision/hash.");
  if (a.entry.ownerDecision !== null && (!verifiedOwner || a.entry.kind !== "owner_decision" || !a.entry.decisionRef) ||
      /^(принято|отклонено) владельцем$/.test(a.entry.status) && a.entry.ownerDecision === null)
    fail("Решение владельца требует отдельного подтверждённого источника.");
  let next: string;
  if (doc.id === productBookDocumentId) {
    if (!verifiedOwner || a.entry.kind !== "owner_decision" || a.entry.ownerDecision !== true)
      fail("Утверждённый паспорт меняет только владелец по конкретной версии предложения.");
    const book = readProductBook(doc) ?? fail("Неподдерживаемый паспорт, исходник не перезаписан.");
    const previous = (book.deploymentLearning ?? []) as any[];
    if (!Array.isArray(previous) || previous.some(e => e.id === a.entry.id)) fail("Запись уже существует или раздел повреждён.");
    next = productBookText({ ...book, version: book.version + 1, updatedAt: a.entry.at,
      current: `${book.current}\n\nПакет ${a.entry.releaseId}: ${a.entry.status}.\n${a.entry.text}\nИсточник: ${a.entry.sourceRefs.join("; ")}`,
      deploymentLearning: [...previous, a.entry] });
    const reread = readProductBook({ ...doc, text: next });
    if (!reread || reread.version !== book.version + 1 || reread.previousPassport !== book.previousPassport)
      fail("Проверка читателя книги не пройдена.");
  } else {
    let parsed: any;
    try { parsed = JSON.parse(doc.text); } catch { return fail("Неизвестный формат книжки; текст не затёрт."); }
    if (!parsed || Array.isArray(parsed) || !parsed.format) fail("Неизвестный формат документа.");
    const field = doc.id === journalDocumentId ? "crewJournalEntries" : "proposedLessons";
    const previous = parsed[field] ?? [];
    if (!Array.isArray(previous) || previous.some((e: any) => e.id === a.entry.id)) fail("Запись уже существует или раздел повреждён.");
    // Existing accepted lessons, personality, prompts and all other fields stay intact.
    const entry = doc.id === journalDocumentId ? a.entry : { ...a.entry, status: "proposed",
      observedStatus: a.entry.status, acceptedAt: null, acceptedBy: null, actualAuthor: a.entry.author,
      roleId: Object.entries(existingLearningDocuments).find(([, id]) => id === doc.id)?.[0],
      name: `Ожидания выпуска: ${a.entry.status}`, proposedBy: "Мария Соболь",
      reviewerRoleId: "head-engineering", acceptorId: "owner", before: "Гипотеза не зарегистрирована в этой книжке",
      learned: a.entry.text, next: "Проверить по факту; принятие урока владельцем отдельно",
      sourceEntryId: a.entry.sourceRefs.find(r => r.startsWith("journal-entry:"))?.slice("journal-entry:".length) ?? null,
      registeredAt: a.entry.at };
    next = JSON.stringify({ ...parsed, [field]: [...previous, entry] });
  }
  if (next.length > documentTextLimit) fail("Документ заполнен; история не обрезается, требуется решение владельца.");
  const command: ModelCommand = { type: "saveDocument", id: doc.id, title: doc.title,
    text: next, url: doc.url, elementIds: doc.elementIds };
  return { commands: [command], roleId: "head-product", targetId: doc.id };
}
export const deployLearningCommands = (state: ProjectModelState, raw: unknown) => build(state, raw);
// Deliberately not routed as an MCP tool. Called only after authenticated owner API /
// verified reply to the exact outbound message; model outputs cannot mint this authority.
export const verifiedOwnerLearningCommands = (state: ProjectModelState, raw: unknown) => build(state, raw, true);
