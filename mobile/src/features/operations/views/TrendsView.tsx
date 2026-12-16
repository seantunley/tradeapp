import { DesktopRegister } from "./DesktopRegister";
import React, { useMemo, useState } from "react";
import { Text, View } from "react-native";
import { formatClock, formatBytes, parseTime } from "../model";
import { fmt, useThresholds } from "../noc/shared";
import { TimeSeries, type Series } from "../noc/TimeSeries";
import type { HistoryRange } from "../noc/types";
import { useInsight } from "../noc/useInsight";
import { Card, Empty, Segmented, useLayout, useOpsStyles } from "../ui";

type Field = "api_p95_ms" | "requests_per_minute" | "errors_per_minute" | "database_ms" | "db_size_bytes" | "connections";

/** All servers together, one point per bucket, oldest first. The server already merged them exactly (counts
 * summed, p95 from the merged requests). A bucket nobody reported is missing, so the chart shows a gap, not zero. */
function byTime(totals: HistoryRange["totals"], field: Field) {
  return totals
    .map((p) => ({ t: parseTime(p.at), v: p[field] }))
    .filter((p): p is { t: number; v: number } => p.t != null && p.v != null)
    .sort((a, b) => a.t - b.t);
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
    const pts = got.data?.totals ?? [];
    const step = (got.data?.minutes ?? 1) * 60000;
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
  if (!got.data || got.data.status === "not_configured") return <Card><Empty icon="trending-up-outline"
    title={got.data ? "History is not kept on this server" : got.failing ? "History unavailable. Retrying." : "Loading history"}
    detail="History needs the operations store (OPS_DATABASE_URL)." /></Card>;
  const totals = got.data.totals.filter(p => (parseTime(p.at) ?? 0) >= start && (parseTime(p.at) ?? 0) <= end)
    .sort((a,b) => (parseTime(b.at) ?? 0) - (parseTime(a.at) ?? 0));
  const latest = totals[0];
  const prior = totals[1];
  const adjacent = latest && prior && (parseTime(latest.at) ?? 0) - (parseTime(prior.at) ?? 0) === charts.step;
  const partial = got.data.totals.filter((p) => p.coverage < 1 && (parseTime(p.at) ?? 0) >= start).length;
  const gap = Math.max(150000, charts.step * 2.5);
  const chart = (title: string, field: Field, color: string, format: (v: number) => string, limits?: { warn: number; crit: number }) => (
    <Card title={title} style={wide ? { flexBasis: "48%", flexGrow: 1 } : undefined}>
      <TimeSeries testID={`trend-${field}`} startMs={start} endMs={end} format={format} limits={limits} gapMs={gap}
        series={charts.make(field, "This period", color)} />
    </Card>
  );

  return (
    <View style={{ gap: 16 }}>
      <DesktopRegister title="Recent history" panel="Compare periods" icon="trending-up-outline" stale={got.failing}
        columns={["Measure","Current","Previous","Change"]}
        period={latest ? formatClock(parseTime(latest.at)) + " SAST · " + charts.step / 60000 + " min intervals" : "No history"}
        guide="Compare adjacent intervals of equal length. Changes are hidden across gaps, incomplete coverage and missing readings."
        link={["performance","Performance"]} rows={latest ? ([
          ["api_p95_ms","API response",fmt.ms],["database_ms","Database response",fmt.ms],["connections","Connections",fmt.count],
          ["requests_per_minute","Requests per minute",fmt.count],["errors_per_minute","Failed requests",fmt.count],
        ] as const).map(([id,label,format]) => {
          const a = latest[id], b = adjacent ? prior[id] : null;
          const change = a == null || b == null || latest.coverage !== 1 || prior.coverage !== 1 ? "—" :
            a === b ? "None" : b === 0 ? "—" : (a > b ? "+" : "") + (100 * (a-b) / b).toFixed(1) + "%";
          return { id, values:[label,a == null ? "—" : format(a), b == null ? "—" : format(b), change] };
        }) : []}/>
      <View style={{ flexDirection: "row", alignItems: "center", gap: 12, flexWrap: "wrap" }}>
        <Segmented label="Range" value={hours} onChange={setHours}
          options={[{ value: 1, label: "1 hour" }, { value: 6, label: "6 hours" }, { value: 24, label: "24 hours" }, { value: 168, label: "7 days" }]} />
        <Text style={s.meta}>
          {hours < 168 ? "Faint line: the period before, shifted onto this one." : "Seven days is all that is kept, so there is no period before."}
          {` All servers together, in ${got.data.minutes ?? 1}-minute points. Requests and errors are exact counts per minute; response time is the slowest 5% of requests in each point (within 2%).`}
          {partial ? ` ${partial} point${partial === 1 ? " is" : "s are"} partly reported (a restart or an outage): their rates are over the minutes reported.` : ""}
          {" Coverage counts the servers that reported; a server silent for a whole period would not show as missing."}
          {got.data.truncated ? " Too many servers in this range: the oldest points are left out." : ""}
          {got.failing ? " Not updating: showing the last reading." : ""}
        </Text>
      </View>
      <View style={{ flexDirection: "row", flexWrap: "wrap", gap: 16 }}>
        {chart("API response time, slowest 5%", "api_p95_ms", c.primary, fmt.ms, th.api_p95_ms)}
        {chart("Requests per minute", "requests_per_minute", c.success, fmt.count)}
        {chart("Server errors per minute", "errors_per_minute", c.danger, fmt.count)}
        {chart("Database response time", "database_ms", c.accent, fmt.ms, th.db_latency_ms)}
        {chart("Database connections", "connections", c.warning, fmt.count)}
        {chart("Database size", "db_size_bytes", c.neon, (v) => formatBytes(v))}
      </View>
    </View>
  );
}
