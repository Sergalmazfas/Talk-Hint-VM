import { describe, expect, it, vi } from "vitest";
import { registerReportCorrectionRoutes } from "./reportCorrectionRoutes";
import { correctionFixture } from "./reportCorrection.fixtures";
import { secretaryHash } from "./secretaryReview";

function fixture() {
  const f = correctionFixture(), get = vi.fn(), post = vi.fn(), protect = vi.fn();
  const report = { mode: "secretary", qa_status: "QA: расхождения не устранены" }, callSid = "fixture-hyatt";
  f.state.tasks.push({ id: "task", secretaryReview: { ownerId: "owner",
    callRef: secretaryHash(["owner", callSid]), evidence: f.e,
    authorId: "author", reviewId: "review", summaryId: "summary" } } as any);
  for (const [id, value] of Object.entries(f.saved))
    f.state.documents.push({ id, taskId: "task", text: JSON.stringify(value) } as any);
  const query = vi.fn(async () => ({ rows: [{ report, call_sid: callSid }] }));
  const mail = { sendNotice: vi.fn(async () => "gmail_fixture"), sent: vi.fn(async () => "gmail_fixture") };
  registerReportCorrectionRoutes({ get, post } as any, { owner: "owner",
    environment: () => "development", store: () => f.store, pool: () => ({ query } as any),
    protect, mail: () => mail as any });
  const handler = (action: string) => action === "status" ? get.mock.calls[0][1] :
    post.mock.calls.find(c => c[0].endsWith(`/${action}`))![2];
  const invoke = async (action: string, user = "owner", body: any = {}) => {
    const res: any = { set: vi.fn(), status: vi.fn(), json: vi.fn() };
    res.set.mockReturnValue(res); res.status.mockReturnValue(res);
    await handler(action)({ user: { id: user }, params: { key: f.scope.reportKey }, body }, res);
    return res;
  };
  return { ...f, get, post, protect, query, mail, invoke, report };
}
describe("Closed correction API, no automatic effects", () => {
  it("places every write behind the existing CSRF guard", () => {
    const f = fixture(); expect(f.post.mock.calls).toHaveLength(4);
    expect(f.post.mock.calls.every(c => c[1] === f.protect)).toBe(true);
  });
  it("rejects non-owner preparation/status before reading any data or sending", async () => {
    const f = fixture();
    for (const action of ["prepare", "status", "send", "reconcile"]) {
      const r = await f.invoke(action, "another-admin");
      expect(r.status).toHaveBeenCalledWith(403);
    }
    expect(f.query).not.toHaveBeenCalled(); expect(f.mail.sendNotice).not.toHaveBeenCalled();
  });
  it("prepares the exact owner/call source via SELECT only, and does not grant reviewer privileges", async () => {
    const f = fixture(), r = await f.invoke("prepare", "owner", { reviewerId: "independent-fixture-reviewer" });
    expect(r.json).toHaveBeenCalledWith(expect.objectContaining({ status: "draft", validation: [] }));
    expect(f.query).toHaveBeenCalledWith(expect.stringContaining("j.owner_id=$2"),
      [f.scope.reportKey, "owner", "development"]);
    expect(f.query.mock.calls.every(c => c[0].trim().startsWith("SELECT"))).toBe(true);
    expect(f.mail.sendNotice).not.toHaveBeenCalled();
    expect((await f.service.status()).original).toEqual(f.report);
  });
  it("rejects cross-call/cross-owner crew evidence and wrong mode", async () => {
    const f = fixture();
    f.state.tasks[0].secretaryReview!.ownerId = "someone-else";
    expect((await f.invoke("prepare", "owner", { reviewerId: "reviewer" })).status)
      .toHaveBeenCalledWith(409);
    expect(f.state.reportCorrections).toBeUndefined();
  });
  it("does not trust reviewer identity in the request body", async () => {
    const f = fixture();
    await f.invoke("prepare", "owner", { reviewerId: "independent-fixture-reviewer" });
    const review = f.reviewOf(await f.service.status());
    const r = await f.invoke("review", "another-admin", review);
    expect(r.status).toHaveBeenCalledWith(403);
    expect((await f.service.status()).status).toBe("draft");
  });
  it("keeps send closed while runtime mail permission is missing", async () => {
    const f = fixture();
    await f.invoke("prepare", "owner", { reviewerId: "independent-fixture-reviewer" });
    const r = await f.service.status();
    await f.service.review("independent-fixture-reviewer", f.reviewOf(r));
    const result = await f.invoke("send", "owner", {
      candidateHash: r.candidateHash, confirm: "send-corrected-report-once",
    });
    expect(result.status).toHaveBeenCalledWith(409);
    expect(f.mail.sendNotice).not.toHaveBeenCalled();
    expect((await f.service.status()).status).toBe("accepted");
  });
});
