/** A market search starts once. Only a pending answer enables status reads (#1304).
 * Older servers answer the first request directly. Never follow an arbitrary polling URL. */
import { AppState, Platform } from "react-native";

import { apiFetch } from "@/src/api";
import { authGeneration, subscribeAuthGeneration } from "@/src/context/authGeneration";

const DEADLINE_MS = 100_000; // 65s queue, 25s worker and a final status read
const MAX_POLLS = 13;

// Notify mounted tiles by vehicle only. No advert data survives the sheet or crosses sessions.
type CarsListener = (submission: string, generation: number) => void;
const carsListeners = new Set<CarsListener>();

export function onCarsSearchClosed(listener: CarsListener) {
  carsListeners.add(listener);
  return () => { carsListeners.delete(listener); };
}

export function carsSearchClosed(submission: string, generation: number) {
  if (generation === authGeneration()) carsListeners.forEach(notify => notify(submission, generation));
}

function hidden() {
  if (Platform.OS === "web") return typeof document !== "undefined" && document.visibilityState === "hidden";
  return AppState.currentState === "background" || AppState.currentState === "inactive";
}

/** A dialog owns its controller. For a shared tile the last reader to leave cancels it. `pending` is given each answer
 *  that isn't the last; it may hold the first part of the results (#1603). `rest`: given an answer with
 *  part of what was asked for, the path of what is still to come, or null when nothing has arrived yet. */
export function readLiveListings<T>(path: string, controller: AbortController, generation: number,
  pending?: (part: any) => void, rest?: (part: T) => string | null): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const { signal } = controller;
    const deadline = Date.now() + DEADLINE_MS;
    let polls = 0;
    let finished = false;
    let next: ReturnType<typeof setTimeout> | undefined;
    const unsubscribe = subscribeAuthGeneration(() => controller.abort());
    const alarm = setTimeout(expire, DEADLINE_MS);

    function finish() {
      finished = true;
      clearTimeout(alarm);
      clearTimeout(next);
      signal.removeEventListener("abort", cancel);
      unsubscribe();
    }
    function cancel() {
      finish();
      reject(new Error("Search cancelled"));
    }
    function expire() {
      finish();
      reject(new Error("This search is taking longer than expected. Try again or open the site."));
      controller.abort();
    }
    async function read(poll = false) {
      if (finished) return;
      if (signal.aborted || generation !== authGeneration()) return cancel();
      if (Date.now() >= deadline) return expire();
      if (poll && hidden()) {
        next = setTimeout(() => read(true), 2000);
        return;
      }
      try {
        if (poll) polls++;
        const result = await apiFetch(poll ? path + "&poll=1" : path, { signal, generation });
        if (finished) return;
        if (generation !== authGeneration()) return cancel();
        if (Date.now() >= deadline) return expire();
        if (result?.status !== "pending") {
          finish();
          resolve(result);
          return;
        }
        pending?.(result);
        const left = rest?.(result);
        if (left) { path = left; polls = 0; }
        if (polls >= MAX_POLLS) return expire();
        // One read at a time. Respect longer server delays, with a floor and jitter to spread bursts.
        const hint = result.retry_after_ms;
        const base = left ? 100 : Math.min(10000, 1250 * 1.5 ** polls);
        const delay = Math.max(Number.isFinite(hint) ? hint : 0, base * (1 + 0.1 * Math.random()));
        if (delay < deadline - Date.now()) next = setTimeout(() => read(true), delay);
      } catch (error) {
        if (finished) return;
        finish();
        reject(error);
      }
    }
    signal.addEventListener("abort", cancel, { once: true });
    void read();
  });
}
