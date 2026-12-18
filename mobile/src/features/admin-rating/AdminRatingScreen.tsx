/**
 * Cockpit > Dealer rating (Beta), #584: the shadow score of every dealership with activity in the last 365 days,
 * for admins to check the weights and tiers against what they know. Read-only; no dealer screen shows any of it.
 * Backed by GET /api/admin/dealer-rating.
 */
import React, { useCallback, useState } from "react";
import { View } from "react-native";
import { AdminText as Text } from "@/src/features/admin-shell/AdminText";
import { CountFilters } from "@/src/features/admin-shell/CountFilters";
import BookOpen from "lucide-react-native/icons/book-open";
import Gauge from "lucide-react-native/icons/gauge";
import { apiFetch } from "@/src/api";
import { useLoadOnOpen } from "@/src/hooks/useLoadOnOpen";
import { sastLocaleDateString } from "@/src/utils/sast";
import {
  AdminPage, Badge, Button, Card, EmptyState, PageHeader, Table, sortRows, useAdminUi, type Column, type Sort, type Tone,
} from "@/src/features/admin-shell/ui";

type Component = "covers_held" | "outcomes_recorded";
type Row = {
  dealership_id: string;
  name: string;
  shadow_score: number | null;
  tier: "A" | "B" | "C" | "under_review" | "new";
  weakest: Component | null;
  components: Record<Component, number | null>;
  counts: { covers: number; covers_reduced: number; cars_due: number; outcomes_recorded: number };
};
type Rating = {
  since: string;
  until: string;
  due_by: string;
  covers_observed_from: string | null;
  truncated: boolean;
  components: { key: Component; weight: number; measures: string }[];
  tiers: { tier: string; from: number }[];
  new_under: number;
  dealerships: Row[];
};

const LABEL: Record<Component, string> = { covers_held: "Covers held (proxy)", outcomes_recorded: "Outcomes recorded" };
const TIER: Record<Row["tier"], [string, Tone]> = {
  A: ["A", "ok"], B: ["B", "info"], C: ["C", "warn"], under_review: ["Under review", "danger"], new: ["New", "neutral"],
};
const pct = (v: number | null) => (v == null ? "—" : `${Math.round(v * 100)}%`);
const day = (iso: string) => sastLocaleDateString(iso, "en-ZA", { day: "numeric", month: "short", year: "numeric" });
const daysBetween = (from: string, to: string) => Math.min(365, Math.max(1, Math.ceil((Date.parse(to) - Date.parse(from)) / 86400000)));

