import { useEffect, useState } from "react";
import { Pressable, ScrollView, Text, TextInput, View } from "react-native";
import { useRouter } from "expo-router";
import { useAuth } from "@/src/context/AuthContext";
import { apiFetch } from "@/src/api";

type Snapshot = {
  observed_at: string; scope: string;
  database: { status: string; latency_ms: number | null; size_bytes: number | null; pool_size?: number; pool_idle?: number; pool_max?: number; stats?: Record<string, number> | null };
  api: { requests: number; errors: number; p95_ms: number | null; scope: string };
  services: { id: string; status: string }[];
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
  const [reason, setReason] = useState("");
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
  }, [user?.id, user?.role]);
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
  }, [user?.id, user?.role]);
  if (user?.role !== "admin") return null;
  const label = (value: number | null | undefined, unit = "") => value == null ? "Unavailable" : String(value) + unit;
  const cards = [
    ["Database response", label(data?.database.latency_ms, " ms")],
    ["Database size", data?.database.size_bytes == null ? "Unavailable" : (data.database.size_bytes / 1024 ** 2).toFixed(1) + " MiB"],
    ["API p95", label(data?.api.p95_ms, " ms")],
    ["Observed server errors", label(data?.api.errors)],
    ["Pool connections", data?.database.pool_size == null ? "Unavailable" : data.database.pool_size + " / " + data.database.pool_max],
    ["API requests sampled", label(data?.api.requests)],
  ];
  return <ScrollView style={{ backgroundColor: "#101827", flex: 1 }} contentContainerStyle={{ padding: 24, gap: 18 }}>
    <Pressable onPress={() => router.replace("/(app)")}><Text style={{ color: "#93c5fd" }}>Back to TradeApp</Text></Pressable>
    <Text style={{ color: "#fff", fontSize: 30, fontWeight: "700" }}>Operations Control Centre</Text>
    <Text style={{ color: offline ? "#fca5a5" : "#cbd5e1" }}>{offline ? "Telemetry unavailable — health unknown" : data ? "Near-real-time · local instance · " + data.observed_at : "Connecting to telemetry…"}</Text>
    <Text style={{ color: "#fbbf24" }}>WIP · HA not verified</Text>
    <View style={{ flexDirection: "row", flexWrap: "wrap", gap: 12 }}>
      {cards.map(([title, value]) => <View key={title} style={{ backgroundColor: "#1e293b", borderRadius: 10, padding: 18, minWidth: 180, flexGrow: 1 }}>
        <Text style={{ color: "#cbd5e1" }}>{title}</Text><Text style={{ color: "#fff", fontSize: 24, fontWeight: "600" }}>{value}</Text>
      </View>)}
    </View>
    <Text style={{ color: "#fff", fontSize: 22 }}>Database diagnostics · cumulative counters</Text>
    {Object.entries(data?.database.stats ?? {}).map(([key, value]) => <Text key={key} style={{ color: "#cbd5e1" }}>{key}: {value}</Text>)}
    <Text style={{ color: "#fff", fontSize: 22 }}>Recent latency history · sampled each minute</Text>
    {history.length === 0 && <Text style={{ color: "#cbd5e1" }}>History not available</Text>}
    {history.slice(0, 20).map(point => <Text key={point.instance + point.at} style={{ color: "#cbd5e1" }}>{point.at} · {point.instance.slice(0,8)} · DB {label(point.database_ms," ms")} · API {label(point.api_p95_ms," ms")}</Text>)}
    <Text style={{ color: "#fff", fontSize: 22 }}>Service health</Text>
    {data?.services.map(service => <View key={service.id} style={{ flexDirection: "row", justifyContent: "space-between", padding: 12, backgroundColor: "#1e293b" }}>
      <Text style={{ color: "#fff" }}>{service.id}</Text><Text style={{ color: service.status === "healthy" ? "#86efac" : service.status === "failed" ? "#fca5a5" : "#fbbf24" }}>{service.status}</Text>
    </View>)}
    <Text style={{ color: "#fff", fontSize: 22 }}>Current observations</Text>
    <Text style={{ color: "#cbd5e1" }}>{data ? data.incidents.length ? "Potential issues detected" : "No issues in available local telemetry; coverage incomplete" : "Unknown"}</Text>
    {data?.incidents.map(item => <Text key={item.service} style={{ color: "#fca5a5" }}>{item.severity} · {item.message}</Text>)}
    <Text style={{ color: "#fff", fontSize: 22 }}>Application modules · local instance</Text>
    {Object.entries(data?.modules ?? {}).map(([name, counts]) => <Text key={name} style={{ color: counts.errors ? "#fca5a5" : "#cbd5e1" }}>{name} · {counts.requests} requests · {counts.errors} errors</Text>)}
    <Text style={{ color: "#fff", fontSize: 22 }}>Background task health</Text>
    <Text style={{ color: "#94a3b8" }}>Task presence only; execution success requires job instrumentation.</Text>
    {data?.jobs?.map(job => <Text key={job.id} style={{ color: job.status === "failed" ? "#fca5a5" : "#cbd5e1" }}>{job.id} · {job.status}</Text>)}
    <Text style={{ color: "#fff", fontSize: 22 }}>Shared infrastructure telemetry</Text>
    <Text style={{ color: "#cbd5e1" }}>Store: {data?.shared_status ?? "Unknown"}</Text>
    {data?.shared?.instances.map(instance => <Text key={instance.id} style={{ color: instance.stale ? "#fbbf24" : "#cbd5e1" }}>{instance.id.slice(0, 8)} · {instance.stale ? "Stale" : "Reporting"} · {instance.observed_at}</Text>)}
    <Text style={{ color: "#fff", fontSize: 22 }}>Incident history</Text>
    <TextInput value={reason} onChangeText={setReason} placeholder="Reason to close a retired instance incident" placeholderTextColor="#94a3b8" maxLength={500} style={{ color: "#fff", padding: 12, borderWidth: 1, borderColor: "#475569" }} />
    {data?.shared?.incidents.map(incident => <View key={incident.id} style={{ backgroundColor: "#1e293b", padding: 12, gap: 8 }}>
      <Text style={{ color: "#fff" }}>{incident.severity} · {incident.message}</Text>
      <Text style={{ color: "#cbd5e1" }}>{incident.resolved_at ? "Resolved" : incident.acknowledged_at ? "Acknowledged" : "Open"}</Text>
      <Text style={{ color: "#cbd5e1" }}>Alert: {incident.notified_at ? "Delivered" : incident.last_attempt ? "Attempted" : "Not confirmed"}</Text>
      {!incident.resolved_at && <Pressable disabled={busy || reason.trim().length < 5} onPress={async () => {
        setBusy(true); setActionMessage("");
        try {
          await apiFetch("/api/operations/incidents/close-retired", {method:"POST", body: JSON.stringify({incident_id:incident.id,reason:reason.trim()})});
          setActionMessage("Retired incident closed."); setReason("");
        } catch { setActionMessage("Closure refused or unavailable; active instances cannot be closed."); }
        finally { setBusy(false); }
      }}><Text style={{ color: "#93c5fd" }}>Close retired incident (requires reason)</Text></Pressable>}
      {!incident.resolved_at && !incident.acknowledged_at && <Pressable disabled={busy} onPress={async () => {
        setBusy(true); setActionMessage("");
        try {
          await apiFetch("/api/operations/incidents/acknowledge", { method: "POST", body: JSON.stringify({ incident_id: incident.id }) });
          setActionMessage("Acknowledged. Awaiting next telemetry refresh.");
        } catch { setActionMessage("Acknowledgement not confirmed; refresh before retrying."); }
        finally { setBusy(false); }
      }}><Text style={{ color: "#93c5fd" }}>Acknowledge incident</Text></Pressable>}
    </View>)}
    <Text accessibilityLiveRegion="polite" style={{ color: "#cbd5e1" }}>{actionMessage}</Text>
    <Text style={{ color: "#fff", fontSize: 22 }}>Deployment</Text>
    <Text style={{ color: "#cbd5e1" }}>Version: {data?.deployment.version ?? "Unknown"} · Region: {data?.deployment.region ?? "Unknown"}</Text>
    <Text style={{ color: "#cbd5e1" }}>Vercel inventory: {deploymentList?.status ?? "Unavailable"}</Text>
    {deploymentList?.items.map(item => <Text key={item.id} style={{ color: item.state === "ERROR" ? "#fca5a5" : "#cbd5e1" }}>{item.target} · {item.state} · {item.created_at_ms ? new Date(item.created_at_ms).toISOString() : "Unknown time"} · {item.id}</Text>)}
    <Text style={{ color: "#94a3b8" }}>Failover, rollback and infrastructure mutations remain disabled pending provider provisioning and safety tests.</Text>
  </ScrollView>;
}
