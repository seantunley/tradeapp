import { trackRead, type MeterScope } from "../readMeter";
import { manualMonitoring, monitoringTimeout, OperationsRefresh, ReadScope } from "../economy";
import { useCallback, useContext, useEffect, useState } from "react";
import { AppState } from "react-native";
import { apiFetch } from "@/src/api";
import { useAuth } from "@/src/context/AuthContext";

const TIMEOUT_MS = 8000;
const HIDDEN_RECHECK_MS = 2000;

/** The browser tab or the app is in the background: polls wait (they resume within 2 s of coming back). */
export const hidden = () => AppState.currentState === "background" || AppState.currentState === "inactive"
  || (typeof document !== "undefined" && document.visibilityState === "hidden");

export type Insight<T> = { data: T | null; failing: boolean; receivedAt: number | null; reload: () => void };

/**
 * Polls one operations detail route (backend routes/operations_insights.py) while its view is open. One request
 * at a time: the next starts `everyMs` after the last finished. A failed poll keeps the last reading, marked as
 * failing, so a view never goes blank when the server stops answering. `path` null: not polling. A reading belongs
 * to the signed-in user and the path it answers: after signing in as someone else nothing of the last user shows.
 */
export function useInsight<T>(path: string | null, everyMs: number | null = 15000, meter?: MeterScope, paused = false,
  follow?: (data: T) => { path: string; merge: (extra: unknown) => T } | null): Insight<T> {
  const { user } = useAuth();
  const inherited = useContext(ReadScope);
  const scope = meter ?? inherited;
  const { revision } = useContext(OperationsRefresh);
  const key = path && user?.id ? user.id + " " + path : null;
  const [nonce, setNonce] = useState(0);
  const reload = useCallback(() => setNonce((n) => n + 1), []);
  const [state, setState] = useState<{ key: string | null; data: T | null; failing: boolean; receivedAt: number | null }>(
    { key: null, data: null, failing: false, receivedAt: null });
  useEffect(() => {
    if (!key || !path || paused) return;
    let stopped = false;
    let timer: ReturnType<typeof setTimeout>;
    let controller: AbortController | undefined;
    async function poll() {
      if (hidden()) {
        if (!stopped) timer = setTimeout(poll, HIDDEN_RECHECK_MS);
        return;
      }
      controller = new AbortController();
      const timeout = setTimeout(() => controller?.abort(), monitoringTimeout(TIMEOUT_MS));
      try {
        const signal = controller.signal;
        const data = (await trackRead(scope, () => apiFetch(path!, { signal }))) as T;
        if (stopped) return;
        const receivedAt = Date.now();
        setState({ key, data, failing: false, receivedAt });
        // One refresh cycle, timeout and cancellation scope. Extra evidence must never renew a reading's age.
        const next = follow?.(data);
        if (next) {
          let extra: unknown = null;
          try {
            extra = await trackRead(scope, () => apiFetch(next.path, { signal }));
          } catch (error) {
            if ([401, 403, 409].includes((error as { status?: number })?.status ?? 0)) throw error;
          }
          if (!stopped) setState({ key, data: next.merge(extra), failing: false, receivedAt });
        }
      } catch (error) {
        const denied = [401, 403, 409].includes((error as { status?: number })?.status ?? 0);
        if (!stopped) setState((s) => (s.key === key && !denied ? { ...s, failing: true } : { key, data: null, failing: true, receivedAt: null }));
      } finally {
        clearTimeout(timeout);
        if (!stopped && everyMs !== null && !manualMonitoring()) timer = setTimeout(poll, everyMs);
      }
    }
    poll();
    return () => {
      stopped = true;
      clearTimeout(timer);
      controller?.abort();
    };
  }, [key, path, everyMs, nonce, revision, scope, paused, follow]);
  return state.key === key ? { ...state, reload } : { data: null, failing: false, receivedAt: null, reload };
}
