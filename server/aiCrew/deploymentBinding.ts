import type { Pool } from "pg";
import type { ModelRepository } from "../projectModel/repository";
import type { StateStore } from "./store";
import type { CrewProvider } from "./anthropic";
import { DeploymentCycle } from "./deploymentCycle";
import { persistProductEvent } from "./productEffects";
import { readProductSources, reportForProduct } from "./productSources";
import { correctedProductRow } from "./correctionProjection";
import { digest, assignedDeployment } from "./deployPacket";
import { GmailLabMail } from "../callLab/mail";
import { ownerCallsSql } from "../callLab/policy";
import { valid682Decision } from "./approved682Decision";
import { observationActivation } from "./approved682Observation";

export function bindDeploymentCycle(o: {
  environment: string; owner: string; store: StateStore; company: ModelRepository; pool: Pool; provider: CrewProvider;
}) {
  const mail = new GmailLabMail();
  const permitted = async (permission: "books" | "mail") => {
    const s = await o.store.read(), c = s.deploymentCycle;
    return o.environment === "production" && !!s.control.enabled && !s.control.testSeriesId && c?.ownerId === o.owner &&
      !!c.enabled && !!c.product?.permissions[permission];
  };
  const binding = async () => {
    if (!await permitted("mail")) throw Error("DEPLOYMENT_EFFECTS_NOT_APPROVED");
    const row = (await o.pool.query(`SELECT recipient,connection_id,enabled FROM call_lab_controls
      WHERE key=$1 AND owner_id=$2 AND environment=$3`, [`production:${o.owner}`, o.owner, "production"])).rows[0];
    if (!row?.enabled || !row.recipient || !row.connection_id) throw Error("EXISTING_OWNER_MAIL_BINDING_REQUIRED");
    return row;
  };
  let cachedRevision = -1, cachedAt = 0, cachedRows: Promise<any[]> | undefined;
  const readRows = async () => {
    const s = await o.store.read(), c = s.deploymentCycle;
    if (!c?.enabled || !c.packets.length) return [];
    // New call reports do not bump the crew revision, so also expire by time.
    if (cachedRevision !== s.revision || Date.now() - cachedAt >= 60000) {
      cachedRevision = s.revision; cachedAt = Date.now();
      const pinned = c.product?.observation682?.slots.map(c => c.callId) ?? [];
      cachedRows = o.pool.query(`SELECT j.key,c.call_sid,c.user_id,c.lab_mode,c.metadata,c.started_at,c.ended_at,j.report
        FROM (${ownerCallsSql}) c JOIN call_lab_jobs j ON j.call_sid=c.call_sid
          AND j.owner_id=c.user_id AND j.environment=$2
        WHERE c.user_id=$1 AND c.lab_mode IN ('secretary','hint') AND j.status='report_ready'
          AND c.ended_at >= $3::timestamptz
        ORDER BY (c.call_sid = ANY($4::text[])) DESC, c.ended_at DESC LIMIT 33`,
      [o.owner, "production", c.packets[0].createdAt, pinned]).then(r => r.rows);
    }
    return cachedRows!;
  };
  return new DeploymentCycle({
    ...o,
    collectObservationCalls: async () => {
      const s = await o.store.read(), c = s.deploymentCycle, receipt = observationActivation(s);
      if (!c?.enabled || !receipt || c.product?.observation682?.sealed) return [];
      const publications = c.product?.cards["682@2"]?.publications ?? [];
      if (!publications.length) return [];
      const builds = publications.map(p => ({ sourceHash: p.build.sourceHash, builtAt: p.build.builtAt, observedAt: p.observedAt }));
      const rows = (await o.pool.query(`SELECT c.call_sid,c.started_at,c.metadata,c.user_id,c.lab_mode
        FROM (${ownerCallsSql}) c WHERE c.user_id=$1 AND c.lab_mode='secretary'
        AND c.call_sid IS NOT NULL AND c.started_at >= $2::timestamptz
        AND EXISTS (SELECT 1 FROM jsonb_array_elements($3::jsonb) b
          WHERE b->>'sourceHash'=c.metadata#>>'{codeVersion,sourceHash}'
          AND b->>'builtAt'=c.metadata#>>'{codeVersion,builtAt}'
          AND c.started_at >= (b->>'observedAt')::timestamptz)
        ORDER BY c.started_at,c.call_sid LIMIT 3`,
      [o.owner, receipt.at, JSON.stringify(builds)])).rows;
      return rows.flatMap(row => {
        const packet = assignedDeployment(c, row);
        return packet ? [{ callId: row.call_sid, startedAt: new Date(row.started_at).toISOString(), releaseId: packet.id }] : [];
      });
    },
    persistProduct: e => persistProductEvent({ repo: o.company, owner: o.owner, canWrite: async () => {
      if (!await permitted("books")) return false;
      const p = (await o.store.read()).deploymentCycle!.product!;
      if (e.card.key === "682@2" && (e.kind !== "owner_decision" ||
          !p.proposals.some(proposal => proposal.id === e.proposalId && valid682Decision(p, proposal) &&
            proposal.text === e.text && proposal.beforeHash === e.beforeHash &&
            proposal.secretaryBookBeforeHash === e.secretaryBookBeforeHash &&
            proposal.decision?.ref === e.ownerDecisionRef))) return false;
      const c = p.cards[e.card.key];
      return !!c && c.criteriaHash === e.card.criteriaHash && !["superseded", "rejected"].includes(c.phase);
    } }, e),
    deliverProduct: async e => mail.sendNotice(await binding(), `${digest(["maria", e.id])}@talkhint-lab.invalid`,
      e.subject, e.body, () => permitted("mail")),
    readProductReply: async e => e.gmailId ? mail.ownerDecision(await binding(), e.gmailId) : null,
    readBudgetReply: async e => e.gmailId ? mail.ownerBudgetReply(await binding(), e.gmailId) : null,
    collectSources: async () => {
      const s = await o.store.read(), c = s.deploymentCycle!;
      if (!Object.keys(c.product?.cards ?? {}).length) return c.product!.sources;
      const rows = await readRows();
      return readProductSources({ repo: o.company, owner: o.owner, at: new Date().toISOString(),
        reports: rows.flatMap(row => {
          const report = reportForProduct(correctedProductRow(row, s, o.owner, o.environment), c);
          return report ? [report] : [];
        }) });
    },
    collectFacts: async () => {
      const s = await o.store.read(), c = s.deploymentCycle;
      if (!c?.enabled || !c.packets.length) return [];
      const rows = await readRows();
      return rows.flatMap(original => {
        const row = correctedProductRow(original, s, o.owner, o.environment);
        const packet = assignedDeployment(c, row);
        if (!packet) return []; // Never attach an older call to the newest hypothesis.
        const report = row.report;
        const letter = report?.team_review?.letter;
        const facts = letter?.planFact ?? (row.lab_mode === "hint" && letter ? [{
          expectation: packet.change.hypothesis, checks: packet.change.checks.pasha,
          fact: letter.execution, limitations: letter.limitations_ru ?? [],
          classification: "План-факт Паши по переданному пакету; QA входных фактов не является приёмкой владельца",
        }] : []);
        return [{ id: row.key, department: row.lab_mode, at: new Date(row.ended_at).toISOString(),
          releaseId: packet.id, retrospective: report?.team_review?.retrospective === true,
          confirmed: report?.qa_status === "QA: принято" && report?.team_review?.confirmed === true &&
            report?.team_review?.deploymentAssignmentId === packet.id && facts.length > 0,
          facts, source: `protected-call-report:${row.key}` }];
      });
    },
  });
}
