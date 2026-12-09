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
import { useCallback, useEffect, useRef, useState } from "react";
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
export type Loader<T> = (signal: AbortSignal, auto: boolean, publishInitial: (value: T) => void) => Promise<T>;

const SKIP = Symbol("skip");

/** `key`: what the loader asks for besides the user and dealership (a timeframe, a filter), so data loaded for one
 * question is never taken as the answer to another. */
type Options = { performanceTarget?: Target; watchLocalWrites?: boolean; watch?: boolean; skipUnchanged?: boolean; key?: () => string };

export function useScopedLoad<T>(load: Loader<T>, { watch = false, watchLocalWrites = false, skipUnchanged = false, key, performanceTarget }: Options = {}) {
  const { scope, generation } = useReadScope();
  const [state, setState] = useState<{ scope: string | null; data: T | null; error: string | null }>({ scope: null, data: null, error: null });
  const flight = useRef<AbortController | null>(null);
  const reconcile = useRef(false);
  const loader = useRef({ load, key });
  useEffect(() => { loader.current = { load, key }; });
  const [gate] = useState(reloadGate);
  const lastLoaded = useRef<string | null>(null);

  const refresh = useCallback(function runRefresh(auto: boolean) {
    // An automatic load (with skipUnchanged) never cancels one under way: that one, perhaps the person's, answers it
    // too (#574 review). It is checked before anything is cancelled.
    if (auto && flight.current) return;
    if (!auto && !skipUnchanged && flight.current && !loader.current.key) {
      reconcile.current = true; // one trailing reload after a change during an in-flight read
      return;
    }
    flight.current?.abort();
    const c = new AbortController();
    const current = () => !c.signal.aborted && generation === authGeneration() && flight.current === c;
    flight.current = c;
    const { load: fn, key: ask } = loader.current; // the loader and its question, from the same render
    const k = `${scope}|${ask?.() ?? ""}`;
    const run = async () => {
      const g = skipUnchanged ? await gate.check(k) : null;
      if (!current() || (auto && g?.fresh)) return SKIP;
      const finish = performanceTarget && lastLoaded.current === scope ? startPhase(performanceTarget, "background", generation) : undefined;
      try {
      const data = await fn(c.signal, auto, (partial) => {
        if (!current()) return;
        setState((previous) => !c.signal.aborted && generation === authGeneration() &&
          (previous.scope !== scope || previous.data === null) ? { scope, data: partial, error: null } : previous);
      });
      if (g && current()) gate.loaded(k, g.v);
      if (current()) lastLoaded.current = scope;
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
        setState((s) => ({ scope, data: s.scope === scope && e?.status !== 401 && e?.status !== 403 ? s.data : null, error: e?.message || "Couldn't load" }));
      },
    ).finally(() => {
      if (flight.current !== c) return;
      flight.current = null;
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
      flight.current = null; // cancelled on leaving: the next visit loads (its question may differ, see `key`)
      reconcile.current = false;
    };
  }, [refresh]));
  useChangeWatch(() => refresh(false), watch, watchLocalWrites);
  const reload = useCallback(() => refresh(false), [refresh]);

  const mine = state.scope === scope;
  return { data: mine ? state.data : null, error: mine ? state.error : null, loading: !mine, reload };
}
