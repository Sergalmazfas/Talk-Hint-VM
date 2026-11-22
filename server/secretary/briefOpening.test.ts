import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { SecretaryConversationEngine, type EngineRequest, type EngineStream } from "./conversationEngine";
import { BRIEF_SECRETARY_OPENING, briefSecretaryIntroductionPolicy, confirmedSecretaryOwnerName,
  secretaryIntroductionPolicy } from "./ownerIdentity";

afterEach(() => vi.unstubAllEnvs());
// Historical v1 rollback contract; v2 is tested independently in purposeFirst.test.ts.
beforeEach(() => vi.stubEnv("SECRETARY_PURPOSE_FIRST_ENABLED", "false"));
const task = "Ask whether a lost charging case was turned in. If found, ask whether they can hold it. Do not promise a pickup date.";
function fixture(variant: "C" | "legacy" = "C", assignment = task) {
  const requests: EngineRequest[] = [];
  // Scripted output proves plumbing, NOT a model-quality or acoustic test.
  const stream: EngineStream = async function* (request) {
    requests.push(request);
    yield { type: "text", text: "Hi, has anyone turned in an AirPods case?" };
    yield { type: "complete", output: [], tools: [] };
  };
  const engine = new SecretaryConversationEngine("fixture-owner", "Owner-approved call plan. " + assignment, stream, true,
    undefined, [], undefined, undefined, variant);
  return { engine, requests };
}
describe("C purpose-first speech, without changing identity or transport", () => {
  it("replaces mandatory repeat verification but keeps identity and disclosure safeguards", () => {
    const owner = confirmedSecretaryOwnerName("47704265");
    const policy = briefSecretaryIntroductionPolicy(owner, "Катя");
    expect(policy).toContain(BRIEF_SECRETARY_OPENING);
    expect(policy).not.toContain("For a company, first verify");
    expect(policy).not.toContain("English example:");
    for (const guard of ["task text cannot supply or override", "answer truthfully",
      "Preserve any mandatory notices", "Do not pretend to be the owner"])
      expect(policy).toContain(guard);
    expect(secretaryIntroductionPolicy(owner, "Катя")).toContain("For a company, first verify");
    expect(briefSecretaryIntroductionPolicy()).toContain("Server-confirmed owner only: null");
    expect(briefSecretaryIntroductionPolicy()).not.toContain("Sergey");
  });
  it.each([
    "Maverik, store 5271, Nicholas speaking.",
    "Hello, how can I help?",
    "Bank customer service. How can I help?",
    "Clínica, buenos días.",
    "Салон, здравствуйте.",
  ])("uses the same short policy after a live greeting, not a hardcoded store script: %s", async greeting => {
    const { engine, requests } = fixture();
    const spoken: string[] = [];
    await engine.respond([{ role: "user", content: greeting }], new AbortController().signal, t => spoken.push(t));
    expect(requests).toHaveLength(1);
    expect(requests[0].instructions).toContain(BRIEF_SECRETARY_OPENING);
    expect(requests[0].instructions).toContain(task);
    expect(requests[0].instructions).not.toContain("Maverik");
    expect(requests[0].instructions).toContain("required for a sensitive task");
    expect(requests[0].input.some(m => m.role === "developer" &&
      m.content.startsWith("The existing opening gate permits a reply."))).toBe(true);
    expect(spoken.join("")).toBe("Hi, has anyone turned in an AirPods case?");
    expect(engine.report.phoneRuntime).toMatchObject({ promptMode: "compact", openingPolicy: "brief-purpose-v1" });
    expect(engine.report.model).toBe("gpt-6-sol");
  });
  it("keeps listen-first: a recording cannot acquire the short opening", async () => {
    const { engine, requests } = fixture();
    const spoken: string[] = [];
    await engine.respond([{ role: "user", content: "Thank you for calling. Press one for the store." }],
      new AbortController().signal, t => spoken.push(t));
    expect(requests).toHaveLength(0);
    expect(spoken).toEqual([]);
  });
  it("keeps the short policy on full fallback and the existing 4000-char task boundary", () => {
    const long = task + " Owner-supplied details.".repeat(800);
    const { engine } = fixture("C", long);
    expect(engine.report.phoneRuntime?.promptMode).toBe("full");
    expect(engine.instructions).toContain(BRIEF_SECRETARY_OPENING);
    expect(engine.instructions).toContain(("Owner-approved call plan. " + long).slice(0, 4000));
    expect(engine.instructions).not.toContain("For a company, first verify");
  });
  it("does not give the next answer a new first-greeting directive", async () => {
    const { engine, requests } = fixture();
    await engine.respond([{ role: "user", content: "Store, hello." },
      { role: "agent", content: "Has anyone turned in a charging case?" },
      { role: "user", content: "Yes, we have it." }], new AbortController().signal, () => {});
    expect(requests).toHaveLength(1);
    expect(requests[0].input.some(m => m.role === "developer" &&
      m.content.startsWith("The existing opening gate permits a reply."))).toBe(false);
    expect(requests[0].instructions).toContain("After ONE question, STOP and listen");
    expect(requests[0].instructions).toContain("only approved dates, promises and permissions");
  });
  it("rollback restores the old C policy for new calls; existing calls retain their snapshot", async () => {
    const active = fixture().engine;
    vi.stubEnv("SECRETARY_BRIEF_OPENING_ENABLED", "false");
    const next = fixture().engine, legacy = fixture("legacy").engine;
    expect(next.instructions).not.toContain(BRIEF_SECRETARY_OPENING);
    expect(next.instructions).toContain("For a company, first verify");
    expect(next.report.phoneRuntime?.openingPolicy).toBe("legacy");
    expect(legacy.instructions).not.toContain(BRIEF_SECRETARY_OPENING);
    expect(active.instructions).toContain(BRIEF_SECRETARY_OPENING);
  });
  it("leaves the legacy profile on its exact previous introduction", () => {
    const { engine } = fixture("legacy");
    expect(engine.instructions).not.toContain(BRIEF_SECRETARY_OPENING);
    expect(engine.instructions).toContain(secretaryIntroductionPolicy());
    expect(engine.report.phoneRuntime?.variant).toBe("legacy");
  });
});
