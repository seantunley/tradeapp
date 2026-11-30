import { useEffect, useState } from "react";
import { Pressable, ScrollView, Text, View } from "react-native";
import { useRouter } from "expo-router";
import { useAuth } from "@/src/context/AuthContext";
import { apiFetch } from "@/src/api";

type Snapshot = {
  observed_at: string; scope: string;
  database: { status: string; latency_ms: number | null; size_bytes: number | null; pool_size?: number; pool_idle?: number; pool_max?: number };
  api: { requests: number; errors: number; p95_ms: number | null; scope: string };
  services: { id: string; status: string }[];
  incidents: { severity: string; service: string; message: string }[];
  deployment: { version: string | null; region: string | null };
  modules: Record<string, { requests: number; errors: number }>;
  shared_status: string;
  shared: { instances: { id: string; observed_at: string; stale: boolean }[]; incidents: { id: string; service: string; severity: string; message: string; acknowledged_at: string | null; resolved_at: string | null }[] } | null;
};

export default function Operations() {
  const { user } = useAuth();
  const router = useRouter();
  const [data, setData] = useState<Snapshot | null>(null);
  const [offline, setOffline] = useState(false);
  const [actionMessage, setActionMessage] = useState("");
  const [busy, setBusy] = useState(false);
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
    <Text style={{ color: "#fff", fontSize: 22 }}>Service health</Text>
    {data?.services.map(service => <View key={service.id} style={{ flexDirection: "row", justifyContent: "space-between", padding: 12, backgroundColor: "#1e293b" }}>
      <Text style={{ color: "#fff" }}>{service.id}</Text><Text style={{ color: service.status === "healthy" ? "#86efac" : service.status === "failed" ? "#fca5a5" : "#fbbf24" }}>{service.status}</Text>
    </View>)}
    <Text style={{ color: "#fff", fontSize: 22 }}>Current observations</Text>
    <Text style={{ color: "#cbd5e1" }}>{data ? data.incidents.length ? "Potential issues detected" : "No issues in available local telemetry; coverage incomplete" : "Unknown"}</Text>
    {data?.incidents.map(item => <Text key={item.service} style={{ color: "#fca5a5" }}>{item.severity} · {item.message}</Text>)}
    <Text style={{ color: "#fff", fontSize: 22 }}>Application modules · local instance</Text>
    {Object.entries(data?.modules ?? {}).map(([name, counts]) => <Text key={name} style={{ color: counts.errors ? "#fca5a5" : "#cbd5e1" }}>{name} · {counts.requests} requests · {counts.errors} errors</Text>)}
    <Text style={{ color: "#fff", fontSize: 22 }}>Shared infrastructure telemetry</Text>
    <Text style={{ color: "#cbd5e1" }}>Store: {data?.shared_status ?? "Unknown"}</Text>
    {data?.shared?.instances.map(instance => <Text key={instance.id} style={{ color: instance.stale ? "#fbbf24" : "#cbd5e1" }}>{instance.id.slice(0, 8)} · {instance.stale ? "Stale" : "Reporting"} · {instance.observed_at}</Text>)}
    <Text style={{ color: "#fff", fontSize: 22 }}>Incident history</Text>
    {data?.shared?.incidents.map(incident => <View key={incident.id} style={{ backgroundColor: "#1e293b", padding: 12, gap: 8 }}>
      <Text style={{ color: "#fff" }}>{incident.severity} · {incident.message}</Text>
      <Text style={{ color: "#cbd5e1" }}>{incident.resolved_at ? "Resolved" : incident.acknowledged_at ? "Acknowledged" : "Open"}</Text>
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
    <Text style={{ color: "#94a3b8" }}>Failover, rollback and infrastructure mutations remain disabled pending provider provisioning and safety tests.</Text>
  </ScrollView>;
}
