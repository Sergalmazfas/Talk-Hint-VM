/** Server-only capability policy. Never sent to the client/model as authority. */
export const VEHICLE_SEARCH_PRIVILEGE = "vehicles.search" as const;
export interface VehiclePermissions {
  decision(userId: string, privilege: typeof VEHICLE_SEARCH_PRIVILEGE):
    Promise<"granted" | "revoked" | undefined>;
}

// Owner-approved existing TalkHint account, confirmed by a read-only Dev lookup.
// The email was only a discovery locator; it is NOT used to authorize requests.
// No role change, Replit-login check, runtime email lookup or admin-list fallback.
const approvedDevGrants: ReadonlyMap<string, ReadonlySet<string>> = new Map([
  ["47704265", new Set([VEHICLE_SEARCH_PRIVILEGE])],
]);

/** Replaceable by per-user grant/revoke storage later. No catalogue/admin UI now. */
export const devVehiclePermissions: VehiclePermissions = {
  async decision(userId, privilege) {
    return approvedDevGrants.get(userId)?.has(privilege) ? "granted" : undefined;
  },
};
