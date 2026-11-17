import { describe, expect, it, vi } from "vitest";
import { randomUUID } from "node:crypto";
import { isPlanAcknowledgement, planAcknowledgementReply } from "./planAcknowledgement";
import { ChatService } from "./service";
import { sendMessage } from "./contracts";

describe("card acknowledgement is not approval or a changed plan", () => {
  it.each(["Да", " да! ", "YES.", "Sí", "si", "ОК", "Okay", "понятно", "Хорошо", "vale", "так", "иә"])(
    "recognizes only a neutral acknowledgement: %s", text => expect(isPlanAcknowledgement(text)).toBe(true));
  it.each(["да, но завтра", "yes, change the number", "нет", "позвони", "yes, call", "звони",
    "sí, pero a las cinco", "номер +14176262630", "да цена 189", ""])(
    "never hides new facts or an instruction: %s", text => expect(isPlanAcknowledgement(text)).toBe(false));
  it("returns button guidance for both executors and preserves all supported UI languages", () => {
    for (const language of ["ru", "en", "es", "uk", "kk"]) {
      expect(planAcknowledgementReply(language, "secretary", false)).toContain("Start");
      expect(planAcknowledgementReply(language, "secretary", true)).toContain("Start");
      expect(planAcknowledgementReply(language, "hint", false)).toContain("Hint");
      expect(planAcknowledgementReply(language, "hint", true)).toContain("Hint");
    }
  });
  it("a stored acknowledgement never starts model generation, tools, or a budget reservation", async () => {
    const reply = { id: "ack-reply", status: "complete" };
    const repo: any = { accept: vi.fn(async () => ({ created: true, message: { id: "ack" }, reply })), claim: vi.fn() };
    const provider: any = { available: () => true, generate: vi.fn() };
    const meter: any = { reserve: vi.fn(), settle: vi.fn() };
    const svc = new ChatService(repo, provider, {} as any);
    const result = await svc.send("owner", "conversation", sendMessage.parse({
      clientRequestId: randomUUID(), text: "Да", mode: "voice",
    }), false, true, meter);
    expect(result.reply).toBe(reply);
    expect(repo.claim).not.toHaveBeenCalled();
    expect(provider.generate).not.toHaveBeenCalled();
    expect(meter.reserve).not.toHaveBeenCalled();
  });
});
