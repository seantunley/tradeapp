import React from "react";
import { ActivityIndicator, Text, View } from "react-native";
import { format, metrics, useRegionalPerformance } from "@/src/features/dealers/useRegionalPerformance";
import { Tabs, Button, Card, useAdminUi } from "@/src/features/admin-shell/ui";

/** The Performance tab of Accounts (owner, 17 Dec 2026, #1290): submissions and deal outcomes across the network. */
export function RegionalAnalytics() {
  const { c } = useAdminUi();
  const { days, setDays, data, loading, error, load } = useRegionalPerformance();
  return <View testID="accounts-performance" style={{ gap: 14 }}>
    <View style={{ flexDirection: "row", flexWrap: "wrap", alignItems: "center", gap: 12 }}>
      <Text style={{ color: c.textSecondary, flexGrow: 1 }}>Submissions and deal outcomes across the dealerships.</Text>
      <Button label="Refresh" disabled={loading} loading={loading} onPress={() => { void load(); }} />
    </View>
    <Tabs label="Report period" options={([30, 60, 90] as const).map(n => ({ value: String(n), label: n + " days" }))}
      value={String(days)} onChange={v => setDays(Number(v) as 30 | 60 | 90)} />
    {error ? <Text accessibilityRole="alert" style={{ color: c.danger }}>{error}</Text> : null}
    {loading ? <ActivityIndicator color={c.primary} /> : null}
    {data && <View style={{ gap: 14, paddingBottom: 48 }}>
      <Text style={{ color: c.textSecondary }}>Last {data.days} days compared with the {data.days} days before.</Text>
      <View style={{ flexDirection: "row", flexWrap: "wrap", gap: 10 }}>
        {[["Active dealerships", data.active_dealerships], ["Enabled dealer accounts", data.active_users], ["No submissions in this period", data.inactive_dealerships]].map(([label, v]) =>
          <Card key={String(label)} style={{ flex: 1, minWidth: 145 }}><Text style={{ color: c.textSecondary }}>{label}</Text><Text style={{ color: c.text, fontSize: 24, fontWeight: "700" }}>{Number(v).toLocaleString("en-ZA")}</Text></Card>)}
      </View>
      <View style={{ flexDirection: "row", flexWrap: "wrap", gap: 10 }}>{metrics.map(m =>
        <Card key={m.key} style={{ flex: 1, minWidth: 160 }}><Text style={{ color: c.textSecondary }}>{m.key === "submissions" ? "Submissions" : m.label}</Text><Text style={{ color: c.text, fontSize: 24, fontWeight: "700" }}>{format(data.current[m.key], m.suffix)}</Text><Text style={{ color: c.textSecondary, marginTop: 6 }}>Previous: {format(data.previous[m.key], m.suffix)}</Text></Card>)}</View>
      <Card title="Dealership activity" description={"Top 20 by submissions. " + data.dealerships_with_activity + (data.dealerships_with_activity === 1 ? " dealership recorded activity." : " dealerships recorded activity.")}>
        {data.dealerships.map(d => <View key={d.id} style={{ gap: 6, borderBottomWidth: 1, borderColor: c.border, paddingVertical: 12 }}>
          <Text style={{ color: c.text, fontWeight: "600" }}>{d.name}</Text>
          <Text style={{ color: c.textSecondary }}>{d.submissions} {d.submissions === 1 ? "submission" : "submissions"} · {d.deals_done} {d.deals_done === 1 ? "deal done" : "deals done"} · {d.unanswered} without an outcome</Text>
          <View style={{ height: 5, backgroundColor: c.border, borderRadius: 3 }}><View style={{ width: (100 * d.submissions / Math.max(1, data.current.submissions)) + "%" as `${number}%`, height: 5, backgroundColor: c.primary, borderRadius: 3 }} /></View>
        </View>)}
        {!data.dealerships.length && <Text style={{ color: c.textSecondary }}>No activity in this period.</Text>}
      </Card>
      <Text style={{ color: c.textSecondary, lineHeight: 19 }}>Conversion is the share of recorded decisions that resulted in a deal. Submissions without an outcome stay out of this calculation, even after they expire. Each period uses the date of the submission and its latest recorded outcome.</Text>
    </View>}
  </View>;
}
