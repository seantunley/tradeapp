/**
 * A list's automatic reloads (on focus, when the app comes back, on a timer) are skipped while nothing it shows has
 * changed (#556). A list can return the session's change version from before its first read. Otherwise the client
 * asks GET /api/changes first. Shared deployments verify the session in PostgreSQL on each poll.
 * Single-instance deployments answer this check from memory. An
 * automatic reload is skipped when the version is the one the list's last good load started with, for the same key
 * (user, acting dealership), less than FRESH_MS ago. No version (none yet, or the check failed) never skips, and a
 * reload the person asks for always loads.
 */
import type { ChangeChannel } from "./useChangeWatch";
import { apiFetch, committedWriteVersion } from "@/src/api";
import { authGeneration } from "@/src/context/authGeneration";

/** At most this long between full loads while nothing changed: a change made on another server, or a car leaving the
 *  live feed or archiving with time (no write), shows within it. */
export const FRESH_MS = 5 * 60_000;

// Several panels on a single screen check different channels together. One
// response contains them all. Join only during the same synchronous turn so
// a later focus, retry or poll never adopts a request already on the wire.
let batch: { generation: number; write: number; request: Promise<any> } | undefined;

async function changeVersion(channel: ChangeChannel): Promise<string | null> {
  try {
    const generation = authGeneration();
    const write = committedWriteVersion;
    if (!batch || batch.generation !== generation || batch.write !== write) {
      const started = { generation, write, request: apiFetch("/api/changes", { generation }) };
      batch = started;
      void Promise.resolve().then(() => { if (batch === started) batch = undefined; });
    }
    const r = await batch.request;
    if (generation !== authGeneration() || write !== committedWriteVersion) return null;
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
