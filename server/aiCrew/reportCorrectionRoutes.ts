import type { Express } from "express";
import type { Pool } from "pg";
import { z } from "zod";
import type { StateStore } from "./store";
import { secretaryHash } from "./secretaryReview";
import { correctionCandidate } from "./correctionCandidate";
import { ReportCorrectionService } from "./reportCorrection";
import { productHash } from "./productHash";
import { GmailLabMail } from "../callLab/mail";

const sha = z.string().regex(/^[a-f0-9]{64}$/);
const prepareInput = z.object({ reviewerId: z.string().min(1).max(100),
  candidate: z.unknown().optional() }).strict();
const sendInput = z.object({ candidateHash: sha, confirm: z.literal("send-corrected-report-once") }).strict();
/** Mounted inside the existing admin auth + origin boundary. No activation,
 * worker, automatic send, new model call, original-report or ledger mutation. */
export function registerReportCorrectionRoutes(app: Express, o: {
  owner: string; environment: () => string; store: () => StateStore; pool: () => Pool | null;
  protect: any; mail?: () => GmailLabMail;
}) {
  const base = "/api/admin/ai-crew/report-corrections/:key";
  const run = (action: "status" | "prepare" | "review" | "send" | "reconcile") =>
    async (req: any, res: any) => {
      res.set("Cache-Control", "no-store");
      const actor = String(req.user?.id ?? "");
      if (!actor || action !== "review" && actor !== o.owner)
        return res.status(403).json({ error: "CORRECTION_OWNER_REQUIRED" });
      if (!sha.safeParse(req.params.key).success) return res.status(404).json({ error: "Not found" });
      const db = o.pool();
      if (!db) return res.status(503).json({ error: "DATABASE_UNAVAILABLE" });
      const scope = { ownerId: o.owner, environment: o.environment(), reportKey: req.params.key };
      const service = new ReportCorrectionService(o.store(), scope);
      try {
        if (action === "status") return res.json(await service.status());
        if (action === "review") return res.json(await service.review(actor, req.body));
        if (action === "prepare") {
          const input = prepareInput.parse(req.body);
          const row = (await db.query(`SELECT j.report,j.call_sid FROM call_lab_jobs j
            JOIN calls c ON c.call_sid=j.call_sid AND c.user_id=j.owner_id
            WHERE j.key=$1 AND j.owner_id=$2 AND j.environment=$3
              AND j.report IS NOT NULL AND c.ended_at IS NOT NULL`,
          [scope.reportKey, scope.ownerId, scope.environment])).rows[0];
          if (!row || row.report.mode !== "secretary") throw Error("CORRECTION_SOURCE_NOT_FOUND");
          const s = await o.store().read(), ref = secretaryHash([scope.ownerId, row.call_sid]);
          const task = s.tasks.find(t => t.secretaryReview?.callRef === ref &&
            t.secretaryReview.ownerId === scope.ownerId);
          const p = task?.secretaryReview;
          if (!p || !task) throw Error("CORRECTION_CREW_SOURCE_NOT_FOUND");
          const read = (id?: string) => JSON.parse(s.documents.find(d => d.id === id &&
            d.taskId === task.id)?.text ?? "null");
          const draft = correctionCandidate(p.evidence, {
            author: read(p.authorId), review: read(p.reviewId), summary: read(p.summaryId),
          });
          return res.json(await service.prepare(actor, { reviewerId: input.reviewerId,
            callSid: row.call_sid, original: row.report, evidence: p.evidence,
            candidate: input.candidate ?? draft.candidate }));
        }
        const r = await service.status();
        const binding = (await db.query(`SELECT recipient,connection_id FROM call_lab_controls
          WHERE key=$1 AND environment=$2 AND owner_id=$3 AND enabled=true`,
        [`${scope.environment}:${scope.ownerId}`, scope.environment, scope.ownerId])).rows[0];
        if (!binding) throw Error("CORRECTION_MAIL_NOT_AUTHORIZED");
        const allowed = async () => {
          const s = await o.store().read();
          const original = (await db.query(`SELECT j.report FROM call_lab_jobs j
            JOIN call_lab_controls ctl ON ctl.owner_id=j.owner_id AND ctl.environment=j.environment
              AND ctl.key=$4 AND ctl.enabled=true AND ctl.recipient=$5 AND ctl.connection_id=$6
            WHERE j.key=$1 AND j.owner_id=$2 AND j.environment=$3`,
          [scope.reportKey, scope.ownerId, scope.environment, `${scope.environment}:${scope.ownerId}`,
            binding.recipient, binding.connection_id])).rows[0]?.report;
          const c = s.deploymentCycle;
          return !!original && productHash(original) === r.originalHash && s.control.enabled &&
            s.secretarySettings?.ownerId === scope.ownerId && s.secretarySettings.enabled &&
            c?.ownerId === scope.ownerId && c.enabled && c.product?.permissions.mail === true;
        };
        const mail = o.mail?.() ?? new GmailLabMail();
        if (!await allowed()) throw Error("CORRECTION_MAIL_NOT_AUTHORIZED");
        const confirm = async (id: string, gmail: string) => !!await mail.sent(binding, id, gmail);
        if (action === "reconcile") return res.json(await service.reconcile(confirm));
        const input = sendInput.parse(req.body);
        return res.json(await service.deliver(actor, input.candidateHash, {
          send: (id, letter) => mail.sendNotice(binding, id, letter.subject, letter.body, allowed), confirm,
        }));
      } catch (error) {
        const message = error instanceof Error ? error.message : "";
        const code = /^(CORRECTION_[A-Z_]+|INDEPENDENT_REVIEWER_REQUIRED)/.exec(message)?.[0] ??
          (error instanceof z.ZodError ? "CORRECTION_INPUT_INVALID" : "CORRECTION_UNAVAILABLE");
        return res.status(code.includes("REQUIRED") ? 403 : 409).json({ error: code });
      }
    };
  app.get(base, run("status"));
  for (const action of ["prepare", "review", "send", "reconcile"] as const)
    app.post(`${base}/${action}`, o.protect, run(action));
}
