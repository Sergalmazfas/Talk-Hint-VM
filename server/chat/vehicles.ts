import { z } from "zod";
import { ChatError } from "./contracts";
import { devVehiclePermissions, VEHICLE_SEARCH_PRIVILEGE, type VehiclePermissions } from "./vehiclePermissions";
export type { VehiclePermissions } from "./vehiclePermissions";

export const VEHICLE_MCP_URL = "https://bot-telegram-server.replit.app/api/mcp";
// Local bridge contract, NOT an assertion about the protected upstream schema.
export const vehicleQuery = z.object({
  make: z.string().trim().min(1).max(60),
  model: z.string().trim().min(1).max(80),
  condition: z.enum(["new", "used"]),
  state: z.string().regex(/^[A-Z]{2}$/),
}).strict();
export const VEHICLE_TOOL = {
  type: "function" as const, name: "search_vehicles",
  description: "Read vehicle listings in exactly the requested US state. Never broaden geography or condition. No contacting dealers.",
  parameters: { type: "object", additionalProperties: false,
    required: ["make", "model", "condition", "state"], properties: {
      make: { type: "string" }, model: { type: "string" },
      condition: { type: "string", enum: ["new", "used"] },
      state: { type: "string", description: "Exact two-letter US state, e.g. FL" },
    } }, strict: true,
};
const listing = z.object({
  make: z.string(), model: z.string(), condition: z.enum(["new", "used"]),
  state: z.string(), price: z.number().nonnegative().nullable(), vin: z.string().nullable(),
  dealer: z.string().nullable(), phone: z.string().nullable(), url: z.string().url().nullable(),
});
const result = z.object({
  listings: z.array(listing).max(100),
  incompleteCoverage: z.boolean().nullable(),
  coverageNote: z.string().max(2000).nullable(),
});
export interface VehiclePrincipal { id: string }
export interface VehicleTransport {
  search(query: z.infer<typeof vehicleQuery>, signal: AbortSignal): Promise<unknown>;
}
class AwaitingOAuth implements VehicleTransport {
  async search(): Promise<never> {
    // No network, password forwarding, API-key fallback, or OAuth bypass.
    throw new ChatError("VEHICLES_OAUTH_REQUIRED", 503);
  }
}
export class VehicleSearch {
  constructor(
    private principal: (userId: string) => Promise<VehiclePrincipal | undefined>,
    private transport: VehicleTransport = new AwaitingOAuth(),
    private permissions: VehiclePermissions = devVehiclePermissions,
    private environment = () => process.env.NODE_ENV,
  ) {}
  async allowed(userId: string) {
    if (this.environment() !== "development" || !userId) return false;
    const user = await this.principal(userId);
    if (!user || user.id !== userId) return false;
    return await this.permissions.decision(user.id, VEHICLE_SEARCH_PRIVILEGE) === "granted";
  }
  async search(userId: string, raw: unknown, signal: AbortSignal) {
    if (!await this.allowed(userId)) throw new ChatError("VEHICLES_FORBIDDEN", 403);
    signal.throwIfAborted();
    const query = vehicleQuery.parse(raw);
    try {
      const parsed = result.parse(await this.transport.search(query, signal));
      signal.throwIfAborted();
      // Never silently widen FL -> nationwide or new -> used.
      if (parsed.listings.some(x => x.state !== query.state || x.condition !== query.condition
        || x.make.toLowerCase() !== query.make.toLowerCase() || x.model.toLowerCase() !== query.model.toLowerCase()))
        throw new ChatError("VEHICLES_SCOPE_MISMATCH", 502);
      return parsed;
    } catch (e) {
      if (signal.aborted) throw e;
      if (e instanceof ChatError && ["VEHICLES_OAUTH_REQUIRED", "VEHICLES_SCOPE_MISMATCH"].includes(e.code)) throw e;
      // Provider bodies/credentials must never reach model, client or logs.
      throw new ChatError("VEHICLES_UNAVAILABLE", 503);
    }
  }
}
