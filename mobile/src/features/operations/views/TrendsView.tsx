import React, { useMemo, useState } from "react";
import { Text, View } from "react-native";
import { formatBytes, parseTime } from "../model";
import { fmt, useThresholds } from "../noc/shared";
import { TimeSeries, type Series } from "../noc/TimeSeries";
import type { HistoryRange } from "../noc/types";
import { useInsight } from "../noc/useInsight";
import { Card, Empty, Segmented, useLayout, useOpsStyles } from "../ui";

type Field = "api_p95_ms" | "requests" | "errors" | "database_ms" | "db_size_bytes" | "connections";
// How instances combine at one time: traffic adds up, latency and size are averaged or the largest.
const COMBINE: Record<Field, "sum" | "avg" | "max"> = {
  api_p95_ms: "max", requests: "sum", errors: "sum", database_ms: "avg", db_size_bytes: "max", connections: "sum",
};

function byTime(points: HistoryRange["points"], field: Field) {
  const groups = new Map<number, number[]>();
  for (const p of points) {
    const t = parseTime(p.at);
    const v = p[field];
    if (t == null || v == null) continue;
    groups.set(t, [...(groups.get(t) ?? []), v]);
  }
  return [...groups.entries()].sort((a, b) => a[0] - b[0]).map(([t, vs]) => ({
    t, v: COMBINE[field] === "sum" ? vs.reduce((a, b) => a + b, 0) : COMBINE[field] === "max" ? Math.max(...vs) : vs.reduce((a, b) => a + b, 0) / vs.length,
  }));
}

/** History from the operations store (7 days of minutes), each chart against the period before it. */
export function TrendsView() {
  const { s, c } = useOpsStyles();
  const { wide } = useLayout();
  const { th } = useThresholds();
  const [hours, setHours] = useState(6);
  const got = useInsight<HistoryRange>(`/api/operations/history?hours=${Math.min(168, hours * 2)}`, 60000);
  const end = got.receivedAt ?? 0; // the time of the reading on screen (no reading: nothing is drawn)
  const start = end - hours * 3600000;
  const charts = useMemo(() => {
    const pts = got.data?.points ?? [];
    const step = (got.data?.points[0]?.minutes ?? 1) * 60000;
    const make = (field: Field, label: string, color: string): Series[] => {
      const all = byTime(pts, field);
      return [
        { label, color, points: all.filter((p) => p.t >= start) },
        ...(hours < 168 ? [{ label: "Period before", color: c.textSecondary, previous: true,
          points: all.filter((p) => p.t < start).map((p) => ({ t: p.t + hours * 3600000, v: p.v })) }] : []),
      ];
    };
    return { step, make };
  }, [got.data, start, hours, c.textSecondary]);
  if (!got.data) return <Card><Empty icon="trending-up-outline" title={got.failing ? "History unavailable. Retrying." : "Loading history"}
    detail="History needs the operations store (OPS_DATABASE_URL)." /></Card>;
  const gap = Math.max(150000, charts.step * 2.5);
  const chart = (title: string, field: Field, color: string, format: (v: number) => string, limits?: { warn: number; crit: number }) => (
    <Card title={title} style={wide ? { flexBasis: "48%", flexGrow: 1 } : undefined}>
      <TimeSeries testID={`trend-${field}`} startMs={start} endMs={end} format={format} limits={limits} gapMs={gap}
        series={charts.make(field, "This period", color)} />
    </Card>
  );

  return (
    <View style={{ gap: 16 }}>
      <View style={{ flexDirection: "row", alignItems: "center", gap: 12, flexWrap: "wrap" }}>
        <Segmented label="Range" value={hours} onChange={setHours}
          options={[{ value: 1, label: "1 hour" }, { value: 6, label: "6 hours" }, { value: 24, label: "24 hours" }, { value: 168, label: "7 days" }]} />
        <Text style={s.meta}>
          {hours < 168 ? "Faint line: the period before, shifted onto this one." : "Seven days is all that is kept, so there is no period before."}
          {` Points are ${got.data.points[0]?.minutes ?? 1}-minute averages; requests and errors are exact sums.`}
        </Text>
      </View>
      <View style={{ flexDirection: "row", flexWrap: "wrap", gap: 16 }}>
        {chart("API response time, p95", "api_p95_ms", c.primary, fmt.ms, th.api_p95_ms)}
        {chart("Requests", "requests", c.success, fmt.count)}
        {chart("Server errors", "errors", c.danger, fmt.count)}
        {chart("Database response time", "database_ms", c.accent, fmt.ms, th.db_latency_ms)}
        {chart("Database connections", "connections", c.warning, fmt.count)}
        {chart("Database size", "db_size_bytes", c.neon, (v) => formatBytes(v))}
      </View>
    </View>
  );
}