export default function AdminRatingScreen() {
  const { c } = useAdminUi();
  const [explain, setExplain] = useState(false);
  const [tier, setTier] = useState<Row["tier"] | "all">("all");
  const [data, setData] = useState<Rating | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [sort, setSort] = useState<Sort | null>({ key: "score", dir: "asc" });
  const request = useCallback(() => apiFetch("/api/admin/dealer-rating") as Promise<Rating>, []);
  const loading = useLoadOnOpen(request, {
    apply: (d: Rating) => { setData(d); setError(null); },
    fail: (e: any) => setError(e?.message || "Couldn't load the scores."),
  });

  const sub = (text: string) => <Text style={{ color: c.textSecondary, fontSize: 12 }}>{text}</Text>;
  const columns: Column<Row>[] = [
    { key: "name", label: "Dealership", flex: 2, sortValue: (r) => r.name.toLowerCase(),
      render: (r) => <Text style={{ color: c.text, fontWeight: "600" }}>{r.name}</Text> },
    { key: "score", label: "Score", flex: 1, sortValue: (r) => r.shadow_score ?? -1,
      render: (r) => (
        <View style={{ gap: 5 }}>
          <Text testID={`rating-score-${r.dealership_id}`} style={{ color: c.text, fontSize: 16, fontWeight: "700" }}>{r.shadow_score ?? "—"}</Text>
          {r.shadow_score != null && (
            <View style={{ height: 4, width: 60, borderRadius: 2, backgroundColor: c.border }}>
              <View style={{ height: 4, borderRadius: 2, width: `${Math.min(100, Math.max(0, r.shadow_score))}%`, backgroundColor: c.info }} />
            </View>
          )}
        </View>
      ) },
    { key: "tier", label: "Tier", flex: 1.2, sortValue: (r) => r.tier,
      render: (r) => <Badge label={TIER[r.tier][0]} tone={TIER[r.tier][1]} /> },
    { key: "covers_held", label: LABEL.covers_held, flex: 1.8, sortValue: (r) => r.components.covers_held ?? -1,
      render: (r) => <View><Text style={{ color: c.text }}>{pct(r.components.covers_held)}</Text>
        {sub(`${r.counts.covers_reduced} of ${r.counts.covers} covers ended lower`)}</View> },
    { key: "outcomes_recorded", label: LABEL.outcomes_recorded, flex: 1.7, sortValue: (r) => r.components.outcomes_recorded ?? -1,
      render: (r) => <View><Text style={{ color: c.text }}>{pct(r.components.outcomes_recorded)}</Text>
        {sub(`${r.counts.outcomes_recorded} of ${r.counts.cars_due} cars`)}</View> },
    { key: "weakest", label: "Weakest", flex: 1.2, render: (r) => sub(r.weakest ? LABEL[r.weakest] : "—") },
  ];

  const all = data?.dealerships ?? [];
  const visible = tier === "all" ? all : all.filter(r => r.tier === tier);
  const tiers: Row["tier"][] = ["A", "B", "C", "under_review", "new"];
  return (
    <AdminPage scroll testID="admin-rating">
      <PageHeader title="Dealer rating" beta
        description="Private preview for admins. Scores have no effect on dealer accounts or trading."
        actions={data && <Button icon={BookOpen} label={explain ? "Hide scoring guide" : "Scoring guide"}
          onPress={() => setExplain(!explain)} />} />
      {data && <>
        <CountFilters value={tier} onChange={setTier} items={[
          { key: "all", label: "All dealers", count: all.length, tone: "neutral" },
          ...tiers.map(key => ({ key, label: key.length === 1 ? "Tier " + key : TIER[key][0],
            tone: TIER[key][1], count: all.filter(r => r.tier === key).length })),
        ]} />
        {data.truncated && <Text role="alert" style={{ color: c.warn, marginBottom: 16 }}>
          Partial results. Activity exceeded the reporting limit for this period.
        </Text>}
        {explain && (
          <Card title="How scores work" style={{ marginBottom: 16 }}>
            <View style={{ gap: 10 }}>
              {data.components.map(k => (
                <View key={k.key}>
                  <Text style={{ color: c.text, fontSize: 14, fontWeight: "600" }}>{LABEL[k.key]} · {Math.round(k.weight * 100)}%</Text>
                  <Text style={{ color: c.textSecondary }}>{k.measures}</Text>
                </View>
              ))}
              <Text style={{ color: c.text }}>{data.tiers.map(t => `${t.tier} from ${t.from}`).join("   ·   ")}</Text>
              {sub(`Dealers stay New until they have ${data.new_under} scored facts. Scores below the lowest tier are Under review.`)}
              {sub(`Outcomes include cars submitted since ${day(data.since)} whose days open for covers ended by ${day(data.due_by)}.`)}
              {sub("Only covers given after the audit trail started tracking price changes can count.")}
            </View>
          </Card>
        )}
      </>}
      <Card testID="rating-coverage" title="Dealer scores" flush style={{ overflow: "hidden" }}
        description={data ? `${day(data.since)} – ${day(data.until)}   ·   ` + (data.covers_observed_from
          ? `Cover data from ${day(data.covers_observed_from)} (${daysBetween(data.covers_observed_from, data.until)} of 365 days)`
          : "No cover data in this period") : undefined}>
        {error && !data ? (
          <EmptyState icon={Gauge} title="Couldn't load the scores" detail={error} />
        ) : !visible.length ? (
          <EmptyState icon={Gauge} title={loading ? "Loading scores…" : all.length ? "No dealers in this tier" : "No activity in the last 365 days"} />
        ) : (
          <Table columns={columns} rows={sortRows(visible, columns, sort)} rowKey={(r) => r.dealership_id}
            sort={sort} onSort={setSort} rowTestID={(r) => `rating-row-${r.dealership_id}`} />
        )}
      </Card>
    </AdminPage>
  );
}
