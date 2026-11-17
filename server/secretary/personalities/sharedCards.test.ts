import { describe, it, expect, vi } from "vitest";
const fixture = vi.hoisted(() => ({
  query: vi.fn(async () => ({ rows: [{ card_ids: ["shared"] }] })),
  cards: [
    { id: "personal", userId: "owner", profileScope: "personal", title: "Personal", body: "Personal facts" },
    { id: "work", userId: "owner", profileScope: "work", title: "Work", body: "Work facts" },
    { id: "shared", userId: "owner", profileScope: "shared", title: "Shared", body: "Shared facts" },
    { id: "foreign", userId: "foreign-owner", profileScope: "shared", title: "Foreign", body: "FOREIGN_PRIVATE" },
  ],
}));
vi.mock("../../db", () => ({ pool: { query: fixture.query } }));
vi.mock("../../storage", () => ({ storage: { listKnowledgeCards: async () => fixture.cards } }));
vi.mock("../tasks", () => ({ validateSecretaryInstruction: () => true }));
vi.mock("./store", () => ({
  personalitiesEnabled: () => true,
  ownedNumber: async (_user: string, number: string) => ({ id: number, type: number, twilio_number: "+15555550100" }),
  readBinding: async () => null, assignPersonalityInTransaction: vi.fn(),
  problem: (status: number, message: string) => Object.assign(Error(message), { status }),
}));
import { outgoingSettings, prepareOutgoingContext } from "./outgoing";
describe("explicit shared cards for selected Secretary line, no dialer", () => {
  it.each(["personal", "work"])("offers only this profile plus own shared for %s", async scope => {
    const s = await outgoingSettings("owner", scope);
    expect(s.cards.map(c => c.id)).toEqual([scope, "shared"]);
    expect(JSON.stringify(s)).not.toContain("FOREIGN_PRIVATE");
  });
  it("includes shared only after explicit selection, not all available cards", async () => {
    const context = await prepareOutgoingContext("owner", "work", "retell");
    expect(context?.cardIds).toEqual(["shared"]);
    expect(context?.cards.map(c => c.id)).toEqual(["shared"]);
  });
  it("keeps the legacy no-line path exactly unchanged", async () => {
    expect(await prepareOutgoingContext("owner", undefined, "retell")).toBeUndefined();
  });
});
