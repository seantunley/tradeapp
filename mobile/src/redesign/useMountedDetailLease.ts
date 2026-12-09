/** Mounted detail lifecycle, not a full-record cache. Retain the last checked
 * record only until the upstream read's 120s deadline. A lost permission signal
 * clears it immediately. Refresh only while focused/visible, once per lease.
 */
import { useCallback, useEffect, useLayoutEffect, useRef } from "react";
import { AppState, Platform } from "react-native";
import { useFocusEffect } from "expo-router";
import { subscribeListInvalidation } from "./listInvalidation";
import { READ_MAX_AGE_MS } from "./sessionReadStore";

export const DETAIL_REAUTHORIZE_MS = 90_000;

function visible() {
  if (Platform.OS === "web") return (typeof document === "undefined" || document.visibilityState !== "hidden") &&
    (typeof navigator === "undefined" || navigator.onLine !== false);
  return AppState.currentState !== "background" && AppState.currentState !== "inactive";
}

export function useMountedDetailLease(enabled: boolean, key: string | null, at: number | null,
    renew: () => void, clear: () => void) {
  const latest = useRef({ at, renew, clear });
  useLayoutEffect(() => { latest.current = { at, renew, clear }; });
  const focused = useRef(false);
  const requested = useRef<number | null>(null);
  const pending = useRef(false);
  const expired = useRef<number | null>(null);
  useLayoutEffect(() => { requested.current = null; pending.current = false; expired.current = null; }, [key, enabled]);
  const check = useCallback(() => {
    if (!enabled || !key) return;
    const start = latest.current.at;
    if (start !== null && Date.now() - start >= READ_MAX_AGE_MS && expired.current !== start) {
      expired.current = start;
      pending.current = true;
      latest.current.clear();
    }
    if (!focused.current || !visible()) return;
    if (pending.current) {
      pending.current = false;
      requested.current = start;
      latest.current.renew();
    } else if (start !== null && Date.now() - start >= DETAIL_REAUTHORIZE_MS && requested.current !== start) {
      requested.current = start;
      latest.current.renew();
    }
  }, [enabled, key]);
  useFocusEffect(useCallback(() => {
    if (!enabled || !key) return;
    focused.current = true;
    check();
    return () => { focused.current = false; };
  }, [enabled, key, check]));
  useEffect(() => {
    if (!enabled || !key) return;
    const unsub = subscribeListInvalidation((mode) => {
      if (mode !== "clear") return;
      // Do not certify a response that began before a permission fence.
      pending.current = true;
      expired.current = latest.current.at;
      latest.current.clear();
      check();
    });
    const onActive = () => check();
    const app = AppState.addEventListener("change", onActive);
    const doc = Platform.OS === "web" && typeof document !== "undefined" && typeof document.addEventListener === "function";
    const win = Platform.OS === "web" && typeof window !== "undefined" && typeof window.addEventListener === "function";
    if (doc) document.addEventListener("visibilitychange", onActive);
    if (win) window.addEventListener("online", onActive);
    return () => {
      unsub();
      app.remove();
      if (doc) document.removeEventListener("visibilitychange", onActive);
      if (win) window.removeEventListener("online", onActive);
    };
  }, [enabled, key, check]);
  useEffect(() => {
    if (!enabled || !key || at === null) return;
    const recheck = setTimeout(check, Math.max(0, at + DETAIL_REAUTHORIZE_MS - Date.now()));
    const deadline = setTimeout(check, Math.max(0, at + READ_MAX_AGE_MS - Date.now()));
    return () => { clearTimeout(recheck); clearTimeout(deadline); };
  }, [enabled, key, at, check]);
}
