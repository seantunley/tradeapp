/**
 * A list's automatic reloads (on focus, when the app comes back, on a timer) are skipped while nothing it shows has
 * changed (#556). A list can return the session's change version from before its first read. Otherwise the client
 * asks GET /api/changes first (answered from memory, no database read). An
 * automatic reload is skipped when the version is the one the list's last good load started with, for the same key
 * (user, acting dealership), less than FRESH_MS ago. No version (none yet, or the check failed) never skips, and a
 * reload the person asks for always loads.
 */
import type { ChangeChannel } from "./useChangeWatch";
import { apiFetch } from "@/src/api";

/** At most this long between full loads while nothing changed: a change made on another server, or a car leaving the
 *  live feed or archiving with time (no write), shows within it. */
export const FRESH_MS = 5 * 60_000;

/** This session's change version, or null when there is none. */
async function changeVersion(channel: ChangeChannel): Promise<string | null> {
  try {
    const r: any = await apiFetch("/api/changes");
    return typeof r?.[channel] === "string" ? r[channel] : null;
  } catch {
    return null;
  }
}

export type Gate = ReturnType<typeof reloadGate>;

export function reloadGate() {
  let last: { key: string; v: string; at: number } | null = null;
  const reusable = (key: string) => last?.key === key && Date.now() - last.at < FRESH_MS;
  const fresh = (key: string, v: string | null) => v !== null && last?.v === v && reusable(key);
  return {
    reusable,
    fresh,
    /** The version now (`v`, for `loaded`), and whether the last good load of `key` started at it, recently. */
    async check(key: string, channel: ChangeChannel = "version"): Promise<{ v: string | null; fresh: boolean }> {
      const v = await changeVersion(channel);
      return { v, fresh: fresh(key, v) };
    },
    /** A load of `key` that started at version `v` succeeded. */
    loaded(key: string, v: string | null) {
      last = v === null ? null : { key, v, at: Date.now() };
    },
  };
}
