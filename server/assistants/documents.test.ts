import { describe, it, expect, vi } from "vitest";
import { randomUUID } from "node:crypto";
import ExcelJS from "exceljs";
import sharp from "sharp";
import { ConversationDocuments, documentReadQuote, ownerReadingRequest } from "./documents";
import { validRoundQuote, quoteModelRound } from "../chat/roundMeter";
import { validateExtraction } from "../documents/recognition";
import { XLSX_MIME } from "../tables/contracts";
import { documentVoiceSummary } from "./tableVoiceSummary";
import { hasVoicedPcm } from "../../scripts/assistants-step3-fixture";

const png = () => sharp({ create: { width: 40, height: 40, channels: 3, background: "white" } }).png().toBuffer();
function setup() {
  const id = randomUUID(), task: any = { user: "owner", conversation: "chat", text: "Прочитай confirmation", id: "case" };
  let visible = true;
  const attachment: any = { id, name: "confirmation.png", status: "ready", mimeType: "image/png", storageKey: "PRIVATE_STORAGE_KEY" };
  const files: any = { repo: { messages: vi.fn(async () => ({ messages: [
    { attachmentIds: [id], sequence: 1, role: "user" },
  ] })), attachment: vi.fn(async () => ({ ...attachment, status: visible ? "ready" : "document_hidden" })) },
  download: vi.fn(async () => ({ attachment, bytes: await png() })) };
  const api: any = { responses: { create: vi.fn() } };
  const meter = { reserve: vi.fn(async () => "round"), settle: vi.fn(async () => {}) };
  const calls: any[] = [];
  const vision = (attempt: any): any => ({ classify: vi.fn(() => { throw Error("UNEXPECTED_PAID_CLASSIFY"); }),
    extract: async (type: any, media: any, signal: any, sourceText: any) => {
      calls.push({ type, media, sourceText });
      await attempt("extraction", async (receipt: any) => { receipt({ status: "completed", usage: { input_tokens: 10, output_tokens: 10 } }); });
      return validateExtraction(type, { fields: {
        summary: { value: "Pickup 0008172", page: 1, confidence: .99, evidence: "Pickup 0008172" },
        number: { value: "0008172", page: 1, confidence: .99, evidence: "Pickup 0008172" },
      }, warnings: [] }, media.pageCount);
    } });
  return { id, task, attachment, files, api, meter, calls, vision, hide: () => { visible = false; },
    reader: new ConversationDocuments(files, api, vision), signal: new AbortController().signal };
}
describe("read-only conversation documents helper", () => {
  it("lab sequencing distinguishes continuous silent packets from actual voiced PCM", () => {
    expect(hasVoicedPcm(Buffer.alloc(960))).toBe(false);
    const voiced = Buffer.alloc(960);
    for (let i = 0; i < 480; i++) voiced.writeInt16LE(Math.round(1000 * Math.sin(i / 8)), i * 2);
    expect(hasVoicedPcm(voiced)).toBe(true);
  });
  it("never uses an earlier answer as OCR evidence for a newer file", () => {
    expect(ownerReadingRequest(JSON.stringify([{ role: "assistant", text: "Pickup 0008172" },
      { role: "user", text: "Прочитай новое фото" }]))).toBe("Прочитай новое фото");
    expect(() => ownerReadingRequest("[truncated context")).toThrow("DOCUMENT_REQUEST_CONTEXT_INVALID");
  });
  it("keeps an interrupted request's filename without an intervening assistant's old facts", () => {
    const request = ownerReadingRequest(JSON.stringify([{ role: "user", text: "Теперь confirmation Excel" },
      { role: "assistant", text: "Pickup 0008172" }, { role: "user", text: ": адрес и ставка" }]));
    expect(request).toContain("confirmation Excel"); expect(request).toContain("адрес и ставка");
    expect(request).not.toContain("0008172");
  });
  it("keeps evidence in chat and warns voice not to reuse a number missing in the new file", () => {
    const voice = documentVoiceSummary("Номер: не установлено [проверь]\nГлавное: Адрес A; $10 (стр./лист 1); источник: «RAW QUOTE»\nАдреса: A");
    expect(voice).toContain("Адрес A; $10"); expect(voice).not.toContain("RAW QUOTE");
    expect(voice).toContain("Не подставляй из памяти");
  });
  it("preserves codes and uses existing bounded photo preparation/extraction with actual usage", async () => {
    const f = setup(), r = await f.reader.run(f.task, f.meter, f.signal);
    expect(r.text).toContain("0008172"); expect(r.text).toContain("confirmation.png");
    expect(f.calls[0].media.images[0]).toMatch(/^data:image\/jpeg;base64,/);
    expect(f.meter.reserve).toHaveBeenCalledWith(documentReadQuote());
    expect(f.meter.settle).toHaveBeenCalledTimes(1); expect(f.api.responses.create).not.toHaveBeenCalled();
    expect(f.files.download).toHaveBeenCalledWith("owner", f.id);
  });
  it("reads Excel as data with the existing safe importer, not code or a saved-table write", async () => {
    const f = setup(), w = new ExcelJS.Workbook(), s = w.addWorksheet("Confirmation");
    s.addRow(["Pickup", "0008172"]); const bytes = Buffer.from(await w.xlsx.writeBuffer());
    f.attachment.mimeType = XLSX_MIME; f.attachment.name = "confirmation.xlsx";
    f.files.download.mockResolvedValue({ attachment: f.attachment, bytes });
    const before = Buffer.from(bytes); await f.reader.run(f.task, f.meter, f.signal);
    expect(f.calls[0].sourceText).toContain("0008172"); expect(f.calls[0].media.images).toEqual([]);
    expect(bytes.equals(before)).toBe(true);
  });
  it("also preserves leading zeros defined by an Excel numeric display format", async () => {
    const f = setup(), w = new ExcelJS.Workbook(), s = w.addWorksheet("Confirmation");
    s.addRow(["Pickup", 8172]); s.getCell("B1").numFmt = "0000000";
    const bytes = Buffer.from(await w.xlsx.writeBuffer()), before = Buffer.from(bytes); f.attachment.mimeType = XLSX_MIME;
    f.files.download.mockResolvedValue({ attachment: f.attachment, bytes });
    await f.reader.run(f.task, f.meter, f.signal);
    expect(f.calls[0].sourceText).toContain("0008172");
    expect(bytes.equals(before)).toBe(true);
  });
  it("rejects selected IDs outside canonical current conversation BEFORE download or vision", async () => {
    const f = setup(), second = randomUUID(), foreign = randomUUID();
    f.files.repo.messages.mockResolvedValue({ messages: [{ attachmentIds: [f.id, second], sequence: 1 }] });
    f.api.responses.create.mockResolvedValue({ status: "completed", output_text: JSON.stringify({ attachmentIds: [foreign], question: null }),
      usage: { input_tokens: 10, output_tokens: 10 } });
    await expect(f.reader.run(f.task, f.meter, f.signal)).rejects.toThrow("DOCUMENT_ATTACHMENT_NOT_IN_CONVERSATION");
    expect(f.files.download).not.toHaveBeenCalled(); expect(f.calls).toHaveLength(0);
    expect(JSON.stringify(f.api.responses.create.mock.calls)).not.toContain("PRIVATE_STORAGE_KEY");
  });
  it("does not disclose a file hidden while paid extraction was running", async () => {
    const f = setup(), factory = (attempt: any) => {
      const v = f.vision(attempt), read = v.extract;
      v.extract = async (...args: any[]) => { const r = await read(...args); f.hide(); return r; }; return v;
    };
    await expect(new ConversationDocuments(f.files, f.api, factory).run(f.task, f.meter, f.signal))
      .rejects.toThrow("DOCUMENT_ATTACHMENT_NOT_IN_CONVERSATION");
    expect(f.meter.settle).toHaveBeenCalledTimes(1);
  });
  it("missing files ask for an attachment, never claim ready or spend money", async () => {
    const f = setup(); f.files.repo.messages.mockResolvedValue({ messages: [] });
    expect(await f.reader.run(f.task, f.meter, f.signal)).toMatchObject({ question: true });
    expect(f.meter.reserve).not.toHaveBeenCalled();
  });
  it("unreadable low-confidence value remains null, not a repaired pickup number", async () => {
    const f = setup();
    const factory = (): any => ({ extract: async (type: any) => validateExtraction(type,
      { fields: { number: { value: "0008172", confidence: .3, page: 1, evidence: "000???" } } }, 1) });
    const r = await new ConversationDocuments(f.files, f.api, factory).run(f.task, f.meter, f.signal);
    expect(r.question).toBe(true); expect(r.text).not.toContain("0008172"); expect(r.text).toContain("не установлено");
  });
  it("settles a provider failure as unknown exactly once, never retries or records fake zero usage", async () => {
    const f = setup();
    f.api.responses.create.mockReturnValue({ withResponse: () => Promise.reject(Error("private provider detail")) });
    await expect(new ConversationDocuments(f.files, f.api).run(f.task, f.meter, f.signal)).rejects.toThrow("DOCUMENT_MODEL_REQUEST_FAILED");
    expect(f.api.responses.create).toHaveBeenCalledTimes(1);
    expect(f.meter.settle).toHaveBeenCalledWith("round", expect.objectContaining({ usage: undefined, responseState: "failed" }));
  });
  it("uses a separately priced media envelope without relaxing the Agata text-only gate", () => {
    expect(validRoundQuote(documentReadQuote())).toBe(true);
    expect(() => quoteModelRound({ model: "gpt-6-sol", max_output_tokens: 6000,
      input: [{ content: [{ type: "input_image" }] }] })).toThrow("AGATA_METER_MEDIA_UNSUPPORTED");
  });
  it("reads a multi-page PDF (>10 pages) in chunks without failing with DOCUMENT_PAGE_LIMIT", async () => {
    const pages = 12;
    const objects: string[] = [
      "1 0 obj\n<< /Type /Catalog /Pages 2 0 R >>\nendobj\n",
      `2 0 obj\n<< /Type /Pages /Kids [${Array.from({ length: pages }, (_, i) => `${i + 3} 0 R`).join(" ")}] /Count ${pages} >>\nendobj\n`,
    ];
    for (let i = 0; i < pages; i++) {
      objects.push(`${i + 3} 0 obj\n<< /Type /Page /Parent 2 0 R /MediaBox [0 0 200 200] >>\nendobj\n`);
    }
    let pdf = "%PDF-1.4\n";
    const offsets: number[] = [0];
    for (const obj of objects) { offsets.push(Buffer.byteLength(pdf)); pdf += obj; }
    const xrefPos = Buffer.byteLength(pdf);
    pdf += `xref\n0 ${objects.length + 1}\n0000000000 65535 f \n`;
    for (let i = 1; i < offsets.length; i++) pdf += `${String(offsets[i]).padStart(10, "0")} 00000 n \n`;
    pdf += `trailer\n<< /Size ${objects.length + 1} /Root 1 0 R >>\nstartxref\n${xrefPos}\n%%EOF\n`;

    const f = setup();
    f.attachment.mimeType = "application/pdf";
    f.attachment.name = "big-contract.pdf";
    f.files.download.mockResolvedValue({ attachment: f.attachment, bytes: Buffer.from(pdf) });
    const r = await f.reader.run(f.task, f.meter, f.signal);
    expect(f.calls).toHaveLength(2);
    expect(f.calls[0].media.pageCount).toBe(10);
    expect(f.calls[1].media.pageCount).toBe(2);
    expect(r.text).toContain("прочитан частями");
    expect(r.text).toContain("0008172");
  }, 25000);
});
