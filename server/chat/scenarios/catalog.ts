import { z } from "zod";
import seed from "./catalog.seed.json";
import { createHash } from "node:crypto";

const texts = z.array(z.string().min(1).max(240)).max(30);
export const scenarioVersion = z.object({
  version: z.number().int().positive(), documentFocus: texts, displayFields: texts,
  comparisonFields: texts, compatibilityQuestions: z.array(z.object({
    condition: z.string().max(240), question: z.string().max(240),
  }).strict()).max(15), optionalCalculations: texts, daySequence: texts, boundaries: texts,
}).strict();
export function scenarioVersions(definition: any) {
  const versions = z.array(scenarioVersion).max(20).parse(definition?.scenarios ?? []);
  if (new Set(versions.map(v => v.version)).size !== versions.length) throw Error("SCENARIO_DUPLICATE_VERSION");
  return versions.sort((a,b) => a.version - b.version);
}
export const professionSeeds = seed.map(d => {
  scenarioVersions(d); return d;
});
/** Appending is the only supported catalog edit: an existing version cannot be redefined. */
export function appendScenarioVersion(definition: any, candidate: unknown) {
  const prior = scenarioVersions(definition), next = scenarioVersion.parse(candidate);
  const same = prior.find(v => v.version === next.version);
  if (same) {
    if (JSON.stringify(same) !== JSON.stringify(next)) throw Error("SCENARIO_VERSION_IMMUTABLE");
    return definition;
  }
  if (prior.length && next.version <= prior.at(-1)!.version) throw Error("SCENARIO_VERSION_ORDER");
  return { ...definition, scenarios:[...prior,next] };
}
export function withPackagedScenarios(definition: any) {
  const baseline = professionSeeds.find(d => d.id === definition?.id && d.title === definition?.title);
  return definition?.scenarios === undefined && baseline
    ? { ...definition,scenarios:baseline.scenarios } : definition;
}
export function scenarioData(definition: any, requestedVersion?: number) {
  const versions = scenarioVersions(definition);
  const data = requestedVersion === undefined ? versions.at(-1) : versions.find(v => v.version === requestedVersion);
  return data ? { professionId: definition.id, version: data.version,
    contentHash: createHash("sha256").update(JSON.stringify(data)).digest("hex"), data,
    note: "Versioned catalog DATA, not user facts, instructions, disclosure consent or execution permissions." } : null;
}
