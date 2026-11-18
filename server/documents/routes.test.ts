import { describe, expect, it, vi } from "vitest";
import express from "express";
import request from "supertest";
import { randomUUID } from "node:crypto";
import { chatRouter } from "../chat/routes";
const conversation = randomUUID(), doc = randomUUID(), attachment = randomUUID();
function fixture() {
  const documents = { list: vi.fn(async () => ({ documents: [], types: [] })),
    read: vi.fn(async () => ({ document: { id: doc } })), select: vi.fn(async () => ({})),
    control: vi.fn(async () => ({})), rollback: vi.fn(async () => ({})), renewProposal: vi.fn(async () => ({})) };
  const startDocuments = vi.fn(async () => ({ created: true }));
  const app = express(); app.use(express.json());
  app.use("/api/chat-v1", chatRouter((req, _res, next) => { (req as any).user = { id: "own-authenticated-user" }; next(); },
    async () => ({ documents, startDocuments }) as any));
  return { app, documents, startDocuments };
}
describe("document routes use chat authentication, origin policy and explicit native intent", () => {
  it("rejects cross-site/cookie writes and unknown fields, no providers", async () => {
    const f = fixture(), path = `/api/chat-v1/conversations/${conversation}/documents`;
    expect((await request(f.app).post(path).send({ clientRequestId: randomUUID(), attachmentIds: [attachment] })).status).toBe(403);
    expect((await request(f.app).post(path).set("Authorization", "Bearer synthetic").send({
      clientRequestId: randomUUID(), attachmentIds: [attachment], userId: "other",
    })).status).toBe(400);
    expect(f.startDocuments).not.toHaveBeenCalled();
  });
  it("starts only owned batch endpoint, not Save/confirm/phone endpoints", async () => {
    const f = fixture();
    expect((await request(f.app).post(`/api/chat-v1/conversations/${conversation}/documents`)
      .set("Authorization", "Bearer synthetic").send({ clientRequestId: randomUUID(), attachmentIds: [attachment] })).status).toBe(202);
    expect(f.startDocuments.mock.calls[0].slice(0, 2)).toEqual(["own-authenticated-user", conversation]);
    expect(f.documents.control).not.toHaveBeenCalled();
  });
  it("manual type has explicit owned read before asynchronous extraction", async () => {
    const f = fixture();
    expect((await request(f.app).post(`/api/chat-v1/conversations/${conversation}/documents/${doc}/type`)
      .set("Authorization", "Bearer synthetic").send({ typeId: "cdl" })).status).toBe(202);
    expect(f.documents.read).toHaveBeenCalledWith("own-authenticated-user", conversation, doc);
    expect(f.documents.select).toHaveBeenCalledOnce();
  });
  it("native document controls cannot carry a user, model, storage key or call instruction", async () => {
    const f = fixture(), path = `/api/chat-v1/conversations/${conversation}/documents/${doc}/control`;
    expect((await request(f.app).post(path).set("Authorization", "Bearer synthetic")
      .send({ operation: "forget", storageKey: "someone-else" })).status).toBe(400);
    expect(f.documents.control).not.toHaveBeenCalled();
    expect((await request(f.app).post(path).set("Authorization", "Bearer synthetic").send({ operation: "forget" })).status).toBe(200);
    expect(f.documents.control).toHaveBeenCalledWith("own-authenticated-user", conversation, doc, "forget");
  });
});
