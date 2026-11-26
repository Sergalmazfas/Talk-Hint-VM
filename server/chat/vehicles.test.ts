import { afterEach, describe, expect, it, vi } from "vitest";
import { VehicleSearch, VEHICLE_MCP_URL } from "./vehicles";
import { VEHICLE_SEARCH_PRIVILEGE, devVehiclePermissions, type VehiclePermissions } from "./vehiclePermissions";

const signal = () => new AbortController().signal;
const query = { make: "BMW", model: "X5", condition: "new", state: "FL" };
const data = { listings: [{ ...query, price: 72900, vin: "FIXTURE-VIN", dealer: "Fixture dealer",
  phone: "+15555550123", url: "https://example.com/fixture-x5" }],
  incompleteCoverage: true, coverageNote: "Fixture: not all dealers covered" };
const principal = async (id: string) => ({
  id, role: id === "other-admin" ? "admin" : "user", email: "same-address@example.invalid",
});
const grants: VehiclePermissions = {
  decision: async (id, privilege) => id === "sergey-id" && privilege === VEHICLE_SEARCH_PRIVILEGE ? "granted" : undefined,
};
afterEach(() => vi.unstubAllEnvs());
describe("Vehicle search permissions and boundary (no network)", () => {
  it("returns all required listing fields for Sergey with an ordinary role and explicit privilege", async () => {
    const search = vi.fn(async () => data);
    const svc = new VehicleSearch(principal, { search }, grants, () => "development");
    expect(await svc.search("sergey-id", query, signal())).toEqual(data);
    expect(search).toHaveBeenCalledWith(query, expect.any(AbortSignal));
    expect(VEHICLE_MCP_URL).toBe("https://bot-telegram-server.replit.app/api/mcp");
  });
  it.each(["ordinary-user", "other-admin"])("denies %s before transport", async id => {
    const search = vi.fn();
    const svc = new VehicleSearch(principal, { search }, grants, () => "development");
    await expect(svc.search(id, query, signal())).rejects.toThrow("VEHICLES_FORBIDDEN");
    expect(search).not.toHaveBeenCalled();
  });
  it("fails closed for missing record, identity mismatch, missing privilege and production", async () => {
    const search = vi.fn();
    for (const lookup of [async () => undefined, async () => ({ id: "different" })]) {
      expect(await new VehicleSearch(lookup, { search }, grants, () => "development").allowed("sergey-id")).toBe(false);
    }
    expect(await new VehicleSearch(principal, { search }, grants, () => "production").allowed("sergey-id")).toBe(false);
    expect(await new VehicleSearch(principal, { search }, { decision: async () => undefined }, () => "development").allowed("sergey-id")).toBe(false);
    expect(search).not.toHaveBeenCalled();
  });
  it("honors revocation; privilege is checked again at invocation", async () => {
    let revoked = false;
    const search = vi.fn();
    const svc = new VehicleSearch(principal, { search }, {
      decision: async () => revoked ? "revoked" : "granted",
    }, () => "development");
    expect(await svc.allowed("sergey-id")).toBe(true);
    revoked = true;
    await expect(svc.search("sergey-id", query, signal())).rejects.toThrow("VEHICLES_FORBIDDEN");
    expect(search).not.toHaveBeenCalled();
  });
  it("scopes permissions to one tool and only the confirmed Dev account", async () => {
    expect(await devVehiclePermissions.decision("47704265", VEHICLE_SEARCH_PRIVILEGE)).toBe("granted");
    for (const id of ["other-admin", "ordinary", "sergey-id", "owner@example.invalid", ""])
      expect(await devVehiclePermissions.decision(id, VEHICLE_SEARCH_PRIVILEGE)).toBeUndefined();
    expect(await devVehiclePermissions.decision("47704265", "other.tool" as any)).toBeUndefined();
  });
  it("does not consult email or the admin allowlist", async () => {
    vi.stubEnv("BENCHMARK_ADMIN_EMAILS", "someone-else@example.invalid");
    const svc = new VehicleSearch(principal, { search: vi.fn() }, grants, () => "development");
    expect(await svc.allowed("sergey-id")).toBe(true);
    expect(await svc.allowed("other-admin")).toBe(false);
  });
  it("denies explicitly revoked permissions", async () => {
    const permissions = { decision: vi.fn(async () => "revoked" as const) };
    const svc = new VehicleSearch(principal, { search: vi.fn() }, permissions, () => "development");
    expect(await svc.allowed("sergey-id")).toBe(false);
  });
  it("requires OAuth by default without any network and redacts provider failure bodies", async () => {
    const fetchSpy = vi.spyOn(globalThis, "fetch");
    const svc = new VehicleSearch(principal, undefined, grants, () => "development");
    await expect(svc.search("sergey-id", query, signal())).rejects.toThrow("VEHICLES_OAUTH_REQUIRED");
    expect(fetchSpy).not.toHaveBeenCalled();
    fetchSpy.mockRestore();
    const bad = new VehicleSearch(principal, { search: async () => { throw Error("secret body"); } }, grants, () => "development");
    await expect(bad.search("sergey-id", query, signal())).rejects.toThrow(/^VEHICLES_UNAVAILABLE$/);
  });
  it.each([{ state: "GA" }, { condition: "used" }, { model: "X3" }, { make: "Audi" }])(
    "rejects broadened/changed query result %j", async change => {
      const svc = new VehicleSearch(principal, { search: async () => ({
        ...data, listings: [{ ...data.listings[0], ...change }],
      }) }, grants, () => "development");
      await expect(svc.search("sergey-id", query, signal())).rejects.toThrow("VEHICLES_SCOPE_MISMATCH");
    });
  it("does not manufacture missing price/VIN/coverage", async () => {
    const missing = { listings: [{ ...data.listings[0], price: null, vin: null, phone: null }],
      incompleteCoverage: null, coverageNote: null };
    const svc = new VehicleSearch(principal, { search: async () => missing }, grants, () => "development");
    expect(await svc.search("sergey-id", query, signal())).toEqual(missing);
  });
});
