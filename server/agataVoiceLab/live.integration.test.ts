import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { Pool } from "pg";
import { randomUUID, randomBytes } from "node:crypto";
import { EventEmitter } from "node:events";
const model = vi.hoisted(() => ({ requests: [] as any[] }));
vi.mock("openai", () => ({ default: class {
  responses = { create: (body: any) => {
    model.requests.push(structuredClone(body));
    return { withResponse: async () => ({ request_id: `req_fake_${model.requests.length}`, data: (async function* () {
      yield { type: "response.output_text.delta", delta: "Здравствуйте! " };
      await new Promise(resolve => setTimeout(resolve, 5));
      yield { type: "response.output_text.delta", delta: "Слушаю вас." };
      yield { type: "response.completed", response: { status: "completed", usage: { input_tokens: 3000, output_tokens: 20 } } };
    })() }) };
  } };
} }));
import { ChatRepository } from "../chat/repository";
import { VoiceLabLedger, planLabReservation } from "./ledger";
import { VoiceLabLive } from "./live";
import { compilePublishedBaseline, loadLabCompilation } from "./freeze";
import { LabOpenAI } from "./modelTransport";

it("plans full voice coverage without starving dialogue on a small budget", () => {
  expect(planLabReservation(2_000_000)).toEqual({ seconds: 222, reserve: 400_000, modelRoom: 1_600_000 });
  expect(planLabReservation(100_000_000).seconds).toBe(600);
  expect(planLabReservation(10_000_000)).toEqual({ seconds: 600, reserve: 1_030_000, modelRoom: 8_970_000 });
  expect(planLabReservation(530_000)).toEqual({ seconds: 60, reserve: 130_000, modelRoom: 400_000 });
  expect(() => planLabReservation(529_999)).toThrow();
  for (const available of [530_000, 600_000, 723_662, 1_276_338, 2_000_000, 100_000_000]) {
    const p = planLabReservation(available);
    expect(p.reserve + p.modelRoom).toBe(available);
    expect(p.reserve).toBe(Math.ceil(p.seconds * 100_000 / 60) + 30_000);
    expect(p.modelRoom).toBeGreaterThanOrEqual(400_000);
  }
});

