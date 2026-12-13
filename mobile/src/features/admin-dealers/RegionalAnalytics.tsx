import React, { useCallback, useRef, useState } from "react";
import { ActivityIndicator, ScrollView, Text, View } from "react-native";
import { useFocusEffect } from "expo-router";
import { apiFetch } from "@/src/api";
import { AdminPage, Tabs, Button, Card, PageHeader, useAdminUi } from "@/src/features/admin-shell/ui";

type Metrics = { submissions: number; priced: number; deals_done: number; no_deal: number; unanswered: number;
  conversion_pct: number | null };
type Analytics = { days: number; as_of: string; active_dealerships: number; active_users: number; inactive_dealerships: number;
  current: Metrics; previous: Metrics; dealerships_with_activity: number; dealerships: (Metrics & { id: string; name: string })[] };
const metrics: { key: keyof Metrics; label: string; suffix?: string }[] = [
  { key: "submissions", label: "Valuations" }, { key: "priced", label: "With a trade value" },
  { key: "deals_done", label: "Deals completed" }, { key: "no_deal", label: "No deal" },
  { key: "unanswered", label: "No outcome recorded" }, { key: "conversion_pct", label: "Conversion", suffix: "%" },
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
  return <AdminPage><PageHeader title="Network performance" description="See valuations and deal outcomes across your dealerships." actions={<><Button label="Back to directory" onPress={onClose} /><Button label="Refresh" disabled={loading} loading={loading} onPress={() => { void load(); }} /></>} />
    <Tabs label="Report period" options={([30, 60, 90] as const).map(n => ({ value: String(n), label: n + " days" }))}
      value={String(days)} onChange={v => setDays(Number(v) as 30 | 60 | 90)} />
    {error ? <Text accessibilityRole="alert" style={{ color: c.danger }}>{error}</Text> : null}
    {loading ? <ActivityIndicator color={c.primary} /> : null}
    {data && <ScrollView contentContainerStyle={{ gap: 14, paddingBottom: 48 }}>
      <Text style={{ color: c.textSecondary }}>Last {data.days} days compared with the {data.days} days before.</Text>
      <View style={{ flexDirection: "row", flexWrap: "wrap", gap: 10 }}>
        {[["Active dealerships", data.active_dealerships], ["Enabled dealer accounts", data.active_users], ["No valuations in this period", data.inactive_dealerships]].map(([label, v]) =>
          <Card key={String(label)} style={{ flex: 1, minWidth: 145 }}><Text style={{ color: c.textSecondary }}>{label}</Text><Text style={{ color: c.text, fontSize: 24, fontWeight: "700" }}>{Number(v).toLocaleString("en-ZA")}</Text></Card>)}
      </View>
      <View style={{ flexDirection: "row", flexWrap: "wrap", gap: 10 }}>{metrics.map(m =>
        <Card key={m.key} style={{ flex: 1, minWidth: 160 }}><Text style={{ color: c.textSecondary }}>{m.label}</Text><Text style={{ color: c.text, fontSize: 24, fontWeight: "700" }}>{format(data.current[m.key], m.suffix)}</Text><Text style={{ color: c.textSecondary, marginTop: 6 }}>Previous: {format(data.previous[m.key], m.suffix)}</Text></Card>)}</View>
      <Card title="Dealership activity" description={"Top 20 by valuations. " + data.dealerships_with_activity + " dealerships recorded activity."}>
        {data.dealerships.map(d => <View key={d.id} style={{ gap: 6, borderBottomWidth: 1, borderColor: c.border, paddingVertical: 12 }}>
          <Text style={{ color: c.text, fontWeight: "600" }}>{d.name}</Text>
          <Text style={{ color: c.textSecondary }}>{d.submissions} {d.submissions === 1 ? "valuation" : "valuations"} · {d.deals_done} {d.deals_done === 1 ? "deal" : "deals"} · {d.unanswered} without an outcome</Text>
          <View style={{ height: 5, backgroundColor: c.border, borderRadius: 3 }}><View style={{ width: (100 * d.submissions / Math.max(1, data.current.submissions)) + "%" as `${number}%`, height: 5, backgroundColor: c.primary, borderRadius: 3 }} /></View>
        </View>)}
        {!data.dealerships.length && <Text style={{ color: c.textSecondary }}>No activity in this period.</Text>}
      </Card>
      <Text style={{ color: c.textSecondary, lineHeight: 19 }}>Conversion is the share of recorded decisions that resulted in a deal. Unanswered valuations stay out of this calculation, even after they expire. Each period uses the date of the valuation and its latest recorded outcome.</Text>
    </ScrollView>}
  </AdminPage>;
}
