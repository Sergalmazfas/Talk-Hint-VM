import { afterEach, describe, expect, it, vi } from "vitest";
import { RetellApi, RetellApiError, retellFailure } from "./retellApi";

afterEach(() => vi.unstubAllEnvs());

describe("safe Retell operation diagnostics (offline)", () => {
  const privateData = "provider-echo +12025550123 private-plan private-key";
  it.each([
    [400, "invalid_request"], [401, "authentication_failed"], [402, "payment_required"],
    [403, "permission_denied"], [404, "not_found"], [422, "invalid_parameters"],
    [429, "rate_limited"], [500, "provider_error"], [418, "provider_error"],
  ])("bounds HTTP %s reasons and never reads a rejected response body", async (status, reason) => {
    vi.stubEnv("RETELL_API_KEY", "fake-offline-key");
    const text = vi.fn().mockResolvedValue(privateData);
    const net = { fetch: vi.fn().mockResolvedValue({ ok: false, status, text }), socket: vi.fn() };
    const api = new RetellApi(net);
    const error = await api.listAgents().catch(error => error);
    expect(error).toBeInstanceOf(RetellApiError);
    expect(retellFailure(error)).toEqual({ operation: "list_agents", reason });
    expect(JSON.stringify(error)).not.toContain(privateData);
    expect(text).not.toHaveBeenCalled();
    expect(net.fetch).toHaveBeenCalledTimes(1);
    expect(net.socket).not.toHaveBeenCalled();
  });
  it("stops at agent read rejection, without LLM read, agent mutation or call creation", async () => {
    vi.stubEnv("RETELL_API_KEY", "fake-offline-key");
    const net = { fetch: vi.fn().mockResolvedValue(new Response(privateData, { status: 400 })), socket: vi.fn() };
    const error = await new RetellApi(net).inspectAgent("private-agent-id").catch(error => error);
    expect(retellFailure(error)).toEqual({ operation: "get_agent", reason: "invalid_request" });
    expect(net.fetch).toHaveBeenCalledTimes(1);
    expect(net.fetch.mock.calls[0][0]).toBe("https://api.retellai.com/get-agent/private-agent-id");
    expect(JSON.stringify(error)).not.toContain("private-agent-id");
    expect(net.socket).not.toHaveBeenCalled();
  });
  it("does not retry a network failure and does not echo paths or exceptions", async () => {
    vi.stubEnv("RETELL_API_KEY", "fake-offline-key");
    const net = { fetch: vi.fn().mockRejectedValue(new Error(privateData)), socket: vi.fn() };
    const error = await new RetellApi(net).request("/private-endpoint?token=private-token").catch(error => error);
    expect(retellFailure(error)).toEqual({ operation: "unknown_operation", reason: "network_error" });
    expect(net.fetch).toHaveBeenCalledTimes(1);
    expect(JSON.stringify(error)).not.toContain("private");
  });
  it.each([
    [{ items: [], has_more: "private-value" }, "invalid_response"],
    [{ items: [], has_more: true }, "incomplete_list"],
  ])("identifies invalid or incomplete lists without further requests", async (body, reason) => {
    vi.stubEnv("RETELL_API_KEY", "fake-offline-key");
    const net = { fetch: vi.fn().mockResolvedValue(new Response(JSON.stringify(body))), socket: vi.fn() };
    const error = await new RetellApi(net).listAgents().catch(error => error);
    expect(retellFailure(error)).toEqual({ operation: "list_agents", reason });
    expect(net.fetch).toHaveBeenCalledTimes(1);
  });
  it("rechecks allowlists, including legacy and forged errors", () => {
    expect(retellFailure(new RetellApiError(400, privateData))).toEqual({
      operation: "unknown_operation", reason: "unknown_error",
    });
    expect(retellFailure(new RetellApiError(400, privateData, "__proto__", privateData))).toEqual({
      operation: "unknown_operation", reason: "unknown_error",
    });
    expect(retellFailure({ operation: "list_agents", reason: "invalid_request" })).toBeUndefined();
  });
});
