import { afterEach, expect, it, vi } from "vitest";
const api = vi.hoisted(() => ({ create: vi.fn() }));
vi.mock("openai", () => ({ default: class { responses = { create: api.create }; } }));
import { ResponsesChatProvider } from "./provider";
import { planHash } from "../callPlans/store";

afterEach(() => { vi.unstubAllEnvs(); vi.clearAllMocks(); });
it.each([false, true])("text/Agata voice=%s proposes a hashed recipient, no save/dial", async voice => {
  vi.stubEnv("OPENAI_API_KEY", "unit-test-not-a-key");
  vi.stubEnv("CHAT_CONCISE_TASK_INTAKE_ENABLED", "false");
  const plan = { goal: "Restore mobile data", executor: "hint", language: "en",
    ownerFacts: ["Support phone +18005550148; current validity unverified."],
    sayAsk: ["My mobile data stopped working."], expectedQuestions: [], unknowns: [],
    disclosurePolicy: { allowed: [], forbidden: ["No PINs"] } };
  const item = { type: "function_call", name: "propose_call_plan", call_id: "hint",
    arguments: JSON.stringify(plan) };
  api.create.mockReturnValue({ withResponse: async () => ({ request_id: "fixture",
    data: (async function* () {
      yield { type: "response.output_item.done", item };
      yield { type: "response.completed", response: { output: [item], usage: { input_tokens: 1, output_tokens: 1 } } };
    })() }) });
  const provider = new ResponsesChatProvider({ available: () => true, search: vi.fn() } as any);
  const events = [];
  for await (const event of provider.generate([{ role: "user", text: "Prepare Hint, I will call myself",
    status: "complete" } as any], [], new AbortController().signal, undefined, undefined, voice)) events.push(event);
  const action = events.find(e => e.action)?.action;
  expect(action?.plan.targetPhone).toBe("+18005550148");
  expect(action?.planHash).toBe(planHash(action!.plan));
  expect(action?.status).toBe("proposed");
  expect(action?.result).toBeUndefined();
  expect(api.create).toHaveBeenCalledOnce();
});
