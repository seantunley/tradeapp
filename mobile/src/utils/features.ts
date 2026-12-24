/**
 * Modules the server has switched on (GET /api/app-config `features`), e.g. TradeAPP Rewards (#440).
 *
 * - Fail closed: off while loading, and off when the server can't be reached, answers with an error or takes longer
 *   than TIMEOUT_MS (tried again at the next check).
 * - Kept current: a server answer is reused for TTL_MS, then asked again when a screen mounts or the app or tab comes
 *   back to the front, so switching a module on or off on the server reaches open apps without a reload.
 * - One shared state: every mounted screen is told of a change at once.
 *
 * `feedDays` is not a switch: it says the server keeps a car's own days in the live feed (#1063). A failed check says
 * nothing about that, so it keeps the last answer; feedDaysConfirmed asks again before a dealer's number is sent.
 *
 * `billingOff` is the opposite way round (#924): true only when the server says billing is off. Unknown (an older
 * server, or a failed check) counts as on, so the billing account is still asked for and an on-hold notice is never
 * hidden by a failed settings read.
 *
 * Read with plain fetch, not apiFetch: it needs no session, and tests that queue apiFetch replies never see it.
 */
import { useSyncExternalStore } from "react";
import { AppState } from "react-native";
import { readAppConfig, APP_CONFIG_TIMEOUT_MS } from "./appConfig";

export type Features = { rewards: boolean; tradingDesk: boolean; feedDays: boolean; billingOff: boolean };
export type FeatureState = Features & { loaded: boolean };
export const TTL_MS = 5 * 60_000;
export const TIMEOUT_MS = APP_CONFIG_TIMEOUT_MS;

let state: FeatureState = { rewards: false, tradingDesk: false, feedDays: false, billingOff: false, loaded: false };
let answeredAt = 0; // when the server last answered; 0: never, or the last check failed
let loading: Promise<FeatureState> | null = null;
const listeners = new Set<() => void>();

function publish(next: FeatureState) {
  if (next.rewards === state.rewards && next.tradingDesk === state.tradingDesk && next.feedDays === state.feedDays && next.billingOff === state.billingOff
    && next.loaded === state.loaded) return;
  state = next; // a new object only on a change, as useSyncExternalStore needs
  listeners.forEach((l) => l());
}

const read = (features?: Record<string, boolean | undefined>): FeatureState => ({ rewards: features?.rewards === true,
  tradingDesk: features?.trading_desk === true, feedDays: features?.feed_days === true, billingOff: features?.billing === false, loaded: true });

/** The switches as they came with the session (#1444): a server answer like any other. */
export function seedFeatures(features: Record<string, boolean | undefined>) {
  answeredAt = Date.now();
  publish(read(features));
}

/** Ask the server unless its last answer is younger than TTL_MS (`force`: ask anyway). */
export function refreshFeatures(force = false): Promise<FeatureState> {
  if (!force && answeredAt && Date.now() - answeredAt < TTL_MS) return Promise.resolve(state);
  loading ??= (async () => {
    try {
      const cfg = await readAppConfig();
      answeredAt = Date.now();
      publish(read(cfg?.features));
    } catch {
      answeredAt = 0;
      publish({ rewards: false, tradingDesk: false, feedDays: state.feedDays, billingOff: false, loaded: true }); // fail closed
    } finally {
      loading = null;
    }
    return state;
  })();
  return loading;
}

/** Whether the server, asked now, says it keeps a car's own days (#1063). False when it can't be asked. */
export const feedDaysConfirmed = async () => (await refreshFeatures(true)).feedDays && answeredAt > 0;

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
