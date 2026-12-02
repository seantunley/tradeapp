import { manualMonitoring, monitoringTimeout } from "./economy";
import { useCallback, useEffect, useState } from "react";
import { apiFetch } from "@/src/api";
import { hidden } from "./noc/useInsight";

/** The server's reason for refusing (operator rights, a passkey sign-in needed, the server came back), in words. */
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
import type { Phase } from "./model";
import type { Deployments, HistoryPoint, IncidentAction, Snapshot } from "./types";

const POLL_MS = 5000;
const SLOW_POLL_MS = 60000;
const REQUEST_TIMEOUT_MS = 8000;

export type Notice = { tone: "ok" | "error"; text: string };

export type OperationsData = {
  phase: Phase;
  data: Snapshot | null;
  /** When the reading on screen arrived (device clock). */
  receivedAt: number | null;
  history: HistoryPoint[];
  deployments: Deployments | null;
  busy: boolean;
  notice: Notice | null;
  refresh: () => void;
  act: (kind: IncidentAction, incidentId: string, reason?: string, instance?: string) => Promise<void>;
  /** Retire every server that has stopped reporting at once, with a reason for the audit record. */
  retireStopped: (instances: string[], reason: string) => Promise<void>;
};

/**
 * Polls the operations API. A failed poll never clears the screen: the last reading stays, marked as stale, so
 * the page still shows what was known when the server stops answering.
 */
export function useOperationsData(enabled: boolean): OperationsData {
  const [data, setData] = useState<Snapshot | null>(null);
  const [receivedAt, setReceivedAt] = useState<number | null>(null);
  const [failing, setFailing] = useState(false);
  const [history, setHistory] = useState<HistoryPoint[]>([]);
  const [deployments, setDeployments] = useState<Deployments | null>(null);
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState<Notice | null>(null);
  const [refreshKey, setRefreshKey] = useState(0);

  useEffect(() => {
    if (!enabled) return;
    let stopped = false;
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
        const next = await apiFetch("/api/operations/snapshot", { signal: controller.signal });
        if (!stopped) {
          setData(next);
          setReceivedAt(Date.now());
          setFailing(false);
        }
      } catch {
        if (!stopped) setFailing(true);
      } finally {
        clearTimeout(timeout);
        if (!stopped && !manualMonitoring()) timer = setTimeout(poll, POLL_MS);
      }
    }
    poll();
    return () => {
      stopped = true;
      clearTimeout(timer);
      controller?.abort();
    };
  }, [enabled, refreshKey]);

  useEffect(() => {
    if (!enabled) return;
    let stopped = false;
    let timer: ReturnType<typeof setTimeout>;
    let controller: AbortController | undefined;
    async function poll() {
      controller = new AbortController();
      const timeout = setTimeout(() => controller?.abort(), monitoringTimeout(REQUEST_TIMEOUT_MS));
      const [h, d] = await Promise.allSettled([
        apiFetch("/api/operations/history", { signal: controller.signal }),
        apiFetch("/api/operations/deployments", { signal: controller.signal }),
      ]);
      clearTimeout(timeout);
      if (stopped) return;
      // Keep what is already on screen when a refresh fails.
      if (h.status === "fulfilled" && Array.isArray(h.value?.points)) setHistory(h.value.points);
      if (d.status === "fulfilled" && d.value) setDeployments(d.value);
      if (!manualMonitoring()) timer = setTimeout(poll, SLOW_POLL_MS);
    }
    poll();
    return () => {
      stopped = true;
      clearTimeout(timer);
      controller?.abort();
    };
  }, [enabled, refreshKey]);

  const refresh = useCallback(() => setRefreshKey((k) => k + 1), []);

  const act = useCallback(async (kind: IncidentAction, incidentId: string, reason?: string, instance?: string) => {
    setBusy(true);
    setNotice(null);
    const actionId = kind === "close-retired" ? newActionId() : undefined;
    try {
      await apiFetch("/api/operations/incidents/" + kind, {
        method: "POST",
        body: JSON.stringify({ incident_id: incidentId, ...(reason ? { reason } : {}), ...(instance ? { instance } : {}),
          ...(actionId ? { action_id: actionId } : {}) }),
      });
      setNotice({
        tone: "ok",
        text: kind === "acknowledge" ? "Incident acknowledged." : "Server retired; everything it raised is closed.",
      });
      setRefreshKey((k) => k + 1);
    } catch (e: any) {
      const done = actionId && e?.status === 504 ? await settled(actionId) : null;
      setNotice(done ? { tone: "ok", text: "Server retired; everything it raised is closed." } : {
        tone: "error",
        text: (kind === "acknowledge" ? "Could not acknowledge. " : "Could not retire it. ") + problem(e),
      });
      setRefreshKey((k) => k + 1); // the outcome may be unknown: show what is stored now, never assume
    } finally {
      setBusy(false);
    }
  }, []);

  const retireStopped = useCallback(async (instances: string[], reason: string) => {
    setBusy(true);
    setNotice(null);
    const actionId = newActionId();
    try {
      const got = await apiFetch("/api/operations/incidents/retire-stopped",
        { method: "POST", body: JSON.stringify({ instances, reason, action_id: actionId }) });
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
  }, []);

  const phase: Phase = data ? (failing ? "stale" : "live") : failing ? "unreachable" : "loading";
  return { phase, data, receivedAt, history, deployments, busy, notice, refresh, act, retireStopped };
}
