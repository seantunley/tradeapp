import { useCallback, useRef } from "react";
import { AppState, Platform } from "react-native";
import { useFocusEffect } from "expo-router";
import { subscribeAuthGeneration } from "@/src/context/authGeneration";
import { manualMonitoring } from "@/src/features/operations/economy";
import { readCoverPreview, readOwnerPreview, useReadScope } from "../useSessionLists";
import { canPrefetch, scheduleListPrefetch } from "../useIdleListPrefetch";

/** One intentional row at a time, never every row in the list. */
export function useCoverPreviewPrefetch(kind: "cover" | "owner" = "cover") {
  const readPreview = kind === "owner" ? readOwnerPreview : readCoverPreview;
  const { scope, generation, authenticated } = useReadScope();
  const pending = useRef<{ id: string; stop: () => void } | null>(null);
  const cancel = useCallback((id?: string) => {
    if (!id || pending.current?.id === id) { pending.current?.stop(); pending.current = null; }
  }, []);
  const enabled = Platform.OS === "web" && authenticated &&
    process.env.EXPO_PUBLIC_SHARED_LISTS === "true" &&
    process.env.EXPO_PUBLIC_PERF_PREFETCH === "true" && !manualMonitoring();
  const eligible = () => enabled && canPrefetch();
  const start = (id: string) => {
    if (pending.current?.id === id) return;
    cancel();
    if (!eligible()) return;
    pending.current = { id, stop: scheduleListPrefetch((signal) => readPreview(scope, generation, id, signal), eligible, 350, "intent") };
  };
  useFocusEffect(useCallback(() => {
    if (!enabled) return;
    const stop = () => cancel();
    const off = subscribeAuthGeneration(stop);
    const app = AppState.addEventListener("change", (state) => { if (state !== "active") stop(); });
    if (typeof document !== "undefined" && typeof document.addEventListener === "function") document.addEventListener("visibilitychange", stop);
    if (typeof window !== "undefined" && typeof window.addEventListener === "function") window.addEventListener("offline", stop);
    return () => {
      stop(); off(); app.remove();
      if (typeof document !== "undefined" && typeof document.removeEventListener === "function") document.removeEventListener("visibilitychange", stop);
      if (typeof window !== "undefined" && typeof window.removeEventListener === "function") window.removeEventListener("offline", stop);
    };
  }, [cancel, scope, generation, enabled]));
  return { start, cancel };
}
