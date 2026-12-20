/**
 * A redesign screen's data (#211, reviews #233 and #237). Expo tabs stay mounted, so loading once on mount goes stale:
 * this loads when the screen gains focus, when the app comes back to the foreground, and when the signed-in user or
 * the acting dealership changes. A newer load cancels the one in flight, and data from another user or dealership is
 * never shown. A failure keeps what loaded before and reports the error, for a Retry. Economy mode (manualMonitoring)
 * skips the foreground refresh; focus and Retry still load. With `watch`, a list also reloads when the server says
 * something changed (useChangeWatch, #332); that reload counts as the person's (`auto` false), not a visit. The server
 * reports a change once, so it stays owed until a read succeeds: one that replaces another (a reload, the app coming
 * back) takes it over, and when the read fails, the next healthy checks try again. With
 * `skipUnchanged`, for data the change version covers (cars and covers), an automatic load is skipped while nothing
 * changed since the last good one (reloadGate, #556).
 */
import { useCallback, useEffect, useRef, useState } from "react";
import { AppState } from "react-native";
import { useFocusEffect } from "expo-router";

import { useAuth } from "@/src/context/AuthContext";
import { manualMonitoring } from "@/src/features/operations/economy";
import { useActingDealership } from "@/src/features/groups/DealershipSwitcher";
import { reloadGate } from "./reloadGate";
import { useChangeWatch, type ChangeChannel } from "./useChangeWatch";

/** `auto`: started by focus, the foreground or a change of user or dealership, not by the person (Retry, a reload). */
export type Loader<T> = (signal: AbortSignal, auto: boolean, publishInitial: (data: T) => void, previous: T | null) => Promise<T>;

/** `key`: what the loader asks for besides the user and dealership (a timeframe, a filter), so data loaded for one
 * question is never taken as the answer to another. */
type Options<T> = {
  requestKey?: string;
  channel?: ChangeChannel; watch?: boolean; skipUnchanged?: boolean; key?: () => string; clearOnDenied?: boolean;
  /** The server version captured before ALL reads. Enables poll reuse independently of skipping focus visits. */
  versionOf?: (data: T) => string | null | undefined;
};

/** Reads tried again for one reported change, one per healthy check (~5 s apart), before it waits for Retry or a visit. */
const MISSED_TRIES = 3;

