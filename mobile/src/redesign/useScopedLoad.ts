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
export type Loader<T> = (signal: AbortSignal, auto: boolean, publishInitial: (data: T) => void) => Promise<T>;

const SKIP = Symbol("skip");

/** `key`: what the loader asks for besides the user and dealership (a timeframe, a filter), so data loaded for one
 * question is never taken as the answer to another. */
type Options = { watch?: boolean; skipUnchanged?: boolean; key?: () => string; clearOnDenied?: boolean; immediateColdRead?: boolean };

export function useScopedLoad<T>(load: Loader<T>, { watch = false, skipUnchanged = false, key, clearOnDenied = false, immediateColdRead = false }: Options = {}) {
  const { user } = useAuth();
  const acting = useActingDealership();
  const scope = `${user?.id ?? ""}|${acting ?? ""}`;
  const [state, setState] = useState<{ scope: string | null; data: T | null; error: string | null }>({ scope: null, data: null, error: null });
  const flight = useRef<AbortController | null>(null);
  const loader = useRef({ load, key });
  useEffect(() => { loader.current = { load, key }; });
  const [gate] = useState(reloadGate);
  const lastComplete = useRef<string | null>(null);

  const refresh = useCallback((auto: boolean) => {
    // An automatic load (with skipUnchanged) never cancels one under way: that one, perhaps the person's, answers it
    // too (#574 review). It is checked before anything is cancelled.
    if (auto && skipUnchanged && flight.current) return;
    flight.current?.abort();
    const c = new AbortController();
    flight.current = c;
    const { load: fn, key: ask } = loader.current; // the loader and its question, from the same render
    const k = `${scope}|${ask?.() ?? ""}`;
    const run = async () => {
      // An initial Home read has nothing to reuse. Only a version observed before a later read can certify it.
      const cold = immediateColdRead && lastComplete.current !== k;
      const g = skipUnchanged && !cold ? await gate.check(k) : null;
      if (c.signal.aborted) return SKIP;
      if (auto && g?.fresh) return SKIP;
      const data = await fn(c.signal, auto, partial => {
        if (!c.signal.aborted) setState(previous => previous.scope === scope && previous.data !== null
          ? previous : { scope, data: partial, error: null });
      });
      if (!c.signal.aborted) {
        lastComplete.current = k;
        if (skipUnchanged) gate.loaded(k, g?.v ?? null);
      }
      return data;
    };
    run().then(
      (data) => { if (data !== SKIP && !c.signal.aborted) setState({ scope, data: data as T, error: null }); },
      (e: any) => {
        if (c.signal.aborted) return;
        c.abort(); // Stop sibling requests when one required read fails.
        gate.loaded(k, null); // a failure: the next automatic load tries again
        const denied = clearOnDenied && [401, 403, 404].includes(e?.status);
        setState((s) => ({ scope, data: s.scope === scope && !denied ? s.data : null, error: e?.message || "Couldn't load" }));
      },
    ).finally(() => { if (flight.current === c) flight.current = null; });
  }, [scope, skipUnchanged, gate, clearOnDenied, immediateColdRead]);

  useFocusEffect(useCallback(() => {
    refresh(true);
    const sub = manualMonitoring() ? null : AppState.addEventListener("change", (s) => { if (s === "active") refresh(true); });
    return () => {
      sub?.remove();
      flight.current?.abort();
      flight.current = null; // cancelled on leaving: the next visit loads (its question may differ, see `key`)
    };
  }, [refresh]));
  useChangeWatch(() => refresh(false), watch);
  const reload = useCallback(() => refresh(false), [refresh]);

  const mine = state.scope === scope;
  return { data: mine ? state.data : null, error: mine ? state.error : null, loading: !mine, reload };
}
