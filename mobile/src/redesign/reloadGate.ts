/**
 * A list's automatic reloads (on focus, when the app comes back, on a timer) are skipped while nothing it shows has
 * changed (#556). Before each load the list asks GET /api/changes (answered from the server's memory, no database
 * read) for this session's change version (core/live_changes: every write to a car or a cover changes it). An
 * automatic reload is skipped when the version is the one the list's last good load started with, for the same key
 * (user, acting dealership), less than FRESH_MS ago. No version (none yet, or the check failed) never skips, and a
 * reload the person asks for, or one a change signal starts, always loads.
 */
import { authGeneration } from "@/src/context/authGeneration";
import { readChangeVersion } from "./readChangeVersion";

/** At most this long between full loads while nothing changed: a change made on another server, or a car leaving the
 *  live feed or archiving with time (no write), shows within it. */
export const FRESH_MS = 5 * 60_000;

/** This session's change version, or null when there is none. */
async function changeVersion(): Promise<string | null> {
  try {
    const g = authGeneration();
    const version = await readChangeVersion(g);
    return g === authGeneration() && typeof version === "string" ? version : null;
  } catch {
    return null;
  }
}

export type Gate = ReturnType<typeof reloadGate>;

export function reloadGate() {
  let last: { key: string; v: string; at: number } | null = null;
  return {
    /** The version now (`v`, for `loaded`), and whether the last good load of `key` started at it, recently. */
    async check(key: string): Promise<{ v: string | null; fresh: boolean }> {
      const v = await changeVersion();
      return { v, fresh: v !== null && last?.key === key && last.v === v && Date.now() - last.at < FRESH_MS };
    },
    /** A load of `key` that started at version `v` succeeded. */
    loaded(key: string, v: string | null) {
      last = v === null ? null : { key, v, at: Date.now() };
    },
  };
}
