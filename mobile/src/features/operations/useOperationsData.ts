import { manualMonitoring, monitoringTimeout } from "./economy";
import { ReadMeter } from "./readMeter";
import { useCallback, useEffect, useMemo, useState, type ReactNode } from "react";
import { apiFetch } from "@/src/api";
import { authGeneration } from "@/src/context/authGeneration";
import { useStepUp } from "@/src/features/admin-shell/useStepUp";
import { hidden, useInsight } from "./noc/useInsight";
import type { Phase } from "./model";
import type { HistoryPoint, IncidentAction, Snapshot } from "./types";

/** An id for one operator action (#111): a retry sends the same one, and after a timeout it is looked up. */
function newActionId(): string {
  return Date.now().toString(36) + "-" + Math.random().toString(36).slice(2, 12);
}

/** After a timeout (504) the outcome is unknown: ask the server whether the action committed. */
async function settled(actionId: string): Promise<any | null> {
  await new Promise((r) => setTimeout(r, 2000));
  try {
    return await apiFetch("/api/operations/operator-actions/" + actionId);
  } catch {
    return null; // 404 (it didn't happen) or still unreachable: the caller says so plainly
  }
}

function problem(e: any): string {
  const d = e?.data?.detail;
  if (d && typeof d === "object" && d.step_up === "mfa") return "Sign in with your passkey or authenticator code first (within 10 minutes).";
  if (typeof d === "string") return d;
  return "Try again.";
}
const POLL_MS = 5000;
const SLOW_POLL_MS = 60000;
const REQUEST_TIMEOUT_MS = 8000;

export type Notice = { tone: "ok" | "error"; text: string };

export type ReadingScope = { view: string; minutes: number; paused?: boolean; workflowReadings?: boolean };
export type OperationsData = {
  meter?: ReadMeter;
  setScope?: (scope: ReadingScope) => void;
  historyFailed?: boolean;
  historyAt?: number | null;
  phase: Phase;
  data: Snapshot | null;
  /** When the reading on screen arrived (device clock). */
  receivedAt: number | null;
  wallDatabaseTrend?: (number | null)[];
  history: HistoryPoint[];
  busy: boolean;
  notice: Notice | null;
  refresh: () => void;
  act: (kind: IncidentAction, incidentId: string, reason?: string, instance?: string) => Promise<void | boolean>;
  /** Retire every server that has stopped reporting at once, with a reason for the audit record. */
  retireStopped: (instances: string[], reason: string) => Promise<void | boolean>;
  /** Asks for the passkey or authenticator code a retirement needs, over the screen; render it once. */
  prompt?: ReactNode;
};

/**
 * Polls the operations API. A failed poll never clears the screen: the last reading stays, marked as stale, so
 * the page still shows what was known when the server stops answering.
 */
