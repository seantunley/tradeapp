/**
 * Modules the server has switched on (GET /api/app-config `features`), e.g. TradeAPP Rewards (#440). Off until the
 * server says otherwise: nothing shows while it loads, or when the server can't be reached (tried again next time).
 * Read with plain fetch, not apiFetch: it needs no session, and tests that queue apiFetch replies never see it.
 */
import { useEffect, useState } from "react";

export type Features = { rewards: boolean };
const OFF: Features = { rewards: false };
let known: Features | null = null;
let loading: Promise<Features> | null = null;

export function loadFeatures(): Promise<Features> {
  if (known) return Promise.resolve(known);
  loading ??= (async () => {
    try {
      const res = await fetch(`${(process.env.EXPO_PUBLIC_BACKEND_URL || "").replace(/\/$/, "")}/api/app-config`);
      const cfg = res.ok ? await res.json() : null;
      if (!cfg) return OFF;
      known = { rewards: cfg?.features?.rewards === true };
      return known;
    } catch {
      return OFF;
    } finally {
      loading = null;
    }
  })();
  return loading;
}

/** The switched-on modules; re-renders once they are known. `loaded`: the server has answered (or couldn't be
 *  reached), so "off" is final for now rather than "not known yet". */
export function useFeatures(): Features & { loaded: boolean } {
  const [state, setState] = useState({ ...(known ?? OFF), loaded: known !== null });
  useEffect(() => {
    let live = true;
    void loadFeatures().then((f) => { if (live) setState({ ...f, loaded: true }); });
    return () => { live = false; };
  }, []);
  return state;
}
