import { describe, it, expect, vi } from "vitest";
import { AgataRuntime } from "./runtime";
import { AgataStore } from "./store";

function fixture() {
  const row = { id: "old", user_id: "owner", call_id: "call_old", agent_id: "agent_agata",
    state: "unknown", reserve_micro_usd: 530000, evidence: {} };
  const call = { call_id: row.call_id, agent_id: row.agent_id, call_type: "web_call",
    call_status: "ended", duration_ms: 0, call_cost: { combined_cost: 0 } };
  const provider = { get: vi.fn(async () => call), create: vi.fn(), stop: vi.fn() };
  const runtime = new AgataRuntime({} as any, {} as any, provider as any);
  const unresolved = vi.spyOn(runtime.store, "unresolved").mockResolvedValueOnce(row).mockResolvedValue(undefined);
  const settle = vi.spyOn(runtime.store, "settle").mockResolvedValue(true);
  return { runtime, row, call, provider, unresolved, settle };
}

describe("explicit Agata recovery without paid admission", () => {
  it("selects the oldest unresolved row by bound user identity, never a supplied session ID", async () => {
    const query=vi.fn(async(_sql:string,_params:string[])=>({rows:[]}));
    expect(await new AgataStore({query} as any).unresolved("owner")).toBeUndefined();
    expect(query).toHaveBeenCalledWith(expect.stringMatching(/WHERE user_id=\$1 AND state<>'ended'/),["owner"]);
    expect(query.mock.calls[0][0]).toContain("ORDER BY created_at ASC,id ASC LIMIT 1");
  });
  it("reads only the authenticated user's existing session and receipt; no restart or stop", async () => {
    const f = fixture();
    expect(await f.runtime.recover("owner")).toEqual({ state: "ready" });
    expect(f.unresolved.mock.calls).toEqual([["owner"], ["owner"]]);
    expect(f.provider.get).toHaveBeenCalledExactlyOnceWith("call_old");
    expect(f.settle).toHaveBeenCalledExactlyOnceWith(f.row, f.call);
    expect(f.provider.create).not.toHaveBeenCalled();
    expect(f.provider.stop).not.toHaveBeenCalled();
  });
  it("does not read another user's provider call when no owned row exists", async () => {
    const f = fixture(); f.unresolved.mockReset().mockResolvedValue(undefined);
    expect(await f.runtime.recover("other")).toEqual({ state: "ready" });
    expect(f.unresolved).toHaveBeenCalledWith("other");
    expect(f.provider.get).not.toHaveBeenCalled(); expect(f.settle).not.toHaveBeenCalled();
  });
  it("leaves ambiguous admission without a call ID for manual review", async () => {
    const f = fixture(); f.row.call_id = null as any;
    expect(await f.runtime.recover("owner")).toEqual({ state: "review_required" });
    expect(f.provider.get).not.toHaveBeenCalled(); expect(f.settle).not.toHaveBeenCalled();
  });
  it.each(["ongoing", "registered"])("does not stop a %s call", async status => {
    const f = fixture(); f.call.call_status = status;
    expect(await f.runtime.recover("owner")).toEqual({ state: "blocked" });
    expect(f.settle).not.toHaveBeenCalled(); expect(f.provider.stop).not.toHaveBeenCalled();
  });
  it.each([undefined, null, -1, NaN, Infinity, "0"])("retains unknown/invalid cost %s", async cost => {
    const f = fixture(); f.call.call_cost.combined_cost = cost as any;
    expect(await f.runtime.recover("owner")).toEqual({ state: "review_required" });
    expect(f.settle).not.toHaveBeenCalled(); expect(f.row.reserve_micro_usd).toBe(530000);
  });
  it.each([undefined, -1, NaN, 1.5])("retains unknown/invalid duration %s", async duration => {
    const f = fixture(); f.call.duration_ms = duration as any;
    expect(await f.runtime.recover("owner")).toEqual({ state: "review_required" });
    expect(f.settle).not.toHaveBeenCalled();
  });
  it("does not erase legacy unmetered model usage", async () => {
    const f = fixture(); f.row.evidence = { joined: true };
    expect(await f.runtime.recover("owner")).toEqual({ state: "review_required" });
    expect(f.settle).not.toHaveBeenCalled();
  });
  it.each(["call_id", "agent_id", "call_type"])("rejects mismatched provider %s before settlement", async key => {
    const f = fixture(); (f.call as any)[key] = "foreign";
    await expect(f.runtime.recover("owner")).rejects.toMatchObject({ code: "AGATA_CALL_SCOPE_REJECTED" });
    expect(f.settle).not.toHaveBeenCalled();
  });
  it("reports provider outage without altering the unknown reserve", async () => {
    const f = fixture(); f.provider.get.mockRejectedValue(new Error("private upstream details"));
    await expect(f.runtime.recover("owner")).rejects.toMatchObject({ code: "AGATA_RECOVERY_UNAVAILABLE", status: 503 });
    expect(f.settle).not.toHaveBeenCalled(); expect(f.row.reserve_micro_usd).toBe(530000);
  });
  it("does not promise readiness when another unresolved row remains", async () => {
    const f = fixture(); f.unresolved.mockResolvedValue(f.row);
    expect(await f.runtime.recover("owner")).toEqual({ state: "blocked" });
  });
  it("runs recovery through the real settlement transaction and preserves unknown model commitments", async () => {
    const f=fixture();
    const row={...f.row,evidence:{modelBudgetRevision:2,joined:true,
      retellReserveMicroUsd:530000,modelRounds:{pending:{committedMicro:400000}}}};
    let ended=false;
    const query=vi.fn(async(sql:string,params?:unknown[])=>{
      if(sql.includes("ORDER BY created_at"))return {rows:ended?[]:[row]};
      if(sql.includes("FOR UPDATE"))return {rows:[row]};
      if(sql.includes("SET state='ended'")){
        expect(params?.[4]).toBe(400000); // unknown model cost is NOT refunded
        ended=true;
      }
      return {rows:[]};
    });
    const release=vi.fn();
    const runtime=new AgataRuntime({query,connect:async()=>({query,release})} as any,{} as any,f.provider as any);
    expect(await runtime.recover("owner")).toEqual({state:"ready"});
    expect(query.mock.calls.some(([sql])=>sql==="COMMIT")).toBe(true);
    expect(release).toHaveBeenCalledTimes(1);
    expect(f.provider.create).not.toHaveBeenCalled();
    expect(f.provider.stop).not.toHaveBeenCalled();
  });
});