export function useOperationsData(enabled: boolean): OperationsData {
  const [data, setData] = useState<Snapshot | null>(null);
  const [receivedAt, setReceivedAt] = useState<number | null>(null);
  const [trend, setTrend] = useState<{ id: string; points: (number | null)[] } | null>(null);
  const [failing, setFailing] = useState(false);
  const [scope, setScope] = useState<ReadingScope>({ view: "overview", minutes: 5 });
  const [meter] = useState(() => new ReadMeter());
  const measurement = useMemo(() => ({meter, view: scope.view}), [meter, scope.view]);
  const [expired, setExpired] = useState(false);
  const snapshotPath = "/api/operations/snapshot" + (scope.view === "wall" ? "?wall=true&workflows=true"
    : scope.view === "overview" || scope.workflowReadings ? "?workflows=true"
    : scope.view === "topology" ? "?topology_minutes=" + scope.minutes : "");
  const log = useInsight<{points: HistoryPoint[]}>(enabled && ["overview", "performance"].includes(scope.view)
    ? "/api/operations/history" : null, SLOW_POLL_MS, measurement);
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState<Notice | null>(null);
  const [refreshKey, setRefreshKey] = useState(0);
  const { prompt, send } = useStepUp();

  useEffect(() => {
    if (!enabled || scope.paused) return;
    let stopped = false;
    // Workflow windows close on server minute boundaries. Reuse them only on
    // this view, in this polling run, and for the same server and sampling grant.
    let cached: Pick<Snapshot, "workflows" | "instance"> & { sampling?: boolean } | null = null;
    let updateAt = 0;
    let timer: ReturnType<typeof setTimeout>;
    let controller: AbortController | undefined;
    async function poll() {
      if (hidden()) {  // a hidden tab doesn't poll (it resumes within 2 s of coming back)
        if (!stopped) timer = setTimeout(poll, 2000);
        return;
      }
      controller = new AbortController();
      const timeout = setTimeout(() => controller?.abort(), monitoringTimeout(REQUEST_TIMEOUT_MS));
      try {
        const signal = controller.signal;
        const reuse = !!cached && Date.now() < updateAt;
        const base = reuse ? "/api/operations/snapshot" + (scope.view === "wall" ? "?wall=true" : "") : snapshotPath;
        // Workflow reuse still needs the sampling flag. Only Performance renders the detailed rows.
        const path = scope.view === "wall" || scope.view === "performance" ? base
          : base + (base.includes("?") ? "&" : "?") + "client_timings=false";
        const next: Snapshot = await meter.track(scope.view, () => apiFetch(path, { signal }));
        if (!stopped) {
          const sampling = next.client_performance?.enabled;
          const observed = Date.parse(next.observed_at);
          const same = cached?.instance?.id === next.instance?.id && cached?.sampling === sampling;
          if (next.workflows && next.instance?.id && Number.isFinite(observed)) {
            cached = {workflows:next.workflows, instance:next.instance, sampling};
            updateAt = Date.now() + Math.max(0, Math.min(60000, (next.workflows.end+60)*1000 - observed));
          } else if (reuse && same && cached?.workflows && observed < (cached.workflows.end+60)*1000) {
            next.workflows = cached.workflows;
          } else {
            cached = null;
          }
          // Append once per accepted wall reading, even when two round trips have the same latency.
          const id = next.instance?.id;
          if (scope.view === "wall" && id) {
            const sample = next.database?.latency_ms ?? null;
            setTrend((previous) => ({
              id, points: [...(previous?.id === id ? previous.points.slice(-14) : []), sample],
            }));
          } else {
            setTrend(null);
          }
          setData(next);
          setReceivedAt(Date.now());
          setExpired(false);
          setFailing(false);
        }
      } catch {
        if (!stopped) setFailing(true);
      } finally {
        clearTimeout(timeout);
        if (!stopped && !manualMonitoring()) timer = setTimeout(poll,
          scope.view === "wall" || scope.view === "topology" ? 10000 : POLL_MS);
      }
    }
    poll();
    return () => {
      stopped = true;
      clearTimeout(timer);
      controller?.abort();
    };
  }, [enabled, refreshKey, snapshotPath, scope.view, scope.paused, meter]);

  useEffect(() => {
    if (receivedAt == null) return;
    const timer = setTimeout(() => setExpired(true), manualMonitoring() ? 5 * 60000 : 30000);
    return () => clearTimeout(timer);
  }, [receivedAt]);

  const refresh = useCallback(() => {
    setRefreshKey((k) => k + 1);
    log.reload();
  }, [log.reload]);

  const act = useCallback(async (kind: IncidentAction, incidentId: string, reason?: string, instance?: string) => {
    setBusy(true);
    setNotice(null);
    const actionId = kind === "close-retired" ? newActionId() : undefined;
    try {
      const sent = await send(authGeneration(), async (generation) => {
        await apiFetch("/api/operations/incidents/" + kind, {
          method: "POST", generation,
          body: JSON.stringify({ incident_id: incidentId, ...(kind === "acknowledge" ? { note: reason?.trim() } : { reason }), ...(instance ? { instance } : {}),
            ...(actionId ? { action_id: actionId } : {}) }),
        });
        return true;
      });
      if (!sent) return false; // the check was cancelled: nothing changed, and the reason stays
      setNotice({
        tone: "ok",
        text: kind === "acknowledge" ? "Incident acknowledged." : "Server retired; everything it raised is closed.",
      });
      setRefreshKey((k) => k + 1);
      return true;
    } catch (e: any) {
      const done = actionId && e?.status === 504 ? await settled(actionId) : null;
      setNotice(done ? { tone: "ok", text: "Server retired; everything it raised is closed." } : {
        tone: "error",
        text: (kind === "acknowledge" ? "Could not acknowledge. " : "Could not retire it. ") + problem(e),
      });
      setRefreshKey((k) => k + 1); // Re-read the outcome before claiming recovery.
      return Boolean(done);
    } finally {
      setBusy(false);
    }
  }, [send]);

  const retireStopped = useCallback(async (instances: string[], reason: string) => {
    setBusy(true);
    setNotice(null);
    const actionId = newActionId();
    try {
      const got = await send(authGeneration(), (generation) => apiFetch("/api/operations/incidents/retire-stopped",
        { method: "POST", generation, body: JSON.stringify({ instances, reason, action_id: actionId }) }));
      if (got === undefined) return false; // the check was cancelled, as above
      const n = Number(got?.retired ?? 0);
      setNotice({ tone: "ok", text: n ? `${n} stopped server${n === 1 ? "" : "s"} retired; everything they raised is closed.` : "No stopped servers to retire." });
      setRefreshKey((k) => k + 1);
    } catch (e: any) {
      const done = e?.status === 504 ? await settled(actionId) : null;
      setNotice(done ? { tone: "ok", text: "The stopped servers were retired; everything they raised is closed." }
        : { tone: "error", text: "Could not retire the stopped servers. " + problem(e) });
      setRefreshKey((k) => k + 1);
    } finally {
      setBusy(false);
    }
  }, [send]);

  const phase: Phase = data ? (failing || expired ? "stale" : "live") : failing ? "unreachable" : "loading";
  return { phase, data, receivedAt, setScope, meter, history: log.data?.points ?? [], historyAt: log.receivedAt, historyFailed: log.failing,
    wallDatabaseTrend: trend?.points, busy, notice, refresh, act, retireStopped, prompt };
}
