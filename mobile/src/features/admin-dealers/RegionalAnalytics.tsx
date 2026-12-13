import React, { useCallback, useRef, useState } from "react";
import { ActivityIndicator, ScrollView, Text, View } from "react-native";
import { useFocusEffect } from "expo-router";
import { apiFetch } from "@/src/api";
import { AdminPage, Button, Card, PageHeader, useAdminUi } from "@/src/features/admin-shell/ui";

type Metrics = { submissions: number; priced: number; deals_done: number; no_deal: number; sold: number;
  conversion_pct: number | null; average_turnaround_minutes: number | null; turnaround_samples: number };
type Analytics = { days: number; as_of: string; active_dealerships: number; active_users: number; inactive_dealerships: number;
  current: Metrics; previous: Metrics; dealerships_with_activity: number; dealerships: (Metrics & { id: string; name: string })[] };
const metrics: { key: keyof Metrics; label: string; suffix?: string }[] = [
  { key: "submissions", label: "Vehicle submissions" }, { key: "priced", label: "Priced vehicles" },
  { key: "deals_done", label: "Deals completed" }, { key: "sold", label: "Vehicles sold" },
  { key: "conversion_pct", label: "Decision conversion", suffix: "%" },
  { key: "average_turnaround_minutes", label: "Average pricing turnaround", suffix: " min" },
];
const format = (value: number | null, suffix = "") => value === null ? "Not available" : value.toLocaleString("en-ZA") + suffix;

export function RegionalAnalytics({ onClose }: { onClose: () => void }) {
  const { c } = useAdminUi();
  const [days, setDays] = useState<30 | 60 | 90>(30);
  const [data, setData] = useState<Analytics | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState("");
  const request = useRef<AbortController | null>(null);
  const load = useCallback(async () => {
    request.current?.abort();
    const controller = new AbortController();
    request.current = controller;
    const { signal } = controller;
    setLoading(true); setData(null); setError("");
    try {
      const r = await apiFetch("/api/admin/dealer-directory/analytics?days=" + days, { signal });
      if (!signal.aborted) setData(r);
    } catch (e: any) { if (!signal.aborted) setError(e?.message || "Performance report unavailable"); }
    finally { if (!signal.aborted) setLoading(false); }
  }, [days]);
  useFocusEffect(useCallback(() => { void load(); return () => { request.current?.abort(); }; }, [load]));
  return <AdminPage><PageHeader title="Network performance" description="Read-only analytics for your authorised dealership network." actions={<><Button label="Back to directory" onPress={onClose} /><Button label="Refresh" disabled={loading} loading={loading} onPress={() => { void load(); }} /></>} />
    <View style={{ flexDirection: "row", gap: 8, flexWrap: "wrap", marginBottom: 12 }}>{([30, 60, 90] as const).map(n => <Button key={n} label={n + " days"} variant={days === n ? "primary" : "secondary"} onPress={() => setDays(n)} />)}</View>
    {error ? <Text accessibilityRole="alert" style={{ color: c.danger }}>{error}</Text> : null}
    {loading ? <ActivityIndicator color={c.primary} /> : null}
    {data && <ScrollView contentContainerStyle={{ gap: 14, paddingBottom: 48 }}>
      <Text style={{ color: c.textSecondary }}>Current {data.days}-day submission cohort compared with the previous {data.days} days.</Text>
      <View style={{ flexDirection: "row", flexWrap: "wrap", gap: 10 }}>
        {[["Active dealerships", data.active_dealerships], ["Active users", data.active_users], ["No submissions in period", data.inactive_dealerships]].map(([label, v]) =>
          <Card key={String(label)} style={{ flex: 1, minWidth: 145 }}><Text style={{ color: c.textSecondary }}>{label}</Text><Text style={{ color: c.text, fontSize: 24, fontWeight: "700" }}>{Number(v).toLocaleString("en-ZA")}</Text></Card>)}
      </View>
      <View style={{ flexDirection: "row", flexWrap: "wrap", gap: 10 }}>{metrics.map(m =>
        <Card key={m.key} style={{ flex: 1, minWidth: 160 }}><Text style={{ color: c.textSecondary }}>{m.label}</Text><Text style={{ color: c.text, fontSize: 24, fontWeight: "700" }}>{format(data.current[m.key], m.suffix)}</Text><Text style={{ color: c.textSecondary, marginTop: 6 }}>Previous: {format(data.previous[m.key], m.suffix)}</Text></Card>)}</View>
      <Card title="Dealership activity" description={"Top 20 by submissions. " + data.dealerships_with_activity + " dealerships recorded activity."}>
        {data.dealerships.map(d => <View key={d.id} style={{ gap: 6, borderBottomWidth: 1, borderColor: c.border, paddingVertical: 12 }}>
          <Text style={{ color: c.text, fontWeight: "600" }}>{d.name}</Text>
          <Text style={{ color: c.textSecondary }}>{d.submissions} submissions · {d.deals_done} deals · {d.sold} sold</Text>
          <View style={{ height: 5, backgroundColor: c.border, borderRadius: 3 }}><View style={{ width: (100 * d.submissions / Math.max(1, data.current.submissions)) + "%" as `${number}%`, height: 5, backgroundColor: c.primary, borderRadius: 3 }} /></View>
        </View>)}
        {!data.dealerships.length && <Text style={{ color: c.textSecondary }}>No activity in this period.</Text>}
      </Card>
      <Text style={{ color: c.textSecondary, lineHeight: 19 }}>Conversion = completed deals divided by recorded yes/no decisions. Sold counts completed deals marked sold. Turnaround measures creation to pricing for priced submissions with valid timestamps ({data.current.turnaround_samples} samples). Figures group vehicles by submission date and use their latest recorded outcomes. No dealer records are changed by this report.</Text>
    </ScrollView>}
  </AdminPage>;
}
