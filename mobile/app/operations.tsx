import { useEffect, useState } from "react";
import { OperationsConsole } from "@/src/components/operations/OperationsConsole";

import { useRouter } from "expo-router";
import { useAuth } from "@/src/context/AuthContext";
import { apiFetch } from "@/src/api";

export type Snapshot = {
  observed_at: string; scope: string;
  database: { status: string; latency_ms: number | null; size_bytes: number | null; pool_size?: number; pool_idle?: number; pool_max?: number; stats?: Record<string, number> | null };
  api: { requests: number; errors: number; p95_ms: number | null; scope: string };
  services: { id: string; status: string; source?: string; latency_ms?: number }[];
  incidents: { severity: string; service: string; message: string }[];
  deployment: { version: string | null; region: string | null };
  jobs: {id:string; status:string}[];
  modules: Record<string, { requests: number; errors: number }>;
  shared_status: string;
  shared: { instances: { id: string; observed_at: string; stale: boolean }[]; incidents: { id: string; service: string; severity: string; message: string; acknowledged_at: string | null; resolved_at: string | null; notified_at?: string | null; last_attempt?: string | null }[] } | null;
};

export default function Operations() {
  const { user } = useAuth();
  const router = useRouter();
  const [data, setData] = useState<Snapshot | null>(null);
  const [offline, setOffline] = useState(false);
  const [actionMessage, setActionMessage] = useState("");
  const [busy, setBusy] = useState(false);
  const [history, setHistory] = useState<{instance: string; at: string; database_ms: number | null; api_p95_ms: number | null}[]>([]);
  const [deploymentList, setDeploymentList] = useState<{status: string; items: {id: string; state: string; target: string; created_at_ms: number | null}[]} | null>(null);
  const [refreshKey, setRefreshKey] = useState(0);
  useEffect(() => {
    if (user?.role !== "admin") return;
    let stopped = false;
    let timer: ReturnType<typeof setTimeout>;
    let controller: AbortController;
    async function refresh() {
      controller = new AbortController();
      const timeout = setTimeout(() => controller.abort(), 8000);
      try {
        const next = await apiFetch("/api/operations/snapshot", { signal: controller.signal });
        if (!stopped) { setData(next); setOffline(false); }
      } catch {
        if (!stopped) { setData(null); setOffline(true); }
      } finally {
        clearTimeout(timeout);
        if (!stopped) timer = setTimeout(refresh, 5000);
      }
    }
    refresh();
    return () => { stopped = true; clearTimeout(timer); controller?.abort(); };
  }, [user?.id, user?.role, refreshKey]);
  useEffect(() => {
    if (user?.role !== "admin") return;
    let stopped = false;
    let timer: ReturnType<typeof setTimeout>;
    let controller: AbortController;
    async function refreshExtras() {
      controller = new AbortController();
      const timeout = setTimeout(() => controller.abort(), 8000);
      const [h, d] = await Promise.allSettled([
        apiFetch("/api/operations/history", { signal: controller.signal }),
        apiFetch("/api/operations/deployments", { signal: controller.signal }),
      ]);
      clearTimeout(timeout);
      if (!stopped) {
        setHistory(h.status === "fulfilled" ? h.value.points : []);
        setDeploymentList(d.status === "fulfilled" ? d.value : null);
        timer = setTimeout(refreshExtras, 60000);
      }
    }
    refreshExtras();
    return () => { stopped = true; clearTimeout(timer); controller?.abort(); };
  }, [user?.id, user?.role, refreshKey]);
  if (user?.role !== "admin") return null;
  return <OperationsConsole data={data} offline={offline} history={history} deployments={deploymentList}
    busy={busy} actionMessage={actionMessage} onBack={() => router.replace("/(app)")}
    onRefresh={() => setRefreshKey(k => k + 1)}
    onAction={async (kind, id, reason) => {
      setBusy(true); setActionMessage("");
      try {
        await apiFetch("/api/operations/incidents/" + kind, {method:"POST",body:JSON.stringify({incident_id:id,...(reason ? {reason} : {})})});
        setActionMessage(kind === "acknowledge" ? "Incident acknowledged." : "Retired incident closed.");
        setRefreshKey(k => k + 1);
      } catch { setActionMessage("Action not confirmed. Check the current incident state before retrying."); }
      finally { setBusy(false); }
    }} />;
}