export function useScopedLoad<T>(load: Loader<T>, { requestKey, channel = "version", watch = false, skipUnchanged = false, key, clearOnDenied = false, versionOf }: Options<T> = {}) {
  const { user } = useAuth();
  const acting = useActingDealership();
  const scope = `${user?.id ?? ""}|${acting ?? ""}`;
  const [state, setState] = useState<{ scope: string | null; data: T | null; error: string | null; preview?: boolean }>({ scope: null, data: null, error: null });
  const flight = useRef<AbortController | null>(null);
  // Only a finished load for this same request can guide refresh handling. A pending poll may
  // run immediately after a successful load, before the corresponding React render.
  const finished = useRef<{ key: string; requestKey?: string; data: T } | null>(null);
  const loader = useRef({ load, key, versionOf });
  useEffect(() => { loader.current = { load, key, versionOf }; });
  const [gate] = useState(reloadGate);
  const pendingChange = useRef<string | null | undefined>(undefined);
  // A reported change no read has shown yet, and how often it was tried again. Cleared by a good read, a refusal,
  // leaving the screen and a change of user or dealership.
  const owed = useRef<{ version: string | null; tries: number } | null>(null);

  const refresh = useCallback(function refresh(auto: boolean, observed?: string | null, tries = 0, retry?: Loader<T>) {
    // An automatic load (with skipUnchanged) never cancels one under way: that one, perhaps the person's, answers it
    // too (#574 review). It is checked before anything is cancelled.
    if (auto && skipUnchanged && flight.current) return;
    const { load: fn, key: ask, versionOf: version } = loader.current;
    const k = `${scope}|${ask?.() ?? ""}`;
    if (finished.current?.key !== k || finished.current.requestKey !== requestKey) finished.current = null;
    if (version && observed !== undefined) {
      // A slow first load must not be cancelled by the first poll. Compare once the read finishes.
      if (flight.current) { pendingChange.current = observed; return; }
      if (gate.fresh(k, observed)) { owed.current = null; return; }
    }
    // What this read should show: the change that started it, or what the read it replaces was told about or owed.
    if (observed !== undefined) owed.current = { version: observed, tries };
    else if (pendingChange.current !== undefined) owed.current = { version: pendingChange.current, tries: 0 };
    pendingChange.current = undefined;
    flight.current?.abort();
    const c = new AbortController();
    flight.current = c;
    const run = async () => {
      // Versioned lists only need a preflight when a warm visit could reuse the existing result.
      const check = skipUnchanged && (!version || (auto && gate.reusable(k)));
      const g = check ? await gate.check(k, channel) : null;
      if (c.signal.aborted) return;
      if (auto && g?.fresh) { owed.current = null; return; }
      const data = await (retry ?? fn)(c.signal, auto, partial => {
        if (c.signal.aborted) return;
        // This preview can replace the only complete snapshot. A switch back must reload even at the same version.
        gate.loaded(k, null);
        // Successive parts of an initial load can arrive independently. Keep a completed result during refresh.
        setState(previous => previous.scope === scope && previous.data !== null && !previous.preview
          ? previous : { scope, data: partial, error: null, preview: true });
      }, finished.current?.data ?? null);
      if (c.signal.aborted) return;
      owed.current = null;
      finished.current = { key: k, requestKey, data };
      if (version || skipUnchanged) gate.loaded(k, (version ? version(data) : g?.v) ?? null);
      setState({ scope, data, error: null });
    };
    run().catch((e: any) => {
      if (c.signal.aborted) return;
      c.abort(); // Stop sibling requests when one required read fails.
      gate.loaded(k, null); // a failure: the next automatic load tries again
      // The watcher won't report this change again. Only a server or network fault is tried again, never a refusal.
      const due = pendingChange.current !== undefined ? { version: pendingChange.current, tries: 0 } : owed.current;
      owed.current = due && due.tries < MISSED_TRIES && (!e?.status || e.status >= 500)
        ? { version: due.version, tries: due.tries + 1 } : null;
      const denied = clearOnDenied && [401, 403, 404].includes(e?.status);
      if (denied) finished.current = null;
      setState((s) => ({ scope, data: s.scope === scope && !denied ? s.data : null, error: e?.message || "Couldn't load" }));
    }).finally(() => {
      if (flight.current !== c) return;
      flight.current = null;
      const pending = pendingChange.current;
      pendingChange.current = undefined;
      if (!c.signal.aborted && pending !== undefined) refresh(false, pending);
    });
  }, [scope, requestKey, skipUnchanged, gate, clearOnDenied, channel]);

  useFocusEffect(useCallback(() => {
    refresh(true);
    const sub = manualMonitoring() ? null : AppState.addEventListener("change", (s) => { if (s === "active") refresh(true); });
    return () => {
      sub?.remove();
      flight.current?.abort();
      flight.current = null; // cancelled on leaving: the next visit loads (its question may differ, see `key`)
      pendingChange.current = undefined;
      owed.current = null;
    };
  }, [refresh, requestKey]));
  useChangeWatch(v => refresh(false, v), watch, healthy => {
    if (healthy && owed.current && !flight.current) refresh(false, owed.current.version, owed.current.tries);
  }, !!versionOf, channel);
  const reload = useCallback(() => refresh(false), [refresh]);
  // Retry one failed part through the same cancellation, version and permission checks as a whole read.
  const retryWith = useCallback((read: Loader<T>) => refresh(false, undefined, 0, read), [refresh]);

  const mine = state.scope === scope;
  return { data: mine ? state.data : null, error: mine ? state.error : null, loading: !mine, reload, retryWith };
}
