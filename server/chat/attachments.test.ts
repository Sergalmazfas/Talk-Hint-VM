import { describe, it, expect, vi } from "vitest";
import { publicAttachment, uploadAttachment, attachmentBytes, DOCX_MIME } from "./contracts";
import { ChatRepository } from "./repository";

describe("chat message attachments contract", () => {
  it("includes downloadUrl in publicAttachment", () => {
    const out = publicAttachment({
      id: "11111111-1111-1111-1111-111111111111",
      name: "Grace_Reconciliation.xlsx",
      mimeType: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
      size: 133063,
      status: "ready",
      storageKey: "k",
      inputHash: "h",
    });
    expect(out.downloadUrl).toBe("/api/chat-v1/attachments/11111111-1111-1111-1111-111111111111");
    expect(out.name).toBe("Grace_Reconciliation.xlsx");
    expect(out.mimeType).toBe("application/vnd.openxmlformats-officedocument.spreadsheetml.sheet");
  });

  it("accepts DOCX uploads with ZIP header", () => {
    const parsed = uploadAttachment.parse({
      clientRequestId: "22222222-2222-2222-2222-222222222222",
      name: "summary.docx",
      mimeType: DOCX_MIME,
      dataBase64: Buffer.from("PK\x03\x04fake-docx").toString("base64"),
    });
    expect(attachmentBytes(parsed).subarray(0, 2).toString()).toBe("PK");
  });

  it("enriches messages() with attachments (downloadUrl, name, mimeType) for both attachmentIds and exportFiles", async () => {
    const attId = "33333333-3333-3333-3333-333333333333";
    const pool = {
      query: vi.fn(async (sql: string) => {
        if (sql.includes("FROM chat_conversations")) return { rowCount: 1, rows: [{ id: "conv-1" }] };
        if (sql.includes("UPDATE chat_messages")) return { rowCount: 0, rows: [] };
        if (sql.includes("FROM chat_messages")) {
          return {
            rowCount: 2,
            rows: [
              {
                id: "m2", user_id: "u1", conversation_id: "conv-1", sequence: 2,
                client_request_id: "assistant-case:r1", role: "assistant", text: "Готово", status: "complete",
                attachment_ids: [attId], created_at: new Date("2026-12-07T23:30:00Z"),
                usage: {
                  exportFiles: [{
                    id: "job-1", name: "table-export.xlsx",
                    mimeType: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
                    size: 0, status: "ready", downloadUrl: "/api/chat-v1/tables/exports/job-1/download",
                  }],
                },
              },
              {
                id: "m1", user_id: "u1", conversation_id: "conv-1", sequence: 1,
                client_request_id: "r0", role: "user", text: "", status: "complete",
                attachment_ids: [attId], created_at: new Date("2026-12-07T23:29:00Z"),
                usage: {},
              },
            ],
          };
        }
        if (sql.includes("FROM chat_attachments")) {
          return {
            rowCount: 1,
            rows: [{
              id: attId, name: "Grace_Reconciliation.xlsx",
              mime_type: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
              size: 133063, status: "ready",
            }],
          };
        }
        return { rowCount: 0, rows: [] };
      }),
    } as any;
    const repo = new ChatRepository(pool);
    const page = await repo.messages("u1", "conv-1");
    expect(page.messages).toHaveLength(2);
    expect(page.messages[0].attachments).toEqual([{
      id: attId, name: "Grace_Reconciliation.xlsx",
      mimeType: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
      size: 133063, status: "ready", downloadUrl: `/api/chat-v1/attachments/${attId}`,
    }]);
    expect(page.messages[1].attachments).toHaveLength(2);
    expect(page.messages[1].attachments![0].downloadUrl).toBe(`/api/chat-v1/attachments/${attId}`);
    expect(page.messages[1].attachments![1].downloadUrl).toBe("/api/chat-v1/tables/exports/job-1/download");
  });
});
