import { describe, expect, it } from "vitest";
import { initialModel } from "../projectModel/seed";
import { applyCommand } from "../projectModel/domain";
import { assertTransactionBatch } from "../projectModel/transactionBatch";
import { passportV16DocumentText } from "../productCrew/approvedPassportV16";
import { productBookDocumentId, readProductBook } from "../../shared/productBook";
import { textHash } from "../productCrew/knowledgeAppend";
import { persistProductEvent } from "./productEffects";
import { approved682ProposalHash, secretaryHeadBook, valid682Decision } from "./approved682Decision";
import { configuredProduct, fixtureAt as at, fixtureSources, fixtureAnswer } from "./productCycle.fixtures";
import { ProductCycle } from "./productCycle";
import type { ModelCommand } from "../../shared/projectModel";
function fixture() {
  const { m, card } = configuredProduct(), p = m.state.deploymentCycle!.product!;
  delete p.cards[card.key]; card.key = "682@2"; card.version = 2; card.phase = "accepted"; p.cards[card.key] = card;
  card.maria = { at, accepted: true, note: "free fixture", requestId: "fixture" };
  p.permissions = { books: true, mail: true, operatorQuestions: true };
  let state = initialModel(), writes = 0;
  for (const [id, text] of [[productBookDocumentId, passportV16DocumentText()],
    [secretaryHeadBook, JSON.stringify({ format: "free-fixture", acceptedLessons: ["keep"], proposedLessons: [] })]]) {
    state = applyCommand(state, { type: "createDocument", id, text, title: id, url: "", elementIds: [] }, "owner");
  }
  p.sources = fixtureSources(); p.sources.books = state.documents.map(d => ({
    id: d.id, hash: textHash(d.text), text: d.text, revision: state.revision, updatedAt: at, url: "fixture:book" }));
  const proposal = { id: "", cardKey: card.key, beforeHash: textHash(state.documents.find(d => d.id === productBookDocumentId)!.text),
    secretaryBookBeforeHash: textHash(state.documents.find(d => d.id === secretaryHeadBook)!.text), criteriaHash: card.criteriaHash,
    snapshotHash: "a".repeat(64), text: "Подтверждённый факт по трём звонкам, без нового разрешения менять продукт",
    at, sourceRefs: ["fixture:three-calls"], decision: undefined as undefined | { accepted: boolean; ref: string; at: string } };
  proposal.id = approved682ProposalHash(proposal); p.proposals.push(proposal);
  const event = { id: `passport:${proposal.id}`, at, card, kind: "owner_decision" as const,
    proposalId: proposal.id, text: proposal.text, refs: proposal.sourceRefs, beforeHash: proposal.beforeHash,
    secretaryBookBeforeHash: proposal.secretaryBookBeforeHash, ownerDecisionRef: "owner-api:fixture:specific-hash" };
  const repo = { read: async () => structuredClone(state), update: async () => { throw Error("NO_SINGLE_WRITES"); },
    updateMany: async (owner: string, revision: number, commands: ModelCommand[], hypothesis?: string) => {
      expect(revision).toBe(state.revision); expect(commands).toHaveLength(3);
      assertTransactionBatch(owner, revision, commands, hypothesis!);
      const next = commands.reduce((s, c) => applyCommand(s, c, owner), state);
      state = next; writes++; return structuredClone(state);
    } };
  const approve = () => { proposal.decision = { accepted: true, ref: event.ownerDecisionRef, at }; };
  return { m, p, card, proposal, event, repo, approve, get: () => state, writes: () => writes };
}
describe("682 addressed consent, not a blanket books grant", () => {
  it("books=true causes no hypothesis, acknowledgement, report or journal write", async () => {
    const f = fixture(), persist = async () => { throw Error("UNAPPROVED_WRITE"); };
    const provider = { listModels: async () => [], message: async () => { throw Error("NO_PAID_CALL"); } };
    // Call effects directly: all synthetic event kinds exist, but no owner yes.
    await (new ProductCycle({ store: f.m, provider, environment: "production", owner: "owner",
      persistProduct: persist }) as any).effects();
    expect(f.writes()).toBe(0); expect(f.m.state.deploymentCycle!.product!.receipts).toEqual({});
    expect(valid682Decision(f.p, f.proposal)).toBe(false);
  });
  it("one addressed yes writes passport v17 + Seva before/after + receipt atomically and replays without writing", async () => {
    const f = fixture(); f.approve();
    const options = { repo: f.repo, owner: "owner", canWrite: async () => valid682Decision(f.p, f.proposal) };
    const result: any = await persistProductEvent(options, f.event);
    expect(f.writes()).toBe(1); expect(result[0].documents).toHaveLength(2);
    expect(readProductBook(f.get().documents.find(d => d.id === productBookDocumentId))?.version).toBe(17);
    const seva = JSON.parse(f.get().documents.find(d => d.id === secretaryHeadBook)!.text);
    expect(seva.acceptedLessons).toEqual(["keep"]); expect(seva.proposedLessons[0].before).toContain(f.proposal.beforeHash);
    expect(seva.proposedLessons[0].learned).toBe(f.proposal.text);
    expect(seva.proposedLessons[0].ownerDecision).toBe(true);
    expect((await persistProductEvent(options, f.event) as any)[0].replayed).toBe(true); expect(f.writes()).toBe(1);
  });
  it.each(["no", "wrong-criteria", "wrong-text", "wrong-hash", "stale-passport", "stale-seva"])("%s cannot write", async kind => {
    const f = fixture(); f.approve();
    if (kind === "no") f.proposal.decision!.accepted = false;
    if (kind === "wrong-criteria") f.proposal.criteriaHash = "b".repeat(64);
    if (kind === "wrong-text") f.proposal.text += "changed";
    if (kind === "wrong-hash") f.proposal.id = "c".repeat(64);
    if (kind === "stale-passport") f.p.sources.books.find(b => b.id === productBookDocumentId)!.hash = "d".repeat(64);
    if (kind === "stale-seva") f.p.sources.books.find(b => b.id === secretaryHeadBook)!.hash = "e".repeat(64);
    await expect(persistProductEvent({ repo: f.repo, owner: "owner",
      canWrite: async () => valid682Decision(f.p, f.proposal) }, f.event)).rejects.toThrow("NOT_APPROVED");
    expect(f.writes()).toBe(0);
  });
  it.each([productBookDocumentId, secretaryHeadBook])("live %s hash change aborts both documents, even with an accepted cached decision", async id => {
    const f = fixture(); f.approve();
    const repo = { ...f.repo, read: async () => { const s = await f.repo.read(); s.documents.find(d => d.id === id)!.text += "\nchanged"; return s; } };
    await expect(persistProductEvent({ repo, owner: "owner", canWrite: async () => true }, f.event)).rejects.toThrow("STALE");
    expect(f.writes()).toBe(0);
  });
  it("cannot use books=true for an automatic 682 event or revoke between preparation and commit", async () => {
    const f = fixture(); f.approve();
    await expect(persistProductEvent({ repo: f.repo, owner: "owner", canWrite: async () => true },
      { ...f.event, kind: "hypothesis" })).rejects.toThrow("ADDRESSED_DECISION_REQUIRED");
    let checks = 0;
    await expect(persistProductEvent({ repo: f.repo, owner: "owner", canWrite: async () => ++checks < 3 },
      f.event)).rejects.toThrow("REVOKED");
    expect(f.writes()).toBe(0);
  });
  it.each(["owner", "replit", "claude"] as const)("%s question can answer but cannot prepare or apply a standard change", async caller => {
    const f = fixture(); f.p.proposals = [];
    const provider = { listModels: async () => [], message: async (_model: string, input: string) => ({
      model: "claude-opus-5-5", text: JSON.stringify({ ...fixtureAnswer(JSON.parse(input).snapshot),
        passportProposal: "Нельзя применять из операторского вопроса" }),
      usage: { input_tokens: 10, output_tokens: 10 }, http: { httpStatus: 200 }, stopReason: "end_turn",
    }) };
    const cycle = new ProductCycle({ store: f.m, provider, environment: "production", owner: "owner", now: () => new Date(at) });
    expect((await cycle.ask(caller, "Какой стандарт?", `fixture:${caller}`)).status).toBe("done");
    expect(f.m.state.deploymentCycle!.product!.proposals).toHaveLength(0);
    expect(f.writes()).toBe(0); expect(readProductBook(f.get().documents.find(d => d.id === productBookDocumentId))?.version).toBe(16);
  });
});
