import { useCallback } from "react";
import { useFocusEffect } from "expo-router";
import { AppState } from "react-native";
import { authGeneration, subscribeAuthGeneration } from "@/src/context/authGeneration";

type Connection = { saveData?: boolean; effectiveType?: string };
export function canPrefetch() {
  if (AppState.currentState !== "active") return false;
  if (typeof document !== "undefined" && document.visibilityState !== "visible") return false;
  if (typeof navigator !== "undefined") {
    const connection = (navigator as Navigator & { connection?: Connection }).connection;
    if (navigator.onLine === false || connection?.saveData || ["slow-2g", "2g"].includes(connection?.effectiveType ?? "")) return false;
  }
  return true;
}

/** One bounded speculative read, after required content and its optional work have completed. */
export function scheduleListPrefetch(read: (signal: AbortSignal) => Promise<unknown>, eligible: () => boolean, delay = 1500) {
  const controller = new AbortController();
  const generation = authGeneration();
  const cancel = () => { clearTimeout(timer); controller.abort(); };
  const timer = setTimeout(() => {
    if (!controller.signal.aborted && generation === authGeneration() && eligible()) {
      void read(controller.signal).catch(() => {});
    }
  }, delay);
  return cancel;
}

export function useIdleListPrefetch(ready: boolean, read: (signal?: AbortSignal, force?: boolean) => Promise<unknown>) {
  useFocusEffect(useCallback(() => {
    if (!ready || process.env.EXPO_PUBLIC_PERF_PREFETCH !== "true" || process.env.EXPO_PUBLIC_APP_ECONOMY_MODE === "true" || !canPrefetch()) return;
    const cancel = scheduleListPrefetch(read, canPrefetch);
    const unsub = subscribeAuthGeneration(cancel);
    const app = AppState.addEventListener("change", () => { if (!canPrefetch()) cancel(); });
    const onVisibility = () => { if (!canPrefetch()) cancel(); };
    if (typeof document !== "undefined") document.addEventListener("visibilitychange", onVisibility);
    if (typeof window !== "undefined") window.addEventListener("offline", cancel);
    return () => {
      cancel(); unsub(); app.remove();
      if (typeof document !== "undefined") document.removeEventListener("visibilitychange", onVisibility);
      if (typeof window !== "undefined") window.removeEventListener("offline", cancel);
    };
  }, [ready, read]));
}
