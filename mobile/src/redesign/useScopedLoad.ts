/**
 * A redesign screen's data (#211, reviews #233 and #237). Expo tabs stay mounted, so loading once on mount goes stale:
 * this loads when the screen gains focus, when the app comes back to the foreground, and when the signed-in user or
 * the acting dealership changes. A newer load cancels the one in flight, and data from another user or dealership is
 * never shown. A failure keeps what loaded before and reports the error, for a Retry. Economy mode (manualMonitoring)
 * skips the foreground refresh; focus and Retry still load. With `watch`, a list also reloads when the server says
 * something changed (useChangeWatch, #332); that reload counts as the person's (`auto` false), not a visit. With
 * `skipUnchanged`, for data the change version covers (cars and covers), an automatic load is skipped while nothing
 * changed since the last good one (reloadGate, #556).
 */
import { useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";
import { subscribeListInvalidation, type MutationHint, type Projection } from "./listInvalidation";
import { AppState } from "react-native";
import { useFocusEffect } from "expo-router";

import { startPhase, phaseOutcome } from "@/src/utils/performancePhases";
import type { Target } from "@/src/utils/clientPerformance";
import { authGeneration } from "@/src/context/authGeneration";
import { useReadScope } from "./useSessionLists";
import { manualMonitoring } from "@/src/features/operations/economy";
import { reloadGate } from "./reloadGate";
import { useChangeWatch } from "./useChangeWatch";

/** `auto`: started by focus, the foreground or a change of user or dealership, not by the person (Retry, a reload). */
export type Loader<T> = (signal: AbortSignal, auto: boolean, publishInitial: (value: T) => void, hint?: MutationHint) => Promise<T>;

const SKIP = Symbol("skip");

/** `key`: what the loader asks for besides the user and dealership (a timeframe, a filter), so data loaded for one
 * question is never taken as the answer to another. */
type Options<T> = { performanceTarget?: Target; projections?: readonly Projection[]; watchLocalWrites?: boolean; watch?: boolean; skipUnchanged?: boolean; key?: () => string; expiresAt?: (value: T) => number };

export function useScopedLoad<T>(load: Loader<T>, { watch = false, watchLocalWrites = false, skipUnchanged = false, key, expiresAt, projections, performanceTarget }: Options<T> = {}) {
  const { scope, generation } = useReadScope();
  const [state, setState] = useState<{ scope: string | null; data: T | null; error: string | null }>({ scope: null, data: null, error: null });
  const flight = useRef<AbortController | null>(null);
  const reconcile = useRef(false);
  const loadedKey = useRef<string | null>(null);
  const flightKey = useRef<string | null>(null);
  const loader = useRef({ load, key });
  useEffect(() => { loader.current = { load, key }; });
  const [gate] = useState(reloadGate);
  const liveScope = useRef(scope);
  useLayoutEffect(() => {
    liveScope.current = scope;
    loadedKey.current = null;
    setState((old) => old.scope === scope ? old : { scope: null, data: null, error: null });
  }, [scope]);
  useEffect(() => {
    if (!watchLocalWrites && !watch) return;
    return subscribeListInvalidation((mode) => {
      if (mode !== "clear") return;
      flight.current?.abort(); flight.current = null; reconcile.current = false;
      loadedKey.current = null;
      setState({ scope, data: null, error: "Access must be rechecked." });
    });
  }, [scope, watchLocalWrites, watch]);

  const refresh = useCallback(function runRefresh(auto: boolean, hint?: MutationHint) {
    // An automatic load (with skipUnchanged) never cancels one under way: that one, perhaps the person's, answers it
    // too (#574 review). It is checked before anything is cancelled.
    const { load: fn, key: ask } = loader.current;
    const k = `${scope}|${ask?.() ?? ""}`;
    if (flight.current && flightKey.current === k) {
      if (!auto) reconcile.current = true; // coalesce same-question change/retry into one trailing read
      return;
    }
    flight.current?.abort();
    reconcile.current = false;
    flightKey.current = k;
    const c = new AbortController();
    const current = () => !c.signal.aborted && generation === authGeneration() && liveScope.current === scope && flight.current === c;
    flight.current = c;
    const run = async () => {
      // No usable snapshot for this scope/question: never put a change-check round trip before the primary read.
      // Only a version observed BEFORE a read may certify its baseline.
      const cold = skipUnchanged && loadedKey.current === null && auto;
      const checking = skipUnchanged ? gate.check(k) : null;
      const g = cold ? null : await checking;
      if (!current() || (auto && g?.fresh)) return SKIP;
      const finish = performanceTarget && loadedKey.current === k ? startPhase(performanceTarget, "background", generation) : undefined;
      try {
      const data = await fn(c.signal, auto, (partial) => {
        if (!current()) return;
        setState((previous) => !c.signal.aborted && generation === authGeneration() &&
          (previous.scope !== scope || previous.data === null) ? { scope, data: partial, error: null } : previous);
      }, hint);
      if (!current()) { finish?.("cancelled"); return SKIP; }
      loadedKey.current = k;
      if (cold) {
        // Publish the complete primary result now, even when the baseline request is delayed.
        setState({ scope, data, error: null });
        gate.loaded(k, null);
        const baseline = await checking;
        if (!current()) return SKIP;
        // One conservative reconciliation with a baseline obtained before that next read.
        // A missing signal is never marked fresh; normal focus/watch retries remain available.
        if (baseline?.v !== null && baseline?.v !== undefined) reconcile.current = true;
      } else if (g) gate.loaded(k, g.v);
      finish?.(current() ? "ok" : "cancelled");
      return data;
      } catch (error) { finish?.(phaseOutcome(error, c.signal)); throw error; }
    };
    run().then(
      (data) => { if (data !== SKIP && current()) setState({ scope, data: data as T, error: null }); },
      (e: any) => {
        if (!current()) return;
        if (e?.cancelled || e?.name === "AbortError") return;
        gate.loaded(k, null); // a failure: the next automatic load tries again
        setState((s) => ({ scope, data: s.scope === scope && ![401, 403, 404].includes(e?.status) ? s.data : null, error: e?.message || "Couldn't load" }));
      },
    ).finally(() => {
      if (flight.current !== c) return;
      flight.current = null; flightKey.current = null;
      if (reconcile.current && !c.signal.aborted && generation === authGeneration()) {
        reconcile.current = false;
        runRefresh(false);
      }
    });
  }, [scope, generation, skipUnchanged, gate, performanceTarget]);

  useFocusEffect(useCallback(() => {
    refresh(true);
    const sub = manualMonitoring() ? null : AppState.addEventListener("change", (s) => { if (s === "active") refresh(true); });
    return () => {
      sub?.remove();
      flight.current?.abort();
      flight.current = null; flightKey.current = null; // cancelled on leaving: the next visit loads (its question may differ, see `key`)
      reconcile.current = false;
    };
  }, [refresh]));
  useChangeWatch(() => refresh(false), watch, watchLocalWrites, projections, (hint) => refresh(false, hint));
  const reload = useCallback(() => refresh(false), [refresh]);

  const mine = state.scope === scope;
  const deadline = mine && state.data !== null && expiresAt ? expiresAt(state.data) : null;
  useEffect(() => {
    if (deadline === null) return;
    const expire = () => setState((old) => old === state ? { scope, data: null, error: "Data expired. Refresh to recheck access." } : old);
    if (deadline <= Date.now()) { expire(); return; }
    const timer = setTimeout(expire, deadline - Date.now());
    return () => clearTimeout(timer);
  }, [deadline, state, scope]);
  const expired = deadline !== null && deadline <= Date.now();
  return { data: mine && !expired ? state.data : null, error: mine ? (expired ? "Data expired. Refresh to recheck access." : state.error) : null, loading: !mine, reload };
}