// Explicit Dev-DB integration only. Synthetic identities; fake Retell/OpenAI.
// Default unit/Publish suites never depend on local Git ancestry or a database.
describe.runIf(process.env.AGATA_VOICE_LAB_DB_TESTS === "1")("live laboratory: real ledger and frozen bridge, free fake providers", () => {
  let pool: Pool, store: VoiceLabLedger, installed: any;
  const users: string[] = [];
  async function fixture(capUsd = 2) {
    const user = `__agata_live_test_${randomUUID()}`; users.push(user);
    const series = await store.approve(user, randomUUID(), capUsd);
    const conversation = (await store.series(user, series)).conversation_id;
    return { user, conversation, series };
  }
  beforeAll(async () => {
    if (process.env.NODE_ENV !== "test" || new URL(process.env.DATABASE_URL!).hostname !== "helium")
      throw Error("LOCAL_DEV_TEST_DATABASE_ONLY");
    vi.stubEnv("CHAT_AGATA_DAILY_USD", "5"); vi.stubEnv("OPENAI_API_KEY", "fake-test-key-not-a-secret");
    pool = new Pool({ connectionString: process.env.DATABASE_URL, max: 4, connectionTimeoutMillis: 5000 });
    store = new VoiceLabLedger(pool);
    const [a, b] = await Promise.all([
      compilePublishedBaseline({ live: true }), compilePublishedBaseline({ live: true, candidate: true }),
    ]);
    installed = { A: loadLabCompilation(a, LabOpenAI), B: loadLabCompilation(b, LabOpenAI),
      ids: { A: "agent_lab_A", B: "agent_lab_B" }, manifests: { A: a.manifest, B: b.manifest } };
  }, 30000);
  afterAll(async () => {
    if (pool) {
      // Only synthetic identities made above, never owner data.
      await pool.query("DELETE FROM chat_agata_sessions WHERE user_id=ANY($1::text[])", [users]);
      await pool.query("DELETE FROM chat_conversations WHERE user_id=ANY($1::text[])", [users]);
      await pool.end();
    }
    vi.unstubAllEnvs();
  });
  it("makes explicit approval idempotent, free, and scoped to its user", async () => {
    const f = await fixture(), request = randomUUID();
    const a = await store.approve(f.user, request), b = await store.approve(f.user, request);
    expect(a).toBe(b);
    expect((await store.budgetForSeries(f.user, a)).committedUsd).toBe(0);
    await expect(store.series("other", a)).rejects.toMatchObject({ code: "NOT_FOUND" });
  });
  it("creates an empty technical anchor without requiring a user's pre-existing Dev chat", async () => {
    const f=await fixture();
    const chats=(await pool.query("SELECT * FROM chat_conversations WHERE user_id=$1",[f.user])).rows;
    expect(chats).toHaveLength(1);
    expect(chats[0].client_request_id).toBe("agata-voice-lab-anchor-v1");
    expect((await pool.query("SELECT id FROM chat_messages WHERE user_id=$1",[f.user])).rowCount).toBe(0);
    const request=randomUUID(), id=await store.approve(f.user,request,100);
    expect(await store.approve(f.user,request,100)).toBe(id);
    await expect(store.approve(f.user,request,101)).rejects.toMatchObject({code:"AGATA_LAB_REQUEST_CONFLICT"});
    expect((await pool.query("SELECT id FROM chat_conversations WHERE user_id=$1",[f.user])).rowCount).toBe(1);
    expect((await store.budgetForSeries(f.user,id)).committedUsd).toBe(0);
  });
  it("allows the owner's $100 Dev day beyond $5, without resetting costs on new approval", async () => {
    const f=await fixture(100);
    const a=await store.admitLab(f.user,f.series,"A",randomUUID(),"agent_lab_A");
    expect(a.seconds).toBe(600);
    await store.active(a.id,"call_fake");
    const meter=store.modelMeter(f.user,f.conversation,a.id);
    await meter.reserve({model:"gpt-6-sol",inputTokenBound:6000,outputTokenBound:6000,reserveMicro:75000});
    expect((await store.budgetForSeries(f.user,f.series)).capUsd).toBe(100);
    expect((await store.budgetForSeries(f.user,f.series)).committedUsd).toBeCloseTo(1.105);
    await expect(store.approve(f.user,randomUUID(),200)).rejects.toMatchObject({code:"AGATA_SESSION_UNRECONCILED"});
    await pool.query("UPDATE chat_agata_sessions SET state='ended',reserve_micro_usd=8000000 WHERE id=$1",[a.id]);
    await expect(store.approve(f.user,randomUUID(),5)).rejects.toMatchObject({code:"AGATA_LAB_LIMIT_BELOW_COMMITTED"});
    const next=await store.approve(f.user,randomUUID(),20);
    expect((await store.budgetForSeries(f.user,next)).committedUsd).toBe(8);
    expect((await store.budgetForSeries(f.user,next)).availableUsd).toBe(12);
    await expect(store.admitLab(f.user,f.series,"B",randomUUID(),"agent_lab_B"))
      .rejects.toMatchObject({code:"AGATA_LAB_LIMIT_CHANGED"});
    await expect(store.admitLab(f.user,next,"B",randomUUID(),"agent_lab_B")).resolves.toBeTruthy();
  });
  it("allows repeated A/B trials and keeps their JSON metadata available with ownership", async () => {
    const f=await fixture(100), ids:string[]=[];
    for(const variant of ["A","B","A"] as const){
      const a=await store.admitLab(f.user,f.series,variant,randomUUID(),"agent_lab_"+variant);ids.push(a.id);
      await pool.query("UPDATE chat_agata_sessions SET state='ended',reserve_micro_usd=10000 WHERE id=$1",[a.id]);
    }
    const runtime=new VoiceLabLive(pool,"https://lab.example",{} as any);
    const history=await runtime.reports(f.user);
    expect(history.sessions).toHaveLength(3);
    expect(new Set(history.sessions.map(r=>r.id))).toEqual(new Set(ids));
    expect((await runtime.report(f.user,ids[0])).turns).toEqual([]);
    expect((await runtime.reports("other-owner")).sessions).toEqual([]);
    await expect(runtime.reports("other-owner",ids[0])).rejects.toMatchObject({code:"NOT_FOUND"});
    expect((await runtime.reports(f.user,history.sessions[0].id)).sessions).toHaveLength(2);
  });
  it("serializes simultaneous admissions through the common Agata money lock", async () => {
    const f = await fixture();
    const results = await Promise.allSettled([
      store.admitLab(f.user, f.series, "A", randomUUID(), "agent_lab_A"),
      store.admitLab(f.user, f.series, "B", randomUUID(), "agent_lab_B"),
    ]);
    expect(results.filter(r => r.status === "fulfilled")).toHaveLength(1);
    expect(results.filter(r => r.status === "rejected")).toHaveLength(1);
    expect((await store.budgetForSeries(f.user, f.series)).committedUsd).toBeGreaterThan(0);
  });
  it("does not send a second creation request for an already used admission key", async () => {
    const f = await fixture(), request = randomUUID();
    await store.admitLab(f.user, f.series, "A", request, "agent_lab_A");
    await expect(store.admitLab(f.user, f.series, "A", request, "agent_lab_A"))
      .rejects.toMatchObject({ code: "AGATA_LAB_ADMISSION_ALREADY_ATTEMPTED" });
  });
  it("enforces the two-dollar series cap before another call even when the five-dollar day has room", async () => {
    const f = await fixture(), first = await store.admitLab(f.user, f.series, "A", randomUUID(), "agent_lab_A");
    await pool.query("UPDATE chat_agata_sessions SET state='ended',reserve_micro_usd=1700000 WHERE id=$1", [first.id]);
    await expect(store.admitLab(f.user, f.series, "B", randomUUID(), "agent_lab_B"))
      .rejects.toMatchObject({ code: "AGATA_LAB_BUDGET_REACHED" });
    expect((await store.budget(f.user, new Intl.DateTimeFormat("en-CA", { timeZone: "America/Chicago" }).format(new Date()))).availableUsd).toBe(3.3);
  });
  it("enforces the common daily cap, including costs outside the chosen series", async () => {
    const f = await fixture(), first = await store.admitLab(f.user, f.series, "A", randomUUID(), "agent_lab_A");
    await pool.query(`UPDATE chat_agata_sessions SET state='ended',reserve_micro_usd=4600000,
      evidence=evidence-'labSeries' WHERE id=$1`, [first.id]);
    await expect(store.admitLab(f.user, f.series, "B", randomUUID(), "agent_lab_B"))
      .rejects.toMatchObject({ code: "AGATA_LAB_BUDGET_REACHED" });
  });
  it("guards each model round with the series cap, not only web-call creation", async () => {
    const f = await fixture(), a = await store.admitLab(f.user, f.series, "A", randomUUID(), "agent_lab_A");
    await pool.query("UPDATE chat_agata_sessions SET state='ended',reserve_micro_usd=1300000 WHERE id=$1", [a.id]);
    const b = await store.admitLab(f.user, f.series, "B", randomUUID(), "agent_lab_B");
    await store.active(b.id, "call_fake");
    const meter = store.modelMeter(f.user, f.conversation, b.id);
    const quote = { model: "gpt-6-sol", inputTokenBound: 60000, outputTokenBound: 6000, reserveMicro: 210000 };
    const rounds = await Promise.allSettled([meter.reserve(quote), meter.reserve(quote), meter.reserve(quote)]);
    expect(rounds.filter(r => r.status === "fulfilled")).toHaveLength(2);
    expect(rounds.filter(r => r.status === "rejected")).toHaveLength(1);
  });
  it.each(["A", "B"] as const)("survives the observed %s small-budget cancellation pattern without forgiving unknown costs", async variant => {
    const f = await fixture();
    if (variant === "A") {
      const previous = await store.admitLab(f.user, f.series, "B", randomUUID(), "agent_lab_B");
      await pool.query("UPDATE chat_agata_sessions SET state='ended',reserve_micro_usd=314888 WHERE id=$1", [previous.id]);
    }
    const a = await store.admitLab(f.user, f.series, variant, randomUUID(), `agent_lab_${variant}`);
    await store.active(a.id, "call_fake");
    const meter = store.modelMeter(f.user, f.conversation, a.id);
    const quote = { model: "gpt-6-sol", inputTokenBound: 48000, outputTokenBound: 6000, reserveMicro: 180000 };
    const pattern = variant === "B" ? [false, true, true, true] : [true, false, false];
    for (const [i, known] of pattern.entries()) {
      const key = await meter.reserve(quote);
      await meter.settle(key, known ? { usage: { input_tokens: 7903, output_tokens: 15 },
        requestId: `req_lab_replay_${i}`, responseState: "response.completed" } : undefined);
    }
    // The next turn used to fail: fixed $0.40 headroom was exhausted.
    await expect(meter.reserve(quote)).resolves.toBeTypeOf("string");
    const row = await store.labOwn(f.user, a.id);
    expect(Object.values<any>(row.evidence.modelRounds).filter(r => r.state === "usage_unavailable")
      .reduce((sum, r) => sum + r.committedMicro, 0)).toBe(pattern.filter(v => !v).length * quote.reserveMicro);
    expect(Number(row.reserve_micro_usd) - row.evidence.retellReserveMicroUsd).toBeGreaterThan(400_000);
    expect(row.evidence.labReservation.policy).toBe("dialogue-share-v1");
    // Real unknown costs can still consume the cap. Never erase them to keep talking.
    let rejected = false;
    for (let i = 0; i < 20; i++) {
      try { await meter.reserve(quote); }
      catch (e: any) { expect(e.code).toBe("AGATA_DAILY_BUDGET_REACHED"); rejected = true; break; }
    }
    expect(rejected).toBe(true);
    expect((await store.budgetForSeries(f.user, f.series)).committedUsd).toBeLessThanOrEqual(2);
  });
  it("retains unknown usage at its full quote without converting an interruption into a free round", async () => {
    const f = await fixture(), a = await store.admitLab(f.user, f.series, "A", randomUUID(), "agent_lab_A");
    await store.active(a.id, "call_fake");
    const meter = store.modelMeter(f.user, f.conversation, a.id);
    const key = await meter.reserve({ model: "gpt-6-sol", inputTokenBound: 6000, outputTokenBound: 6000, reserveMicro: 75000 });
    await meter.settle(key, undefined);
    const row = await store.labOwn(f.user, a.id);
    expect(Number(row.reserve_micro_usd)).toBe(row.evidence.retellReserveMicroUsd + 75000);
    expect(row.evidence.modelRounds[key].state).toBe("usage_unavailable");
    await meter.settle(key, undefined);
    expect(Number((await store.labOwn(f.user, a.id)).reserve_micro_usd)).toBe(row.evidence.retellReserveMicroUsd + 75000);
    // A genuinely new owner turn must reserve again; the unknown prior round
    // remains fully counted, and is never silently retried/refunded.
    await meter.reserve({ model: "gpt-6-sol", inputTokenBound: 6000, outputTokenBound: 6000, reserveMicro: 75000 });
    expect(Number((await store.labOwn(f.user, a.id)).reserve_micro_usd)).toBe(row.evidence.retellReserveMicroUsd + 150000);
  });
  it("never persists transcript/readback text through the bridge evidence adapter", async () => {
    const f = await fixture(), a = await store.admitLab(f.user, f.series, "A", randomUUID(), "agent_lab_A");
    await store.evidence(a.id, { providerTranscript: [{ role: "user", content: "private test phrase" }],
      readback: { text: "private plan" }, approvalText: "yes", orbState: "listening" });
    const row = await store.labOwn(f.user, a.id);
    expect(JSON.stringify(row.evidence)).not.toContain("private");
    expect(row.evidence.orbState).toBe("listening");
  });
  it.each(["A", "B"] as const)("carries variant %s through ticket, actual frozen bridge/service, fake model, response and cost settlement", async variant => {
    const f = await fixture(100);
    let callState = "ongoing";
    const request = vi.fn(async (path: string) => {
      if (path === "/v3/create-web-call") return { call_id: `call_${f.user.slice(-12)}`, access_token: "fake", ice_servers: [] };
      if (path.startsWith("/v2/stop-call/")) { callState = "ended"; return {}; }
      if (path.startsWith("/v2/get-call/")) return { call_id: `call_${f.user.slice(-12)}`, agent_id: installed.ids[variant],
        call_type: "web_call", call_status: callState, duration_ms: 1000, call_cost: { combined_cost: 1 }, disconnection_reason: "agent_hangup" };
      throw Error("UNEXPECTED_API_OPERATION");
    });
    const agents = { configured: vi.fn(async () => installed.ids), api: { request } } as any;
    const runtime = new VoiceLabLive(pool, "https://voice-lab.example.replit.dev", agents);
    (runtime as any).installed = installed;
    const created = await runtime.create(f.user, f.series, variant, randomUUID());
    expect(created.maxSeconds).toBe(600);
    expect(created.report.committedUsd).toBeCloseTo(1.03);
    expect(request.mock.calls.find(([path]) => path === "/v3/create-web-call")?.[1])
      .toMatchObject({ agent_override: { agent: { max_call_duration_ms: 600000, end_call_after_silence_ms: 600000 } } });
    const row = await runtime.ledger.labOwn(f.user, created.id);
    const ticket = randomBytes(32).toString("base64url");
    await pool.query("UPDATE chat_agata_sessions SET ticket_hash=$2 WHERE id=$1",
      [created.id, (await import("../chat/agata/policy")).digest(ticket)]);
    class Socket extends EventEmitter {
      readyState = 1; sent: any[] = [];
      send(raw: string) { this.sent.push(JSON.parse(raw)); }
      close() { if (this.readyState === 1) { this.readyState = 3; this.emit("close", 1000, Buffer.alloc(0)); } }
    }
    const socket = new Socket();
    const before = model.requests.length;
    await expect(runtime.attach(new Socket() as any, "Z".repeat(43), created.call.call_id)).rejects.toBeTruthy();
    expect(model.requests.length).toBe(before);
    await runtime.attach(socket as any, ticket, created.call.call_id);
    socket.emit("message", Buffer.from(JSON.stringify({ interaction_type: "response_required", response_id: 1,
      transcript: [{ role: "user", content: "Привет!" }] })));
    for (let i = 0; i < 80 && !socket.sent.some(r => r.response_id === 1 && r.content_complete); i++)
      await new Promise(resolve => setTimeout(resolve, 20));
    expect(socket.sent.filter(r => r.response_id === 1).map(r => r.content).join("")).toBe("Здравствуйте! Слушаю вас.");
    expect(model.requests.length - before).toBe(1);
    expect(row.evidence.sdkLive).toBeUndefined(); // no /joined mutual-dependency
    const report = await runtime.report(f.user, created.id);
    expect(report.turns[0].outcome).toBe("complete");
    expect(report.turns[0].marks.map(m => m.point)).toEqual(expect.arrayContaining(["T1", "T2", "T3", "T4"]));
    expect(report.turns[0].tools[0].effort).toBe("low");
    expect(report.turns[0].tools[0].names.length).toBe(variant === "A" ? 24 : 0);
    const turn = report.turns[0];
    await runtime.marks(f.user, created.id, [
      { turn: turn.turn, responseId: turn.responseId, epoch: turn.epoch, point: "T0", clock: "client", milliseconds: 1000, uncertaintyMs: 40, source: "local_vad" },
      { turn: turn.turn, responseId: turn.responseId, epoch: turn.epoch, point: "T5", clock: "client", milliseconds: 2500, uncertaintyMs: 40, source: "output_analyzer" },
    ]);
    expect((await runtime.report(f.user, created.id)).statistics).toEqual(expect.arrayContaining([expect.objectContaining({ variant, medianMs: 1500 })]));
    await expect(runtime.report("other", created.id)).rejects.toMatchObject({ code: "NOT_FOUND" });
    // Same substantive scene: B must actually shrink this request, not only a greeting.
    socket.emit("message", Buffer.from(JSON.stringify({ interaction_type: "response_required", response_id: 2,
      transcript: [{ role: "user", content: "Привет!" }, { role: "agent", content: "Здравствуйте!" },
        { role: "user", content: "Подготовь звонок на погрузку GAF, только план, не звони" }] })));
    for (let i = 0; i < 100 && !socket.sent.some(r => r.response_id === 2 && r.content_complete); i++)
      await new Promise(resolve => setTimeout(resolve, 20));
    const substantive = (await runtime.report(f.user, created.id)).turns[1];
    expect(substantive.outcome).toBe("complete");
    expect(substantive.tools[0].names.length).toBe(variant === "A" ? 24 : 12);
    expect(substantive.tools[0].route).toBe(variant === "A" ? "baseline" : "compact_voice");
    if (variant === "B") expect(substantive.tools[0].instructionCharacters).toBeLessThan(6000);
    if (variant === "B") {
      const requestsBeforeRevision = model.requests.length;
      for (const [responseId, content] of [[3, "У ворот"], [4, "У ворот четыре, уточни где ждать"]] as const)
        socket.emit("message", Buffer.from(JSON.stringify({ interaction_type: "response_required", response_id: responseId,
          transcript: [{ role: "user", content }] })));
      for (let i = 0; i < 100 && !socket.sent.some(r => r.response_id === 4 && r.content_complete); i++)
        await new Promise(resolve => setTimeout(resolve, 20));
      expect(model.requests.length - requestsBeforeRevision).toBe(1);
      expect((await runtime.report(f.user, created.id)).stabilization?.pending_response_revised).toBe(1);
      expect(socket.sent.some(r => r.response_id === 3 && r.content)).toBe(false);
    }
    const stopped = await runtime.stop(f.user, created.id);
    expect(stopped.state).toBe("ended");
    expect((await runtime.ledger.labOwn(f.user, created.id)).evidence).not.toHaveProperty("providerTranscript");
    expect(Number((await store.labOwn(f.user, row.id)).reserve_micro_usd)).toBeLessThan(100000);
  });
});
