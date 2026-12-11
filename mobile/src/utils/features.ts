/**
 * Modules the server has switched on (GET /api/app-config `features`), e.g. TradeAPP Rewards (#440).
 *
 * - Fail closed: off while loading, and off when the server can't be reached, answers with an error or takes longer
 *   than TIMEOUT_MS (tried again at the next check).
 * - Kept current: a server answer is reused for TTL_MS, then asked again when a screen mounts or the app or tab comes
 *   back to the front, so switching a module on or off on the server reaches open apps without a reload.
 * - One shared state: every mounted screen is told of a change at once.
 *
 * Read with plain fetch, not apiFetch: it needs no session, and tests that queue apiFetch replies never see it.
 */
import { useSyncExternalStore } from "react";
import { AppState } from "react-native";

export type Features = { rewards: boolean; tradingDesk: boolean };
export type FeatureState = Features & { loaded: boolean };
export const TTL_MS = 5 * 60_000;
export const TIMEOUT_MS = 8_000;

let state: FeatureState = { rewards: false, tradingDesk: false, loaded: false };
let answeredAt = 0; // when the server last answered; 0: never, or the last check failed
let loading: Promise<FeatureState> | null = null;
const listeners = new Set<() => void>();

function publish(next: FeatureState) {
  if (next.rewards === state.rewards && next.tradingDesk === state.tradingDesk && next.loaded === state.loaded) return;
  state = next; // a new object only on a change, as useSyncExternalStore needs
  listeners.forEach((l) => l());
}

/** Ask the server unless its last answer is younger than TTL_MS (`force`: ask anyway). */
export function refreshFeatures(force = false): Promise<FeatureState> {
  if (!force && answeredAt && Date.now() - answeredAt < TTL_MS) return Promise.resolve(state);
  loading ??= (async () => {
    const abort = new AbortController();
    const timer = setTimeout(() => abort.abort(), TIMEOUT_MS);
    try {
      const base = (process.env.EXPO_PUBLIC_BACKEND_URL || "").replace(/\/$/, "");
      const res = await fetch(`${base}/api/app-config`, { signal: abort.signal });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const cfg = await res.json();
      answeredAt = Date.now();
      publish({ rewards: cfg?.features?.rewards === true, tradingDesk: cfg?.features?.trading_desk === true, loaded: true });
    } catch {
      answeredAt = 0;
      publish({ rewards: false, tradingDesk: false, loaded: true }); // fail closed
    } finally {
      clearTimeout(timer);
      loading = null;
    }
    return state;
  })();
  return loading;
}

function subscribe(onChange: () => void): () => void {
  listeners.add(onChange);
  void refreshFeatures();
  const onFront = AppState.addEventListener("change", (s) => { if (s === "active") void refreshFeatures(); });
  const doc = typeof document !== "undefined" ? document : null;
  const onVisible = () => { if (doc?.visibilityState === "visible") void refreshFeatures(); };
  doc?.addEventListener?.("visibilitychange", onVisible);
  return () => {
    listeners.delete(onChange);
    onFront.remove();
    doc?.removeEventListener?.("visibilitychange", onVisible);
  };
}

/** The switched-on modules, kept current (see the module note). `loaded`: the server has been asked, so "off" is an
 *  answer rather than "not known yet". */
export function useFeatures(): FeatureState {
  return useSyncExternalStore(subscribe, () => state, () => state);
}
