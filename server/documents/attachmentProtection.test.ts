import { describe, expect, it, vi } from "vitest";
import { randomUUID } from "node:crypto";
import { ChatService } from "../chat/service";
describe("forgotten document original cannot be resurrected through old attachment routes", () => {
  it.each(["document_hidden", "document_deleting", "document_deleted"])("rejects an idempotent upload retry in %s", async status => {
    const objects = { list: vi.fn(async () => ({ ok: true })), uploadFromBytes: vi.fn() };
    const repo = { attachmentIntent: vi.fn(async () => ({ created: false,
      attachment: { id: randomUUID(), status, storageKey: "synthetic" } })) };
    const service = new ChatService(repo as any, {} as any, objects as any);
    await expect(service.upload("synthetic-owner", { clientRequestId: randomUUID(), name: "test.txt",
      mimeType: "text/plain", dataBase64: Buffer.from("synthetic").toString("base64") }))
      .rejects.toThrow("DOCUMENT_FILE_UNAVAILABLE");
    expect(objects.uploadFromBytes).not.toHaveBeenCalled();
  });
  it("rechecks visibility after storage fetch, before returning the bytes", async () => {
    const repo = { attachment: vi.fn().mockResolvedValueOnce({ status: "ready", storageKey: "synthetic" })
      .mockResolvedValueOnce({ status: "document_hidden" }) };
    const objects = { downloadAsBytes: vi.fn(async () => ({ ok: true, value: [Buffer.from("synthetic")] })) };
    const service = new ChatService(repo as any, {} as any, objects as any);
    await expect(service.download("synthetic-owner", randomUUID())).rejects.toThrow("ATTACHMENT_NOT_READY");
  });
});
