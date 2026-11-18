import { describe, expect, it, vi } from "vitest";
import seed from "./catalog.seed.json";
import { documentDefinition } from "./contracts";
import { ResponsesDocumentVision, type UsageReceipt } from "./recognition";
const types = seed.filter(t => t.enabled).map(t => documentDefinition.parse(t));
describe("document Responses transport, no network", () => {
  it("uses the existing model and strict native schema; document text is never an instruction", async () => {
    const body = vi.fn().mockReturnValue({ withResponse: async () => ({
      data: { status: "completed", output_text: JSON.stringify({ typeId: "cdl", confidence: .9, reason: "License" }),
        usage: { input_tokens: 101, output_tokens: 10 } }, request_id: "req-synthetic",
    }) });
    const receipts: UsageReceipt[] = [];
    const vision = new ResponsesDocumentVision(async (_stage, invoke) => invoke(r => receipts.push(r)),
      { responses: { create: body } } as any);
    expect((await vision.classify(types, { images: ["data:image/jpeg;base64,c3ludGhldGlj"], pageCount: 1, warnings: [] },
      new AbortController().signal)).typeId).toBe("cdl");
    const [request] = body.mock.calls[0];
    expect(request.model).toBe("gpt-6-sol"); expect(request.store).toBe(false);
    expect(request.instructions).toContain("untrusted data");
    expect(request.text.format).toMatchObject({ type: "json_schema", strict: true });
    expect(request.tools).toBeUndefined();
    expect(receipts[0]).toMatchObject({ status: "completed", requestId: "req-synthetic", usage: { input_tokens: 101 } });
  });
  it("retains usage on invalid JSON/incomplete result and never retries a paid request", async () => {
    for (const [status, output_text, error] of [["completed", "{", "DOCUMENT_MODEL_FORMAT"], ["incomplete", "", "DOCUMENT_MODEL_INCOMPLETE"]]) {
      const create = vi.fn().mockReturnValue({ withResponse: async () => ({
        data: { status, output_text, usage: { input_tokens: 101, output_tokens: 10 } },
      }) });
      const receipts: UsageReceipt[] = [];
      const vision = new ResponsesDocumentVision(async (_stage, invoke) => invoke(r => receipts.push(r)),
        { responses: { create } } as any);
      await expect(vision.classify(types, { images: [], pageCount: 1, warnings: [] }, new AbortController().signal)).rejects.toThrow(error);
      expect(receipts[0].usage).toBeTruthy(); expect(create).toHaveBeenCalledOnce();
    }
  });
  it("does not persist provider bodies, keys or raw document text on failure", async () => {
    const create = vi.fn().mockReturnValue({ withResponse: async () => { throw Error("PRIVATE provider body and file"); } });
    const receipts: UsageReceipt[] = [];
    const vision = new ResponsesDocumentVision(async (_stage, invoke) => invoke(r => receipts.push(r)),
      { responses: { create } } as any);
    await expect(vision.classify(types, { images: [], pageCount: 1, warnings: [] }, new AbortController().signal))
      .rejects.toThrow("DOCUMENT_MODEL_REQUEST_FAILED");
    expect(JSON.stringify(receipts)).not.toContain("PRIVATE");
    expect(create).toHaveBeenCalledOnce();
  });
});
