import { describe, it, expect, vi } from "vitest";
import { TablePython } from "./tablePython";
import { voiceCost } from "../chat/voiceMonthly";
import { tableVoiceSummary } from "./tableVoiceSummary";
const id = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa", generated = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb";
function fixture() {
  const response: any = { status: "completed", output_text: "Итог4. [result](sandbox:/mnt/data/result.csv)",
    usage: { input_tokens: 40, output_tokens: 20 }, output: [
      { type: "code_interpreter_call", container_id: "cntr_test", status: "completed" },
      { type: "message", content: [{ annotations: [{ type: "container_file_citation",
        container_id: "cntr_test", file_id: "cfile_result", filename: "result.csv" }] }] }] };
  const api: any = { containers: { create: vi.fn(async () => ({ id: "cntr_test", memory_limit: "1g", network_policy: { type: "disabled" } })),
    files: { create: vi.fn(async () => ({ id: "cfile_input" })), retrieve: vi.fn(async () => ({ bytes: 4 })),
      content: { retrieve: vi.fn(async () => new Response("a\n4\n")) } } },
    responses: { create: vi.fn(async () => response) } };
  const store: any = { containerCharge: vi.fn(), attachTableFiles: vi.fn(), pythonFailure: vi.fn() };
  const tables: any = { pool: {}, store: { get: vi.fn(async () => ({ revision: 1, rows: [] })) } };
  const worker = new TablePython(tables, store, api);
  const bytes = Buffer.from("original");
  worker.files.download = vi.fn(async () => ({ bytes, attachment: { name: "source.csv", mimeType: "text/csv" } })) as any;
  worker.files.upload = vi.fn(async () => ({ attachment: { id: generated, name: "result.csv" } })) as any;
  const meter = { reserve: vi.fn(async () => "round"), settle: vi.fn(async () => {}) };
  const task: any = { id, generation: 1, user: "owner", conversation: "conversation", session: "session" };
  const args = { request: "Сравни файлы", attachmentIds: [id], bookIds: [] };
  const run = () => worker.run(task, args, [id], meter, new AbortController().signal);
  return { api, store, tables, worker, response, meter, task, args, run, bytes };
}
describe("Tables Python isolation and output", () => {
  it("sends the active voice actual short results, not just a ready label or private URL", () => {
    expect(tableVoiceSummary("Файл готов.\nТопливо **+12**, мили +100. Диспетчеру: уточнить период.\n[Скачать файл](/api/chat-v1/attachments/private)"))
      .toBe("Файл готов. Топливо +12, мили +100. Диспетчеру: уточнить период.");
  });
  it("keeps legacy reconciliation JSON out of voice context", () => {
    expect(tableVoiceSummary("Сверка:10.15\nИсточники и строки:{\"privateRowId\":1}")).toBe("Сверка:10.15");
  });
  it("sends only copies to explicit network-disabled1g container and returns private new attachment", async () => {
    const f = fixture(), r = await f.run();
    expect(f.api.containers.create.mock.calls[0][0]).toMatchObject({ memory_limit: "1g", network_policy: { type: "disabled" } });
    const body = f.api.responses.create.mock.calls[0][0];
    expect(body.model).toBe("gpt-6-sol"); expect(body.tools).toEqual([{ type: "code_interpreter", container: "cntr_test" }]);
    expect(JSON.stringify(body)).not.toMatch(/DATABASE_URL|OPENAI_API_KEY|Bearer|function_call/);
    expect(f.bytes.toString()).toBe("original");
    expect(f.store.containerCharge.mock.calls.map((c: any[]) => c[1])).toEqual(["attempt", "created"]);
    expect(f.store.attachTableFiles).toHaveBeenCalledWith(f.task, [generated]);
    expect(r.summary).not.toContain("sandbox:");
    expect(r.downloads).toEqual([`/api/chat-v1/attachments/${generated}`]);
    expect(f.meter.settle).toHaveBeenCalledWith("round", expect.objectContaining({ usage: f.response.usage }));
  });
  it("rejects conversation-external attachment before provider or storage", async () => {
    const f = fixture(); f.args.attachmentIds = [generated];
    await expect(f.run()).rejects.toThrow("TABLE_ATTACHMENT_NOT_IN_CONVERSATION");
    expect(f.api.containers.create).not.toHaveBeenCalled(); expect(f.worker.files.download).not.toHaveBeenCalled();
  });
  it("uses owner-scoped book snapshots; foreign books do not enter container", async () => {
    const f = fixture(); f.args.bookIds = [generated]; f.tables.store.get.mockRejectedValue(Error("NOT_FOUND"));
    await expect(f.run()).rejects.toThrow("NOT_FOUND");
    expect(f.tables.store.get).toHaveBeenCalledWith("owner", generated);
    expect(f.api.containers.create).not.toHaveBeenCalled();
  });
  it("fails closed if provider did not confirm disabled network", async () => {
    const f = fixture(); f.api.containers.create.mockResolvedValue({ id: "cntr_test", memory_limit: "1g" });
    await expect(f.run()).rejects.toThrow("PYTHON_SANDBOX_POLICY_UNVERIFIED");
    expect(f.api.responses.create).not.toHaveBeenCalled();
  });
  it.each(["foreign_container", "input_as_output", "unsafe_extension", "oversize", "no_files", "incomplete"])("rejects %s without publishing", async kind => {
    const f = fixture(), citation = f.response.output[1].content[0].annotations[0];
    if (kind === "foreign_container") citation.container_id = "other";
    if (kind === "input_as_output") citation.file_id = "cfile_input";
    if (kind === "unsafe_extension") citation.filename = "result.html";
    if (kind === "oversize") f.api.containers.files.retrieve.mockResolvedValue({ bytes: 11000000 });
    if (kind === "no_files") f.response.output[1].content[0].annotations = [];
    if (kind === "incomplete") f.response.status = "incomplete";
    await expect(f.run()).rejects.toThrow(/PYTHON_/);
    expect(f.store.attachTableFiles).not.toHaveBeenCalled();
    expect(f.worker.files.upload).not.toHaveBeenCalled(); expect(f.meter.settle).toHaveBeenCalledTimes(1);
  });
  it("meters failed request once; does not retry provider", async () => {
    const f = fixture(); f.api.responses.create.mockRejectedValue(Error("NETWORK"));
    await expect(f.run()).rejects.toThrow("PYTHON_PROVIDER_UNKNOWN_NO_CODE");
    expect(f.api.responses.create).toHaveBeenCalledTimes(1); expect(f.meter.settle).toHaveBeenCalledWith("round", undefined);
  });
  it("persists safe provider status/code/param/requestId, never raw message or secrets", async () => {
    const f = fixture();
    f.api.responses.create.mockRejectedValue(Object.assign(Error("private data must not be logged"), {
      status: 400, code: "invalid_value", param: "tools", request_id: "req_test" }));
    await expect(f.run()).rejects.toThrow("PYTHON_PROVIDER_400_INVALID_VALUE");
    expect(f.store.pythonFailure).toHaveBeenCalledWith(f.task, expect.objectContaining({
      status: 400, code: "invalid_value", param: "tools", requestId: "req_test" }));
    expect(JSON.stringify(f.store.pythonFailure.mock.calls)).not.toContain("private data");
  });
  it("accepts provider bytes:null only after measuring a bounded output stream", async () => {
    const f = fixture(); f.api.containers.files.retrieve.mockResolvedValue({ bytes: null });
    expect((await f.run()).files).toHaveLength(1);
    expect(f.worker.files.upload).toHaveBeenCalledWith("owner", expect.objectContaining({ dataBase64: Buffer.from("a\n4\n").toString("base64") }));
  });
  it("stops a metadata-size-unknown stream above10MB without uploading", async () => {
    const f = fixture(); f.api.containers.files.retrieve.mockResolvedValue({ bytes: null });
    f.api.containers.files.content.retrieve.mockResolvedValue(new Response(Buffer.alloc(11000000)));
    await expect(f.run()).rejects.toThrow("PYTHON_OUTPUT_TOO_LARGE");
    expect(f.worker.files.upload).not.toHaveBeenCalled();
  });
  it("keeps uncertain container charge estimated, no blind creation retry", async () => {
    const f = fixture(); f.api.containers.create.mockRejectedValue(Error("NETWORK"));
    await expect(f.run()).rejects.toThrow("PYTHON_CONTAINER_FAILED_UNKNOWN");
    expect(f.store.containerCharge.mock.calls.map((c: any[]) => c[1])).toEqual(["attempt", "unknown"]);
    expect(f.api.containers.create).toHaveBeenCalledTimes(1);
  });
  it("separates container tariff from model tokens in monthly accounting", () => {
    const r = voiceCost({ state: "ended", agent_id: "hintfox-live-v1", created_at: new Date(),
      ended_at: new Date(), max_seconds: 180, evidence: { providerAttempted: true, providerSeconds: 0,
        tableContainers: { case1: { state: "created", microUsd: 30000 } },
        modelRounds: { r1: { state: "reported", committedMicro: 1000 } } } });
    expect(r).toMatchObject({ actual: 1000, estimated: 30000, inProgress: false });
  });
});
