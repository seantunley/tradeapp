import { useEffect, useState } from "react";
import { apiFetch } from "@/src/api";

const TIMEOUT_MS = 8000;

export type Insight<T> = { data: T | null; failing: boolean; receivedAt: number | null };

/**
 * Polls one operations detail route (backend routes/operations_insights.py) while its view is open. One request
 * at a time: the next starts `everyMs` after the last finished. A failed poll keeps the last reading, marked as
 * failing, so a view never goes blank when the server stops answering. `path` null: not polling.
 */
export function useInsight<T>(path: string | null, everyMs = 15000): Insight<T> {
  const [state, setState] = useState<Insight<T>>({ data: null, failing: false, receivedAt: null });
  useEffect(() => {
    if (!path) return;
    let stopped = false;
    let timer: ReturnType<typeof setTimeout>;
    let controller: AbortController | undefined;
    async function poll() {
      controller = new AbortController();
      const timeout = setTimeout(() => controller?.abort(), TIMEOUT_MS);
      try {
        const data = (await apiFetch(path!, { signal: controller.signal })) as T;
        if (!stopped) setState({ data, failing: false, receivedAt: Date.now() });
      } catch {
        if (!stopped) setState((s) => ({ ...s, failing: true }));
      } finally {
        clearTimeout(timeout);
        if (!stopped) timer = setTimeout(poll, everyMs);
      }
    }
    setState((s) => ({ ...s, data: null, receivedAt: null })); // a new path: never show another path's reading
    poll();
    return () => {
      stopped = true;
      clearTimeout(timer);
      controller?.abort();
    };
  }, [path, everyMs]);
  return state;
}
