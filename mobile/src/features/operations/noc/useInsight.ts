import { useCallback, useEffect, useState } from "react";
import { apiFetch } from "@/src/api";
import { useAuth } from "@/src/context/AuthContext";

const TIMEOUT_MS = 8000;

export type Insight<T> = { data: T | null; failing: boolean; receivedAt: number | null; reload: () => void };

/**
 * Polls one operations detail route (backend routes/operations_insights.py) while its view is open. One request
 * at a time: the next starts `everyMs` after the last finished. A failed poll keeps the last reading, marked as
 * failing, so a view never goes blank when the server stops answering. `path` null: not polling. A reading belongs
 * to the signed-in user and the path it answers: after signing in as someone else nothing of the last user shows.
 */
export function useInsight<T>(path: string | null, everyMs = 15000): Insight<T> {
  const { user } = useAuth();
  const key = path && user?.id ? user.id + " " + path : null;
  const [nonce, setNonce] = useState(0);
  const reload = useCallback(() => setNonce((n) => n + 1), []);
  const [state, setState] = useState<{ key: string | null; data: T | null; failing: boolean; receivedAt: number | null }>(
    { key: null, data: null, failing: false, receivedAt: null });
  useEffect(() => {
    if (!key || !path) return;
    let stopped = false;
    let timer: ReturnType<typeof setTimeout>;
    let controller: AbortController | undefined;
    async function poll() {
      controller = new AbortController();
      const timeout = setTimeout(() => controller?.abort(), TIMEOUT_MS);
      try {
        const data = (await apiFetch(path!, { signal: controller.signal })) as T;
        if (!stopped) setState({ key, data, failing: false, receivedAt: Date.now() });
      } catch {
        if (!stopped) setState((s) => (s.key === key ? { ...s, failing: true } : { key, data: null, failing: true, receivedAt: null }));
      } finally {
        clearTimeout(timeout);
        if (!stopped) timer = setTimeout(poll, everyMs);
      }
    }
    poll();
    return () => {
      stopped = true;
      clearTimeout(timer);
      controller?.abort();
    };
  }, [key, path, everyMs, nonce]);
  return state.key === key ? { ...state, reload } : { data: null, failing: false, receivedAt: null, reload };
}
