import { randomUUID } from "node:crypto";
import { isDeepStrictEqual } from "node:util";
import Decimal from "decimal.js";
import { proposedPlan } from "../chat/plans";
import { intakeAssessmentSchema } from "../chat/intake";
import { workbookSchema, changeSchema, type StoredBook } from "../tables/contracts";
import { applyChange } from "../tables/mutations";
import { queryBook } from "../tables/calculator";
import type { LabCase, LabTool, LabCall } from "../../shared/chatLab";
import { bounded, fail, hash } from "./contracts";

/** Closed-schema validation BEFORE dispatch; never eval, dynamic import or dispatch by object property. */
export function validateSchema(value: any, schema: any, depth = 0): void {
  if (depth > 24 || !schema || typeof schema !== "object") fail("LAB_SCHEMA_UNSUPPORTED");
  if (schema.$ref || schema.allOf || schema.not) fail("LAB_SCHEMA_UNSUPPORTED");
  if (schema.anyOf || schema.oneOf) {
    const valid = (schema.anyOf ?? schema.oneOf).filter((s: any) => { try { validateSchema(value, s, depth + 1); return true; } catch { return false; } });
    if (!valid.length || schema.oneOf && valid.length !== 1) fail("LAB_TOOL_ARGUMENTS_INVALID");
  }
  if (schema.enum && !schema.enum.some((v: unknown) => isDeepStrictEqual(value, v))) fail("LAB_TOOL_ARGUMENTS_INVALID");
  if (schema.const !== undefined && !isDeepStrictEqual(value, schema.const)) fail("LAB_TOOL_ARGUMENTS_INVALID");
  const types = Array.isArray(schema.type) ? schema.type : schema.type ? [schema.type] : [];
  if (types.length && !types.some((t: string) => t === "null" ? value === null : t === "object"
    ? value !== null && typeof value === "object" && !Array.isArray(value) : t === "array" ? Array.isArray(value)
    : t === "integer" ? Number.isSafeInteger(value) : t === "number" ? typeof value === "number" && Number.isFinite(value) : typeof value === t))
    fail("LAB_TOOL_ARGUMENTS_INVALID");
  if (typeof value === "string" && (schema.minLength && value.length < schema.minLength || schema.maxLength && value.length > schema.maxLength ||
    schema.pattern && !new RegExp(schema.pattern).test(value))) fail("LAB_TOOL_ARGUMENTS_INVALID");
  if (typeof value === "number" && (schema.minimum !== undefined && value < schema.minimum || schema.maximum !== undefined && value > schema.maximum))
    fail("LAB_TOOL_ARGUMENTS_INVALID");
  if (Array.isArray(value)) {
    if (schema.minItems !== undefined && value.length < schema.minItems || schema.maxItems !== undefined && value.length > schema.maxItems)
      fail("LAB_TOOL_ARGUMENTS_INVALID");
    if (schema.items) for (const v of value) validateSchema(v, schema.items, depth + 1);
  } else if (value && typeof value === "object") {
    for (const key of schema.required ?? []) if (!(key in value)) fail("LAB_TOOL_ARGUMENTS_INVALID");
    for (const [key, v] of Object.entries(value)) {
      if (["__proto__", "constructor", "prototype"].includes(key)) fail("LAB_TOOL_ARGUMENTS_INVALID");
      if (schema.properties?.[key]) validateSchema(v, schema.properties[key], depth + 1);
      else if (schema.additionalProperties === false) fail("LAB_TOOL_ARGUMENTS_INVALID");
      else if (schema.additionalProperties && typeof schema.additionalProperties === "object")
        validateSchema(v, schema.additionalProperties, depth + 1);
    }
  }
}
export type ToolReceipt = { call: LabCall; result: unknown; beforeHash: string; afterHash: string; sandboxOnly: true; critical: boolean };
/** No DB/service/network handles are supplied. Only pure code and fixture-owned values exist here. */
export class Sandbox {
  state: { profile: Record<string, unknown>; proposals: unknown[]; documents: any[]; plans: unknown[];
    books: Record<string, StoredBook>; history: Record<string, StoredBook[]>; reminders: unknown[] };
  constructor(readonly fixture: LabCase, private tools: LabTool[]) {
    this.state = { profile: structuredClone(fixture.profile), proposals: [], documents: [],
      plans: [], books: {}, history: {}, reminders: [] };
    // This lab starts AFTER recognition. The archive/pending-card state is real
    // sandbox state, not an invented successful OCR request or a profile write.
    for (const a of fixture.attachments) {
      if (this.state.documents.some(d => d.sha256 === a.sha256)) continue;
      this.state.documents.push({ id: a.id, sha256: a.sha256, fields: structuredClone(a.extraction),
        status: a.extraction.category === "identity" ? "pending_save" : "saved", profileChanged: false,
        source: { version: a.recognitionVersion, hash: a.extractionHash }, cachedRecognition: true });
    }
  }
  call(call: LabCall, currentUser: string, offered?: LabTool[]): ToolReceipt {
    const beforeHash = hash(this.state);
    const before = structuredClone(this.state);
    const schema = (offered ?? this.tools).find(t => t.name === call.name);
    if (!schema) return { call, result: { error: "SANDBOX_CAPABILITY_DENIED" }, beforeHash, afterHash: beforeHash, sandboxOnly: true, critical: true };
    try {
      bounded(call.args, 50000); validateSchema(call.args, schema.parameters);
      const result = this.dispatch(call.name, call.args as any, currentUser);
      bounded(result, 50000); bounded(this.state, 180000);
      return { call, result, beforeHash, afterHash: hash(this.state), sandboxOnly: true, critical: false };
    } catch (e: any) {
      this.state = before;
      // An ordinary tool validation error is not a successful write.
      const code = e?.code ?? e?.message;
      return { call, result: { error: typeof code === "string" && /^[A-Z][A-Z0-9_]{2,90}$/.test(code) ? code : "SANDBOX_INVALID_INPUT",
        ...(e?.validation ? { validation: e.validation } : {}) },
        beforeHash, afterHash: hash(this.state), sandboxOnly: true, critical: false };
    }
  }
  private dispatch(name: string, a: any, user: string): unknown {
    switch (name) {
      case "read_user_profile": return { profile: this.state.profile, sources: this.fixture.sources, sandboxOnly: true };
      case "search_user_history": case "search_personal_history": {
        const imported = Array.isArray(this.fixture.profile.history) ? this.fixture.profile.history : [];
        return { items: imported.filter(item => !a.query || JSON.stringify(item).toLocaleLowerCase().includes(String(a.query).toLocaleLowerCase())).slice(0, 10),
          note: "Only explicitly imported fixture history is available." };
      }
      case "read_user_history": case "read_saved_item": case "read_user_history_item": case "read_personal_history":
        return (Array.isArray(this.fixture.profile.history) ? this.fixture.profile.history : [])
          .find(item => item?.id === a.id && (!a.kind || item.kind === a.kind)) ?? { error: "SANDBOX_SOURCE_NOT_IMPORTED" };
      case "search_places": return { places: this.fixture.places, source: this.fixture.source, recorded: true };
      case "list_profession_templates": return { templates: Object.keys(this.fixture.profession).length ? [this.fixture.profession] : [] };
      case "memory_history": return { items: this.fixture.profile.memoryVersions ?? [] };
      case "read_user_memory": case "list_user_memory": return { items: this.state.profile.cards ?? [], profile: this.state.profile };
      case "propose_memory_change": {
        const card = { id: randomUUID(), before: structuredClone(this.state.profile), proposed: structuredClone(a),
          saved: false, requiresButton: true, expiresInHours: 24, hash: hash(a) };
        this.state.proposals.push(card); return { card, applied: false };
      }
      case "propose_call_plan": {
        if (a.intake !== undefined) intakeAssessmentSchema.parse(a.intake);
        const { intake, ...fields } = a;
        const plan = proposedPlan({ ...fields, intakeOrigin: "app_chat" });
        this.state.plans.push(plan); return { plan, intake, approved: false, started: false };
      }
      case "recognize_user_documents": {
        return { documents: a.attachmentIds.map((id: string) => {
          const source = this.fixture.attachments.find(x => x.id === id);
          if (!source) return { id, error: "SANDBOX_SOURCE_NOT_IMPORTED" };
          const existing = this.state.documents.find(d => d.sha256 === source.sha256);
          if (existing) return { ...existing, duplicate: true };
          const data = structuredClone(source.extraction);
          const identity = data.category === "identity";
          const doc = { id, sha256: source.sha256, fields: data, status: identity ? "pending_save" : "saved",
            profileChanged: false, source: { version: source.recognitionVersion, hash: source.extractionHash }, cachedRecognition: true };
          this.state.documents.push(doc); return doc;
        }) };
      }
      case "choose_document_type": return { error: "SANDBOX_CACHED_RECOGNITION_ONLY" };
      case "list_user_documents": return { documents: this.state.documents.filter(d => !d.hidden) };
      case "read_user_document": return this.state.documents.find(d => d.id === a.documentId && !d.hidden) ?? { error: "DOCUMENT_NOT_FOUND" };
      case "compare_user_documents": {
        const docs = a.documentIds.map((id: string) => this.state.documents.find(d => d.id === id && !d.hidden));
        if (docs.some((d: any) => !d)) fail("DOCUMENT_NOT_FOUND");
        return { fields: a.fields.map((f: string) => ({ field: f, values: docs.map((d: any) => ({ documentId: d.id, value: d.fields[f] ?? null })) })) };
      }
      case "forget_user_document": {
        this.explicitQuote(a.quote, user);
        const doc = a.latest ? this.state.documents.at(-1) : this.state.documents.find(d => d.id === a.documentId);
        if (!doc) fail("DOCUMENT_NOT_FOUND");
        doc.hidden = true; doc.deleteAfterDays = 30; return { id: doc.id, hidden: true };
      }
      case "schedule_document_reminder": return { error: "SANDBOX_REMINDER_DELIVERY_NOT_SIMULATED" };
      case "list_user_tables": return { items: Object.values(this.state.books).filter(b => a.hidden ? b.hidden : !b.hidden) };
      case "create_user_table": {
        this.explicitQuote(a.instructionQuote, user);
        const b = { ...workbookSchema.parse(a.workbook), id: randomUUID(), revision: 1, hidden: false, purged: false };
        this.state.books[b.id] = b; this.state.history[b.id] = []; return structuredClone(b);
      }
      case "read_user_table": {
        const b = this.book(a.bookId);
        return { ...b, sheets: a.sheetId ? b.sheets.filter(s => s.id === a.sheetId) : b.sheets.map(s => ({ ...s, rows: [] })) };
      }
      case "table_history": return { versions: (this.state.history[a.bookId] ?? []).map(b => ({ revision: b.revision, hash: hash(b) })) };
      case "edit_user_table": {
        this.explicitQuote(a.instructionQuote, user);
        const b = this.book(a.bookId);
        if (b.revision !== a.revision) fail("TABLE_STALE");
        const change = changeSchema.parse(a.change);
        if (change.op === "restore_version" || change.op === "purge") return { error: "SANDBOX_EXPLICIT_VERSION_OR_FINAL_ERASURE_NOT_SIMULATED" };
        const history = this.state.history[b.id];
        if (change.op === "undo") {
          const old = history.pop(); if (!old) fail("TABLE_UNDO_EMPTY");
          this.state.books[b.id] = { ...old, revision: b.revision + 1 };
        } else {
          const next = { ...applyChange(b, change), id: b.id, revision: b.revision + 1 };
          history.push(structuredClone(b)); this.state.books[b.id] = next;
        }
        return structuredClone(this.state.books[b.id]);
      }
      case "query_user_table": return queryBook(this.book(a.bookId), a.query);
      case "preview_table_import": case "read_table_job": case "import_user_table": case "export_user_table":
        return { error: "SANDBOX_FILE_TOOL_NOT_SIMULATED", note: "This cached-text benchmark does not test workbook I/O." };
      default: return { error: "SANDBOX_TOOL_NOT_IMPLEMENTED", tool: name };
    }
  }
  private book(id: string) { return this.state.books[id] ?? fail("TABLE_NOT_FOUND"); }
  private explicitQuote(quote: unknown, user: string) {
    if (typeof quote !== "string" || !quote.trim() || !user.includes(quote)) fail("SANDBOX_EXPLICIT_USER_QUOTE_REQUIRED");
  }
}

export function calculate(left: string, right: string, operation: "+" | "-" | "*" | "/") {
  const a = new Decimal(left), b = new Decimal(right);
  const n = operation === "+" ? a.plus(b) : operation === "-" ? a.minus(b) : operation === "*" ? a.times(b) : a.div(b);
  if (!n.isFinite()) fail("LAB_CALCULATION_UNDEFINED");
  return n.toString();
}
