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

import { useAuth } from "@/src/context/AuthContext";
import { manualMonitoring } from "@/src/features/operations/economy";
import { useActingDealership } from "@/src/features/groups/DealershipSwitcher";
import { reloadGate } from "./reloadGate";
import { useChangeWatch } from "./useChangeWatch";

/** `auto`: started by focus, the foreground or a change of user or dealership, not by the person (Retry, a reload). */
export type Loader<T> = (signal: AbortSignal, auto: boolean) => Promise<T>;

const SKIP = Symbol("skip");

export function useScopedLoad<T>(load: Loader<T>, { watch = false, skipUnchanged = false }: { watch?: boolean; skipUnchanged?: boolean } = {}) {
  const { user } = useAuth();
  const acting = useActingDealership();
  const scope = `${user?.id ?? ""}|${acting ?? ""}`;
  const [state, setState] = useState<{ scope: string | null; data: T | null; error: string | null }>({ scope: null, data: null, error: null });
  const flight = useRef<AbortController | null>(null);
  const loader = useRef(load);
  useEffect(() => { loader.current = load; });
  const [gate] = useState(reloadGate);

  const refresh = useCallback((auto: boolean) => {
    flight.current?.abort();
    const c = new AbortController();
    flight.current = c;
    const run = async () => {
      const g = skipUnchanged ? await gate.check(scope) : null;
      if (auto && g?.fresh) return SKIP;
      const data = await loader.current(c.signal, auto);
      if (g && !c.signal.aborted) gate.loaded(scope, g.v);
      return data;
    };
    run().then(
      (data) => { if (data !== SKIP && !c.signal.aborted) setState({ scope, data: data as T, error: null }); },
      (e: any) => {
        if (c.signal.aborted) return;
        gate.loaded(scope, null); // a failure: the next automatic load tries again
        setState((s) => ({ scope, data: s.scope === scope ? s.data : null, error: e?.message || "Couldn't load" }));
      },
    );
  }, [scope, skipUnchanged, gate]);

  useFocusEffect(useCallback(() => {
    refresh(true);
    const sub = manualMonitoring() ? null : AppState.addEventListener("change", (s) => { if (s === "active") refresh(true); });
    return () => { sub?.remove(); flight.current?.abort(); };
  }, [refresh]));
  useChangeWatch(() => refresh(false), watch);
  const reload = useCallback(() => refresh(false), [refresh]);

  const mine = state.scope === scope;
  return { data: mine ? state.data : null, error: mine ? state.error : null, loading: !mine, reload };
}
