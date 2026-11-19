import { randomUUID } from "node:crypto";
import { EventEmitter } from "node:events";
import type { Message } from "../chat/contracts";
import { Sandbox } from "../chatLab/sandbox";
import { initialContract } from "../chatLab/snapshots";
import { labCaseInput } from "../../shared/chatLab";
import { labError } from "./ledger";
import { modelScope } from "./modelTransport";

/** The real frozen ChatService owns generation/validation/readbacks/cancellation.
 * Only its repository and external actions are substituted. All test text and
 * tool results are ephemeral; no real profile/table/calendar/plan is written.
 */
export class LabConversation {
  readonly messagesById = new Map<string, Message>();
  private requests = new Map<string, { message: Message; reply: Message }>();
  private change = new EventEmitter();
  private sequence = 0;
  readonly sandbox = new Sandbox(labCaseInput.parse({
    name: "Agata live A/B, synthetic empty context", version: 1, scope: "synthetic", status: "ready",
    source: "Owner supplies facts in this live scene; no private corpus was imported.",
    profile: {}, profession: {}, sources: [], attachments: [], places: [],
    steps: [{ user: "Prepare a GAF loading task without a real call", expected: {} }],
  }), initialContract("agata-text").tools);
  constructor(private user: string, private conversation: string, private ErrorType: any) {}
  private own(user: string, conversation = this.conversation) {
    if (user !== this.user || conversation !== this.conversation) throw new this.ErrorType("NOT_FOUND", 404);
  }
  async accept(user: string, conversation: string, input: any, available: boolean) {
    this.own(user, conversation);
    const previous = this.requests.get(input.clientRequestId);
    if (previous) return { ...structuredClone(previous), created: false };
    if (!available) throw new this.ErrorType("MODEL_UNAVAILABLE", 503);
    if (Array.from(this.messagesById.values()).some(m => ["queued", "generating"].includes(m.status)))
      throw new this.ErrorType("CHAT_BUSY", 409);
    if (this.requests.size >= 1000) throw new this.ErrorType("AGATA_LAB_TURN_LIMIT", 429);
    const make = (role: string, text: string, status: string): Message => ({
      id: randomUUID(), userId: user, conversationId: conversation, sequence: ++this.sequence,
      clientRequestId: input.clientRequestId, role, text, status, attachmentIds: [], createdAt: new Date().toISOString(),
    });
    const message = make("user", input.text, "complete"), reply = make("assistant", "", "queued");
    this.messagesById.set(message.id, message); this.messagesById.set(reply.id, reply);
    this.requests.set(input.clientRequestId, { message, reply });
    return { message: structuredClone(message), reply: structuredClone(reply), created: true };
  }
  async claim(user: string, id: string) {
    this.own(user); const row = this.messagesById.get(id);
    if (!row || row.status !== "queued") return false;
    row.status = "generating"; return true;
  }
  async messages(user: string, conversation: string) {
    this.own(user, conversation); return { messages: structuredClone(Array.from(this.messagesById.values())) };
  }
  async one(user: string, conversation: string, id: string) {
    this.own(user, conversation); const row = this.messagesById.get(id);
    if (!row) throw new this.ErrorType("NOT_FOUND", 404);
    return structuredClone(row);
  }
  async save(user: string, id: string, text: string, status: string, error: string | null, evidence: any = {}) {
    this.own(user); const row = this.messagesById.get(id);
    if (!row) throw new this.ErrorType("NOT_FOUND", 404);
    Object.assign(row, { text, status, errorCode: error, ...structuredClone(evidence) });
    this.change.emit(id);
    return structuredClone(row);
  }
  async supersedeAgataTurn(user: string, conversation: string, message: string, reply: string) {
    this.own(user, conversation);
    for (const id of [message, reply]) {
      const row = this.messagesById.get(id);
      if (row) row.status = "superseded";
    }
    this.change.emit(reply);
  }
  waitForChange(id: string) {
    return new Promise<void>(resolve => {
      const done = () => { clearTimeout(timer); this.change.removeListener(id, done); resolve(); };
      const timer = setTimeout(done, 80); this.change.once(id, done);
    });
  }
  async professionCard() { return undefined; }
  async professionScenario() { return undefined; }
  personalHistory(user: string, conversation: string) {
    this.own(user, conversation);
    return { read: async (name: string, args: unknown, signal: AbortSignal) => {
      signal.throwIfAborted();
      const scope = modelScope.getStore();
      if (!scope) labError("AGATA_LAB_MODEL_SCOPE_REQUIRED", 403);
      return this.sandbox.call({ id: randomUUID(), name, args: args as any }, scope.text).result;
    } };
  }
  places() {
    return { available: () => true, search: async (_args: unknown, _context: unknown, signal: AbortSignal) => {
      signal.throwIfAborted();
      return { places: [], source: "Recorded sandbox only; no place source supplied. Ask for verified address/number; never invent." };
    } };
  }
  dispose() { this.change.removeAllListeners(); this.messagesById.clear(); this.requests.clear(); }
}
