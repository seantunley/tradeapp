/**
 * Cockpit > Dealer rating (trial), #584: the shadow score of every dealership with activity in the last 365 days,
 * for admins to check the weights and tiers against what they know. Read-only; no dealer screen shows any of it.
 * Backed by GET /api/admin/dealer-rating.
 */
import React, { useCallback, useState } from "react";
import { Text, View } from "react-native";
import Gauge from "lucide-react-native/icons/gauge";
import { apiFetch } from "@/src/api";
import { useLoadOnOpen } from "@/src/hooks/useLoadOnOpen";
import { sastLocaleDateString } from "@/src/utils/sast";
import {
  AdminPage, Badge, Card, EmptyState, PageHeader, Table, sortRows, useAdminUi, type Column, type Sort, type Tone,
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
const day = (iso: string) => sastLocaleDateString(iso, undefined, { day: "numeric", month: "short", year: "numeric" });
const daysBetween = (from: string, to: string) => Math.min(365, Math.max(1, Math.ceil((Date.parse(to) - Date.parse(from)) / 86400000)));

export default function AdminRatingScreen() {
  const { c } = useAdminUi();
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
    { key: "score", label: "Score", flex: 0.8, sortValue: (r) => r.shadow_score ?? -1,
      render: (r) => <Text testID={`rating-score-${r.dealership_id}`} style={{ color: c.text, fontSize: 16, fontWeight: "700" }}>{r.shadow_score ?? "—"}</Text> },
    { key: "tier", label: "Tier", flex: 1, sortValue: (r) => r.tier,
      render: (r) => <Badge label={TIER[r.tier][0]} tone={TIER[r.tier][1]} /> },
    { key: "covers_held", label: LABEL.covers_held, flex: 1.4, sortValue: (r) => r.components.covers_held ?? -1,
      render: (r) => <View><Text style={{ color: c.text }}>{pct(r.components.covers_held)}</Text>
        {sub(`${r.counts.covers_reduced} of ${r.counts.covers} covers ended lower`)}</View> },
    { key: "outcomes_recorded", label: LABEL.outcomes_recorded, flex: 1.4, sortValue: (r) => r.components.outcomes_recorded ?? -1,
      render: (r) => <View><Text style={{ color: c.text }}>{pct(r.components.outcomes_recorded)}</Text>
        {sub(`${r.counts.outcomes_recorded} of ${r.counts.cars_due} cars`)}</View> },
    { key: "weakest", label: "Weakest", flex: 1.2, render: (r) => sub(r.weakest ? LABEL[r.weakest] : "—") },
  ];

  const formula = data
    ? data.components.map((k) => `${LABEL[k.key]} ${Math.round(k.weight * 100)}%: ${k.measures}.`).join(" ") +
      ` Tiers: ${data.tiers.map((t) => `${t.tier} from ${t.from}`).join(", ")}, otherwise under review; new until ${data.new_under} scored facts.`
    : undefined;
  return (
    <AdminPage scroll testID="admin-rating">
      <PageHeader title="Dealer rating (trial)"
        description="Shadow mode: computed from recorded activity, seen only here. No dealer sees a score, and nothing in the product changes." />
      {data ? (
        <Card testID="rating-coverage" title="What the trial has observed" style={{ marginBottom: 16 }}
          description={`Window: the last 365 days, ${day(data.since)} to ${day(data.until)}. ` +
            `Outcomes: cars submitted since ${day(data.since)} whose time in the live feed ended by ${day(data.due_by)}. ` +
            (data.covers_observed_from
              ? `Covers: recorded from ${day(data.covers_observed_from)}, ${daysBetween(data.covers_observed_from, data.until)} of the 365 days observed. Cover price changes are on record only since the audit trail began naming them, so covers given before then can't count.`
              : "Covers: none recorded in the window yet.") +
            (data.truncated ? " Too much activity to read in one go: the figures cover only part of the window." : "")} />
      ) : null}
      {formula ? <Card title="How the score is worked out" description={formula} style={{ marginBottom: 16 }} /> : null}
      <Card flush>
        {error && !data ? (
          <EmptyState icon={Gauge} title="Couldn't load the scores" detail={error} />
        ) : !data || data.dealerships.length === 0 ? (
          <EmptyState icon={Gauge} title={loading ? "Loading scores…" : "No activity in the last 365 days"} />
        ) : (
          <Table columns={columns} rows={sortRows(data.dealerships, columns, sort)} rowKey={(r) => r.dealership_id}
            sort={sort} onSort={setSort} rowTestID={(r) => `rating-row-${r.dealership_id}`} />
        )}
      </Card>
    </AdminPage>
  );
}
