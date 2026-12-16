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
type FollowUp<T> = { path: string; pending: (previous: T) => T; merge: (extra: unknown) => T };
const accessLost = (error: unknown) => [401, 403, 409].includes((error as { status?: number })?.status ?? 0);

/**
 * Polls while the view is open, waiting everyMs after the last read. A null path disables polling.
 * Transient errors keep the last reading marked as failing. Access denial (401/403) or a replaced
 * session (409 on these GETs) clears it. Only the same user and path can reuse a previous reading.
 * A follow-up has its own timeout but shares cancellation and the first reading's receipt time.
 */
export function useInsight<T>(path: string | null, everyMs: number | null = 15000, meter?: MeterScope, paused = false,
  follow?: (data: T) => FollowUp<T> | null): Insight<T> {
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
      const startTimeout = () => setTimeout(() => controller?.abort(), monitoringTimeout(TIMEOUT_MS));
      let timeout = startTimeout();
      try {
        const signal = controller.signal;
        const data = (await trackRead(scope, () => apiFetch(path!, { signal }))) as T;
        if (stopped) return;
        const receivedAt = Date.now();
        const next = follow?.(data);
        setState(previous => ({
          key, failing: false, receivedAt,
          data: next && previous.key === key && previous.data !== null ? next.pending(previous.data) : data,
        }));
        if (next) {
          clearTimeout(timeout);
          timeout = startTimeout();
          let extra: unknown = null;
          try {
            extra = await trackRead(scope, () => apiFetch(next.path, { signal }));
          } catch (error) {
            if (accessLost(error)) throw error;
          }
          if (!stopped) setState({ key, data: next.merge(extra), failing: false, receivedAt });
        }
      } catch (error) {
        const denied = accessLost(error);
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
