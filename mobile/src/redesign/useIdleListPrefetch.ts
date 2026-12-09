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

type Priority = "idle" | "intent";
type Candidate = {
  priority: Priority; controller: AbortController; ready: boolean;
  generation: number; eligible: () => boolean; read: (signal: AbortSignal) => Promise<unknown>;
  timer?: ReturnType<typeof setTimeout>;
};
let queued: Candidate | undefined;
let running: Candidate | undefined;

function cancelCandidate(candidate: Candidate) {
  if (candidate.timer !== undefined) clearTimeout(candidate.timer);
  if (queued === candidate) queued = undefined;
  candidate.controller.abort();
}

function pump() {
  if (running || !queued?.ready) return;
  const candidate = queued;
  queued = undefined;
  if (candidate.controller.signal.aborted || candidate.generation !== authGeneration() || !candidate.eligible()) {
    cancelCandidate(candidate);
    return;
  }
  running = candidate;
  // The slot is held until the consumer actually settles, even if cancellation is slow.
  const release = () => {
    if (running === candidate) running = undefined;
    pump();
  };
  try { void Promise.resolve(candidate.read(candidate.controller.signal)).then(release, release); }
  catch { release(); }
}

/** One shared speculative slot across idle lists and deliberate row intent; user navigation is not speculative. */
export function scheduleListPrefetch(
  read: (signal: AbortSignal) => Promise<unknown>, eligible: () => boolean, delay = 1500, priority: Priority = "idle",
) {
  if (priority === "idle" && (queued?.priority === "intent" || running?.priority === "intent")) return () => {};
  // A deliberate candidate supersedes idle work and an older row; never queue an unbounded backlog.
  if (queued) cancelCandidate(queued);
  if (running) {
    if (priority === "idle" && !running.controller.signal.aborted) return () => {};
    cancelCandidate(running);
  }
  const candidate: Candidate = {
    priority, controller: new AbortController(), generation: authGeneration(), ready: false, eligible, read,
  };
  queued = candidate;
  candidate.timer = setTimeout(() => {
    candidate.ready = true;
    pump();
  }, delay);
  return () => cancelCandidate(candidate);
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
