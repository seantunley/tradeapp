import React, { createContext, useCallback, useContext, useEffect, useState, useSyncExternalStore } from "react";
import { AppState } from "react-native";

import { apiFetch } from "@/src/api";
import { authGeneration, subscribeAuthGeneration } from "@/src/context/authGeneration";
import { useAuth } from "@/src/context/AuthContext";
import { startDesk, type DeskAccess as Access } from "@/src/features/session/start";
import { useFeatures } from "@/src/utils/features";
import { useScopeKey } from "../useScopeKey";

const denied: Access = { receiving: false, giving: false };
const DeskAccess = createContext({ ...denied, loading: false, error: false, retry: () => {} });

export function useTradingDeskAccess() {
  return useContext(DeskAccess);
}

export function TradingDeskAccess({ children }: { children: React.ReactNode }) {
  const { user } = useAuth();
  const features = useFeatures();
  const generation = useSyncExternalStore(subscribeAuthGeneration, authGeneration, authGeneration);
  const scope = JSON.stringify([useScopeKey(), generation]);
  const enabled = user?.role === "dealer" && features.tradingDesk === true;
  const [request, setRequest] = useState(0);
  const [state, setState] = useState<{ scope: string; access: Access; error: boolean } | null>(null);
  // What the session answer said, until this screen's own first check: null once it is old or the session changed.
  const [came, setCame] = useState(() => ({ scope, access: startDesk(generation) }));
  if (came.scope !== scope) setCame({ scope, access: startDesk(generation) });
  const seeded = came.scope === scope && came.access !== null;
  const retry = useCallback(() => setRequest(previous => previous + 1), []);

  if (!enabled && state) setState(null);
  useEffect(() => {
    if (!enabled) return;
    let flight: AbortController | undefined;
    const check = () => {
      // Share only a pending request for the current foreground visit.
      if (flight || generation !== authGeneration()) return;
      const controller = new AbortController();
      flight = controller;
      void apiFetch("/api/trading-desk/access", { signal: controller.signal, generation }).then((result) => {
        if (!controller.signal.aborted && generation === authGeneration()) setState({ scope, access: { receiving: result?.receiving === true, giving: result?.giving === true }, error: false });
      }, (error: { status?: number } | undefined) => {
        if (controller.signal.aborted || generation !== authGeneration()) return;
        const lost = error?.status === 401 || error?.status === 403 || error?.status === 404;
        setState(previous => ({ scope, access: !lost && previous?.scope === scope ? previous.access : denied, error: true }));
      }).finally(() => { if (flight === controller) flight = undefined; });
    };
    if (!seeded || request) check(); // the session answer is this check (#1444); Retry and the foreground ask again
    const foreground = AppState.addEventListener("change", state => {
      if (state === "active") check();
      else {
        // Returning after a real background transition always needs a fresh decision.
        flight?.abort();
        flight = undefined;
      }
    });
    return () => { flight?.abort(); foreground.remove(); };
  }, [enabled, request, scope, generation, seeded]);

  const current = !enabled ? null : state?.scope === scope ? state : seeded ? { access: came.access!, error: false } : null;
  return <DeskAccess.Provider value={{ ...(current?.access ?? denied), error: current?.error ?? false,
    loading: user?.role === "dealer" && (!features.loaded || (enabled && !current)), retry }}>{children}</DeskAccess.Provider>;
}
