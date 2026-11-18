import { readFile } from "node:fs/promises";
import { createHash } from "node:crypto";
import { publishedBaseline } from "./baseline";
import { DEFAULT_SWITCHES } from "./candidate";
import { voiceLabProtocol } from "./protocol";
import { summarizeVoiceTurns } from "./metrics";
import { initialContract } from "../chatLab/snapshots";
import { BaselinePreparation } from "./freeze";

export const voiceLabDevOnly = () =>
  process.env.NODE_ENV === "development" && process.env.REPLIT_DEPLOYMENT !== "1";
type SourceReader = (path: string) => Promise<string>;
const sha = (s: string) => createHash("sha256").update(s).digest("hex");
/**
 * This endpoint is intentionally metadata/readiness only. A preparatory page
 * must not silently acquire the authority to create paid calls after a restart,
 * an env flag change, or an old voice/text-lab approval.
 */
export class VoiceLabReadiness {
  constructor(private source: SourceReader = path => readFile(path, "utf8"),
    private preparation = new BaselinePreparation()) {}
  async prepareBaseline() { return this.preparation.prepare(); }
  async status() {
    const sources = await Promise.all(Object.entries(publishedBaseline.sources).map(async ([path, expected]) => {
      try {
        const actual = sha(await this.source(path));
        return { path, expected, actual, matches: actual === expected };
      } catch { return { path, expected, actual: null, matches: false }; }
    }));
    const changed = sources.filter(s => !s.matches);
    const contract = initialContract("agata-text");
    return {
      production: publishedBaseline,
      baseline: {
        ready: false,
        compilation: this.preparation.status(),
        issues: [
          ...(changed.length ? [`Dev differs from the published snapshot in ${changed.length} checked source files.`] : []),
          "Frozen source may be compiled separately; executable A and isolated sandbox bridge are not installed yet. Compilation alone is not a production copy.",
        ],
        sources, sourceSet: "22 checked files, not a complete dependency-closure attestation",
      },
      paidEnabled: false,
      model: voiceLabProtocol.model, voice: voiceLabProtocol.voice,
      variants: [
        { id: "A", label: "Production · зафиксированный источник", switches: {
          firstPhrase: false, simpleReasoning: false, compactInstructions: false, retellTuning: false } },
        { id: "B", label: "Dev · проект ускорения", switches: DEFAULT_SWITCHES },
      ],
      devInitialContract: {
        scope: "Current Dev initial contract with search assumed available; NOT a captured production turn.",
        toolNames: contract.tools.map(t => t.name),
        toolBytes: Buffer.byteLength(JSON.stringify(contract.tools), "utf8"),
        toolCount: contract.tools.length, instructionCharacters: contract.instructions.length,
        instructionsHash: sha(contract.instructions),
      },
      measurement: {
        firstAudible: "not_verified", recording: false,
        ownerSelectedMethod: voiceLabProtocol.measurementDecision.ownerApproved,
        ownerApprovedApproximation: true,
        firstPhysicalWordVerified: false,
        physicalUncertaintyMs: null,
        availableSdkSignals: ["agent_start_talking (technical only)", "output AnalyserNode (received audio estimate)"],
        physicalPlayback: "Not observed. Browser output latency, echo and hardware route are not calibrated.",
      },
      sessions: [],
      blockers: [
        "Нужно установить проверенную исполняемую копию A и изолированный голосовой транспорт.",
        "Нужно проверить конец речи и первый звук в браузере; talking-событие не доказывает воспроизведение.",
        "Минимальный reasoning ниже low для gpt-6-sol документально не подтверждён; подмена модели запрещена.",
        "Платная серия не согласована: нужны оценка, отдельный потолок и явный Start владельца.",
      ],
      changesAppliedToProduction: false,
    };
  }
  async report() {
    return {
      reportVersion: 1, generatedAt: new Date().toISOString(), status: await this.status(),
      protocol: voiceLabProtocol, statistics: summarizeVoiceTurns([]),
      result: "Preparation only. No audible latency samples, no A/B winner, no live sessions.",
      spend: { retellRequests: 0, modelRequests: 0, chargedTests: 0,
        note: "Only read-only build/configuration inspection; not a statement about historical account usage." },
      remaining: ["Frozen executable baseline", "Isolated Retell A/B agents and sandbox ChatService",
        "Live-safe event subscription and per-round instrumentation", "Durable shared and series budget admission",
        "Browser sound measurement preflight", "Owner-approved live paired trials and listening verdict"],
      rollback: "No working chat/voice code changed; remove the Dev-only route and preparation modules.",
    };
  }
}
