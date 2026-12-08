/**
 * A redesign screen's data (#211, reviews #233 and #237). Expo tabs stay mounted, so loading once on mount goes stale:
 * this loads when the screen gains focus, when the app comes back to the foreground, and when the signed-in user or
 * the acting dealership changes. A newer load cancels the one in flight, and data from another user or dealership is
 * never shown. A failure keeps what loaded before and reports the error, for a Retry. Economy mode (manualMonitoring)
 * skips the foreground refresh; focus and Retry still load. With `watch`, a list also reloads when the server says
 * something changed (useChangeWatch, #332); that reload counts as the person's (`auto` false), not a visit.
 */
import { useCallback, useEffect, useRef, useState } from "react";
import { AppState } from "react-native";
import { useFocusEffect } from "expo-router";

import { useAuth } from "@/src/context/AuthContext";
import { manualMonitoring } from "@/src/features/operations/economy";
import { useActingDealership } from "@/src/features/groups/DealershipSwitcher";
import { useChangeWatch } from "./useChangeWatch";

/** `auto`: started by focus, the foreground or a change of user or dealership, not by the person (Retry, a reload). */
export type Loader<T> = (signal: AbortSignal, auto: boolean) => Promise<T>;

export function useScopedLoad<T>(load: Loader<T>, { watch = false }: { watch?: boolean } = {}) {
  const { user } = useAuth();
  const acting = useActingDealership();
  const scope = `${user?.id ?? ""}|${acting ?? ""}`;
  const [state, setState] = useState<{ scope: string | null; data: T | null; error: string | null }>({ scope: null, data: null, error: null });
  const flight = useRef<AbortController | null>(null);
  const loader = useRef(load);
  useEffect(() => { loader.current = load; });

  const refresh = useCallback((auto: boolean) => {
    flight.current?.abort();
    const c = new AbortController();
    flight.current = c;
    loader.current(c.signal, auto).then(
      (data) => { if (!c.signal.aborted) setState({ scope, data, error: null }); },
      (e: any) => {
        if (!c.signal.aborted) setState((s) => ({ scope, data: s.scope === scope ? s.data : null, error: e?.message || "Couldn't load" }));
      },
    );
  }, [scope]);

  useFocusEffect(useCallback(() => {
    refresh(true);
    const sub = manualMonitoring() ? null : AppState.addEventListener("change", (s) => { if (s === "active") refresh(true); });
    return () => { sub?.remove(); flight.current?.abort(); };
  }, [refresh]));
  useChangeWatch(() => refresh(false), watch);

  const mine = state.scope === scope;
  return { data: mine ? state.data : null, error: mine ? state.error : null, loading: !mine, reload: () => refresh(false) };
}
