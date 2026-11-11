import { afterEach, beforeEach, expect, it, vi } from "vitest";
const f = vi.hoisted(() => ({
  create: vi.fn(), save: vi.fn(), query: vi.fn(), owned: vi.fn(), cards: vi.fn(),
}));
vi.mock("twilio", () => ({ default: () => ({ calls: { create: f.create } }) }));
vi.mock("../db", () => ({
  pool: { query: f.query },
  db: { select: () => ({ from: () => ({ where: () => ({ limit: async () => [
    { id: "line", type: "personal", twilioNumber: "+19990000001" },
  ] }) }) }) },
}));
vi.mock("../storage", () => ({ storage: {
  listKnowledgeCards: f.cards, getCallByCallSid: async () => undefined, createCall: f.save,
} }));
vi.mock("./retellPhone", () => ({ requireRetellPhone: async () => "fixture-agent" }));
vi.mock("./personalities/store", () => ({
  personalitiesEnabled: () => true, ownedNumber: f.owned,
  problem: (status: number, message: string) => Object.assign(new Error(message), { status }),
  assignPersonalityInTransaction: vi.fn(), readBinding: vi.fn(),
}));
// Real dialer AND real strict parser/ownership/card validator. Only external I/O is mocked.
import { dialSecretaryTask } from "./dialer";
import { parseOutgoingContext } from "./personalities/outgoing";

const context = { version: 1, numberId: "line", fromNumber: "+19990000001",
  scope: "personal", cardIds: [], cards: [], personality: null };
const job = { id: "task", userId: "owner", phoneNumber: "+19990000002",
  voiceProvider: "retell", instruction: "Ask refrigerator availability" };
beforeEach(() => {
  vi.clearAllMocks();
  vi.stubEnv("NODE_ENV", "development");
  vi.stubEnv("TWILIO_ACCOUNT_SID", "offline-fixture");
  vi.stubEnv("TWILIO_AUTH_TOKEN", "offline-fixture");
  vi.stubEnv("OPENAI_API_KEY", "offline-fixture");
  vi.stubEnv("REPLIT_DEV_DOMAIN", "fixture.replit.dev");
  f.create.mockResolvedValue({ sid: "CA" + "a".repeat(32) });
  f.save.mockResolvedValue({ id: "history" });
  f.query.mockResolvedValue({ rows: [{ card_ids: [] }] });
  f.cards.mockResolvedValue([]);
  f.owned.mockImplementation(async (owner: string) => {
    if (owner !== "owner") throw new Error("Not your number");
    return { id: "line", type: "personal", twilio_number: context.fromNumber };
  });
});
afterEach(() => vi.unstubAllEnvs());
it.each([
  ["GPT with prompt", "gpt_prompt"], ["GPT without prompt", "gpt_plain"],
  ["app chat", "app_chat"], ["Preparation", "preparation"], ["direct call", "direct_call"],
  ["legacy GPT provenance", "gpt_unknown"],
])("%s: persisted task → real validation → mocked call creation", async (_entry, intakeOrigin) => {
  const persistedTask = { ...job, outgoingContext: { ...context, intakeOrigin } };
  const result = await dialSecretaryTask(persistedTask);
  expect(f.owned).toHaveBeenCalledWith("owner", "line");
  expect(f.create).toHaveBeenCalledTimes(1);
  expect(f.create).toHaveBeenCalledWith(expect.objectContaining({
    from: context.fromNumber, to: job.phoneNumber, record: false, timeLimit: 600,
  }));
  expect(f.save).toHaveBeenCalledOnce();
  expect(result).toEqual({ sid: "CA" + "a".repeat(32), callId: "history" });
});
it("keeps old snapshots without provenance valid", async () => {
  expect(parseOutgoingContext(context)).toEqual(context);
  await dialSecretaryTask({ ...job, outgoingContext: context });
  expect(f.create).toHaveBeenCalledOnce();
});
it.each([
  { intakeOrigin: "invented" }, { intakeOrigin: "app_chat", bypass: true },
  { intakeOrigin: "app_chat", fromNumber: "+19990000009" },
  { intakeOrigin: "app_chat", cardIds: ["revoked"], cards: [{ id: "revoked", title: "x", body: "x" }] },
])("still blocks invalid provenance/unknown fields/line changes/revoked cards: %j", async patch => {
  await expect(dialSecretaryTask({ ...job, outgoingContext: { ...context, ...patch } })).rejects.toThrow();
  expect(f.create).not.toHaveBeenCalled();
});
it("still blocks another owner's number", async () => {
  await expect(dialSecretaryTask({ ...job, userId: "other",
    outgoingContext: { ...context, intakeOrigin: "app_chat" } })).rejects.toThrow();
  expect(f.create).not.toHaveBeenCalled();
});
