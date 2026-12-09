import type { User } from "./AuthContext";

/** Only authorization dimensions; a profile-picture/name edit does not invalidate business data. */
export function readPermissions(user: User | null) {
  return JSON.stringify([user?.id ?? null, user?.role, user?.active, user?.is_manager,
    user?.is_cover_agent, user?.is_pricing_agent, user?.dealership_id,
    [...(user?.dealership_ids ?? [])].sort(), user?.dealer_group?.id,
    (user?.dealer_group?.dealerships ?? []).map((d) => d.id).sort()]);
}
