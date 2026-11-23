import { productHash as digest } from "./productHash";
import { planInput, registerProductPlan, planReceiptSchema, headReceiptSchema,
  type ProductRuntime, type PlanCard, type ProductRequest } from "./productPlan";

/** Owner-importable proof of the two REAL pre-Publish handoffs, not a prod run. */
export function exportProductBootstrap(p: ProductRuntime, key: string) {
  const card = p.cards[key];
  if (!card || !["accepted", "released"].includes(card.phase)) throw Error("BOOTSTRAP_HANDOFFS_NOT_ACCEPTED");
  const ids = [`plan:${key}`, ...card.departments.map(d => `ack:${key}:${d}`)];
  const receipts = ids.map(id => p.requests[id]);
  if (receipts.some(r => !r || r.status !== "done" || !r.http?.requestId || r.http.httpStatus !== 200))
    throw Error("BOOTSTRAP_REAL_RECEIPTS_REQUIRED");
  const body = { version: 2, origin: "dev_authorized_replay", card, receipts };
  return { ...body, hash: digest(body) };
}
export function importProductBootstrap(p: ProductRuntime, raw: any, at: string, ownerRef: string) {
  const { hash, ...body } = raw ?? {};
  if (body.version !== 2 || body.origin !== "dev_authorized_replay" || !ownerRef ||
    digest(body) !== hash || !Array.isArray(body.receipts)) throw Error("BOOTSTRAP_HASH_OR_PERMISSION_INVALID");
  const c = body.card as PlanCard;
  const input = planInput.parse({ planId: c.planId, version: c.version, ownerGoal: c.ownerGoal,
    change: c.change, departments: c.departments, criteria: c.criteria });
  if (digest(input) !== c.criteriaHash || c.key !== `${c.planId}@${c.version}` ||
    !Number.isFinite(Date.parse(c.registeredAt)) || Date.parse(c.registeredAt) > Date.parse(at) ||
    c.publications.length) throw Error("BOOTSTRAP_PLAN_INVALID");
  const expected = [{ id: `plan:${c.key}`, role: "head-product", model: "claude-opus-5-5", schema: planReceiptSchema(c, true) },
    ...c.departments.map(d => ({ id: `ack:${c.key}:${d}`,
      role: d === "secretary" ? "secretary-project-head" : "product-manager-specialist",
      model: "claude-sonnet-5-5", schema: headReceiptSchema(c, d, true) }))];
  if (body.receipts.length !== expected.length) throw Error("BOOTSTRAP_RECEIPTS_INCOMPLETE");
  for (const x of expected) {
    const r = body.receipts.find((r: ProductRequest) => r?.id === x.id);
    if (!r || r.role !== x.role || r.model !== x.model || r.status !== "done" ||
      r.http?.httpStatus !== 200 || !/^req_[a-zA-Z0-9_-]+$/.test(r.http?.requestId ?? "") ||
      !Number.isSafeInteger(r.usage?.input_tokens) || !Number.isSafeInteger(r.usage?.output_tokens) ||
      r.usage.input_tokens < 0 || r.usage.output_tokens < 0 || !Number.isFinite(Date.parse(r.at)) ||
      Date.parse(r.at) < Date.parse(c.registeredAt) || Date.parse(r.at) > Date.parse(at))
      throw Error("BOOTSTRAP_RECEIPT_INVALID");
    const out: any = x.schema.parse(JSON.parse(r.raw));
    if (x.role === "head-product" && digest([...out.assignedDepartments].sort()) !== digest([...c.departments].sort()))
      throw Error("BOOTSTRAP_SCOPE_INVALID");
    if (x.role !== "head-product" && out.accepted !== true) throw Error("BOOTSTRAP_HEAD_REJECTED");
    if (digest(out) !== digest(r.output)) throw Error("BOOTSTRAP_OUTPUT_MISMATCH");
  }
  const maria = body.receipts.find((r: ProductRequest) => r.id === `plan:${c.key}`);
  const finished = (r: ProductRequest) => r.completedAt ?? r.at;
  if (body.receipts.some((r: ProductRequest) => !Number.isFinite(Date.parse(finished(r))) ||
    Date.parse(finished(r)) < Date.parse(r.at) || Date.parse(finished(r)) > Date.parse(at) ||
    r.id !== maria.id && Date.parse(r.at) < Date.parse(finished(maria))))
    throw Error("BOOTSTRAP_HANDOFF_ORDER_INVALID");
  if (p.cards[c.key]) throw Error("BOOTSTRAP_PLAN_ALREADY_EXISTS");
  const next = registerProductPlan(p, input, c.registeredAt, `import:${ownerRef}:${hash}`, true);
  next.maria = { at: finished(maria), raw: structuredClone(maria.output), note: maria.output.note };
  for (const department of c.departments) {
    const head = body.receipts.find((r: ProductRequest) => r.id === `ack:${c.key}:${department}`);
    next.heads[department] = { at: finished(head), accepted: true, reason: head.output.reason, requestId: head.id };
  }
  next.phase = "accepted";
  for (const r of body.receipts) p.requests[r.id] = { ...structuredClone(r), origin: "imported-dev",
    qualityNotes: ["note", "reason"].flatMap(path => typeof r.output?.[path] === "string" && r.output[path].length > 700 ?
      [{ path, status: "длинно", characters: r.output[path].length, message: `длинно, ${r.output[path].length} символов` }] : []) };
  return next;
}
