import { DesktopRegister } from "./DesktopRegister";
import React, { useMemo, useState } from "react";
import { Pressable, Text, TextInput, View } from "react-native";
import { fonts } from "@/src/theme";
import { formatDateTime, parseTime } from "../model";
import { fmt, pointsOf, span, useThresholds } from "../noc/shared";
import { levelFor } from "../noc/thresholds";
import { StatTile, Grid } from "../noc/Tiles";
import { TimeSeries } from "../noc/TimeSeries";
import { finishedRate } from "../noc/rate";
import type { Endpoints, MeterRow } from "../noc/types";
import { useInsight } from "../noc/useInsight";
import { Card, DesktopConsole, Empty, Segmented, StatusMark, useLayout, useOpsStyles } from "../ui";

type SortKey = "requests" | "server_errors" | "error_rate" | "p95_ms" | "p99_ms";
const COLUMNS: [SortKey, string][] = [["requests", "Requests"], ["server_errors", "Server errors"], ["error_rate", "Error rate"],
  ["p95_ms", "Slowest 5%"], ["p99_ms", "Slowest 1%"]];

/** Every API route: traffic, errors and response times, sortable, with a per-route drill-down. */
export function EndpointsView({ route, server }: { route?: string | null; server?: string } = {}) {
  const desktop = React.useContext(DesktopConsole);
  const narrow = useLayout().width < 780;
  const { s, c } = useOpsStyles();
  const { th } = useThresholds();
  const [minutes, setMinutes] = useState(route ? 15 : 5);
  const [sort, setSort] = useState<SortKey>("server_errors");
  const [filter, setFilter] = useState("");
  const [requested, setOpen] = useState<string | null>(route ?? null);
  const all = useInsight<Endpoints>(`/api/operations/endpoints?minutes=${minutes}`, 10000);
  const d = all.data;
  const rows = useMemo(() => {
    const q = filter.trim().toLowerCase();
    return (d?.rows ?? []).filter((r) => !q || r.key.toLowerCase().includes(q))
      .sort((a, b) => (b[sort] ?? -1) - (a[sort] ?? -1) || b.requests - a.requests);
  }, [d, filter, sort]);
  // A fallback row is a local preview. Never poll it or keep polling a hidden route.
  const open = desktop && d && !rows.some(r => r.key === requested) ? null : requested;
  if (open !== requested) setOpen(null);
  const one = useInsight<Endpoints>(open ? `/api/operations/endpoints?minutes=${minutes}&key=${encodeURIComponent(open)}&series_only=true` : null, 10000);
  if (!d) return <Card><Empty icon="git-network-outline" title={all.failing ? "Endpoint data unavailable. Use Refresh to retry." : "Loading endpoints"} /></Card>;
  const total = d.rows.reduce((n, r) => n + r.requests, 0);
  const errors = d.rows.reduce((n, r) => n + r.server_errors, 0);
  const pace = finishedRate(d.series.map((p) => p.requests), minutes);
  const worst = d.rows.reduce((m, r) => Math.max(m, r.p95_ms ?? 0), 0);
  const failingRoutes = d.rows.filter((r) => r.server_errors > 0).length;
  const [start, end] = span(d.series);
  const level = (r: MeterRow) => {
    const e = levelFor(th, "api_error_rate", r.error_rate);
    const p = levelFor(th, "api_p95_ms", r.p95_ms);
    return e === "down" || p === "down" ? "down" : e === "warn" || p === "warn" ? "warn" : "ok";
  };

  return (
    <View style={{ gap: 16 }}>
      {server && one.data?.instance && one.data.instance !== server && <Text style={[s.meta,{color:c.warning}]}>The route chart comes from a different server than the original reading.</Text>}
      <View style={{ flexDirection: "row", alignItems: "center", gap: 12, flexWrap: "wrap" }}>
        <Segmented label="Window" value={minutes} onChange={setMinutes}
          options={[{ value: 1, label: "1 min" }, { value: 5, label: "5 min" }, { value: 15, label: "15 min" }]} />
        <Text style={s.meta}>{`${d.scope}. ${d.accuracy}.${all.failing ? " Not updating: showing the last reading." : ""}`}</Text>
      </View>
      {desktop && <DesktopRegister title="API routes" panel="Route evidence" icon="git-branch-outline"
        columns={["Endpoint","Requests","Errors","p95"]} period={"Last " + minutes + " min"} stale={all.failing}
        selection={[open, setOpen]} link={["topology","Topology & flows"]}
        guide="Compare slow requests with photo transfers and database timing. Check the release history for changes in the affected window."
        empty={filter ? "No route matches" : "No requests in this window"}
        tools={<View style={{ paddingHorizontal: 20, paddingBottom: 12, flexDirection: "row", alignItems: "center", flexWrap: "wrap", gap: 12 }}>
          <TextInput value={filter} onChangeText={setFilter} placeholder="Filter routes" placeholderTextColor={c.textDisabled}
            accessibilityLabel="Filter routes" style={[s.body, { borderWidth: 1, borderColor: c.border, borderRadius: 8, paddingHorizontal: 10, minHeight: 34, width: 140 }]}/>
          {COLUMNS.map(([k,label]) => <Pressable key={k} accessibilityRole="button" accessibilityLabel={"Sort by " + label} onPress={() => setSort(k)}>
            <Text style={[s.meta, sort === k && { color: c.primary }]}>{k === "p95_ms" ? "p95" : k === "p99_ms" ? "p99" : label}{sort === k ? " ↓" : ""}</Text>
          </Pressable>)}
        </View>}
        rows={rows.map(r => ({ id:r.key, testID:"endpoint-" + r.key, values:[r.key,r.requests,r.server_errors,r.p95_ms == null ? "—" : fmt.ms(r.p95_ms)],
          level:level(r),accent:r.server_errors ? 2 : 3,
          details:<Text style={s.meta}>Error rate {fmt.rate(r.error_rate)} · p99 {r.p99_ms == null ? "—" : fmt.ms(r.p99_ms)}
            {r.last_server_error ? " · Last server error " + formatDateTime(parseTime(r.last_server_error)) : ""}</Text>
        }))}/>}
      <Grid>
        <StatTile label="Requests / min" value={pace ? fmt.count(pace.rate) : "—"}
          note={pace ? `${pace.minutes} finished ${pace.minutes === 1 ? "minute" : "minutes"}` : "No full minute yet"} />
        <StatTile label="Server errors" value={String(errors)} level={errors ? levelFor(th, "api_error_rate", errors / (total || 1)) : "ok"}
          note={`${failingRoutes} route${failingRoutes === 1 ? "" : "s"} failing`} />
        <StatTile label="Slowest route (slowest 5%)" value={worst ? fmt.ms(worst) : "n/a"} level={levelFor(th, "api_p95_ms", worst || null)} />
        <StatTile label="Routes in use" value={String(d.rows.length)} />
      </Grid>
      <Card title="Traffic, all routes" hint="Requests and server errors per minute, last 15 minutes.">
        <TimeSeries testID="endpoints-traffic" startMs={start} endMs={end} format={fmt.count} series={[
          { label: "Requests", color: c.primary, points: pointsOf(d.series, "requests") },
          { label: "Server errors", color: c.danger, points: pointsOf(d.series, "server_errors") },
        ]} />
      </Card>
      {open ? (
        <Card title={open} hint={one.failing ? "Route readings are stale. Use Refresh to retry." : "This route only, per minute."} right={
          <Pressable accessibilityRole="button" onPress={() => setOpen(null)} style={s.button}><Text style={s.buttonText}>Close</Text></Pressable>}>
          {one.data ? (
            <View style={{ gap: 16 }}>
              {one.data.instance && <Text style={s.meta}>Live route · Server {one.data.instance.slice(0,8)} · Includes the current minute</Text>}
              {one.data.instance && d.instance && one.data.instance!==d.instance && <Text style={[s.meta,{color:c.warning}]}>The list and chart came from different servers.</Text>}
              <TimeSeries testID="endpoint-drill-latency" startMs={span(one.data.series)[0]} endMs={span(one.data.series)[1]} format={fmt.ms}
                limits={th.api_p95_ms} series={[{ label: "slowest 5%", color: c.primary, points: pointsOf(one.data.series, "p95_ms") }]} />
              <TimeSeries startMs={span(one.data.series)[0]} endMs={span(one.data.series)[1]} format={fmt.count} height={90}
                series={[{ label: "Requests", color: c.textSecondary, points: pointsOf(one.data.series, "requests") },
                  { label: "Server errors", color: c.danger, points: pointsOf(one.data.series, "server_errors") }]} />
            </View>
          ) : <Empty icon="analytics-outline" title={one.failing ? "Route unavailable. Use Refresh to retry." : "Loading this route"} />}
        </Card>
      ) : null}
      {!desktop && <Card title="Routes" hint="Press a column to sort, a route to drill down." right={
        <TextInput value={filter} onChangeText={setFilter} placeholder="Filter routes" placeholderTextColor={c.textDisabled}
          accessibilityLabel="Filter routes" style={[s.body, { borderWidth: 1, borderColor: c.border, borderRadius: 8, paddingHorizontal: 10, minHeight: 34, minWidth: narrow ? 104 : 180 }]} />}>
        <View style={{ flexDirection: "row", flexWrap:"wrap", paddingBottom: 6, borderBottomWidth: 1, borderColor: c.border }}>
          {!narrow && <Text style={[s.meta, { flex: 1, fontWeight: "700" }]}>Route</Text>}
          {COLUMNS.map(([k, label]) => (
            <Pressable key={k} accessibilityRole="button" accessibilityLabel={`Sort by ${label}`} onPress={() => setSort(k)} style={{ width: narrow ? 90 : 82, minHeight:narrow?40:undefined }}>
              <Text style={[s.meta, { textAlign: "right", fontWeight: "700", color: sort === k ? c.text : c.textSecondary }]}>{label}{sort === k ? " ▾" : ""}</Text>
            </Pressable>
          ))}
        </View>
        {rows.length ? rows.map((r) => narrow ? (
          <Pressable key={r.key} testID={`endpoint-${r.key}`} accessibilityRole="button" onPress={()=>setOpen(r.key)}
            style={{paddingVertical:12,gap:5,borderBottomWidth:1,borderColor:c.border}}>
            <View style={{flexDirection:"row",gap:7,alignItems:"center"}}><StatusMark level={level(r)} size={8}/>
              <Text style={[s.bodyStrong,{flex:1,fontSize:12}]}>{r.key}</Text></View>
            <Text style={s.meta}>{r.requests} requests · {r.server_errors} server errors · {fmt.rate(r.error_rate)}</Text>
            <Text style={s.meta}>p95 {r.p95_ms == null ? "—" : fmt.ms(r.p95_ms)} · p99 {r.p99_ms == null ? "—" : fmt.ms(r.p99_ms)}</Text>
          </Pressable>
        ) : (
          <Pressable key={r.key} testID={`endpoint-${r.key}`} accessibilityRole="button" onPress={() => setOpen(r.key)}
            style={({ pressed }) => [{ flexDirection: "row", alignItems: "center", paddingVertical: 8, borderBottomWidth: 1, borderColor: c.borderLight }, pressed && s.pressed]}>
            <View style={{ flex: 1, flexDirection: "row", alignItems: "center", gap: 8, minWidth: 0 }}>
              <StatusMark level={level(r)} size={8} />
              <Text style={[s.body, { fontFamily: fonts.mono, fontSize: 12 }]} numberOfLines={1}>{r.key}</Text>
            </View>
            <Text style={[s.body, s.number, { width: 82, textAlign: "right" }]}>{r.requests}</Text>
            <Text style={[s.body, s.number, { width: 82, textAlign: "right", color: r.server_errors ? c.danger : c.text }]}>{r.server_errors}</Text>
            <Text style={[s.body, s.number, { width: 82, textAlign: "right" }]}>{fmt.rate(r.error_rate)}</Text>
            <Text style={[s.body, s.number, { width: 82, textAlign: "right" }]}>{r.p95_ms == null ? "-" : fmt.ms(r.p95_ms)}</Text>
            <Text style={[s.body, s.number, { width: 82, textAlign: "right" }]}>{r.p99_ms == null ? "-" : fmt.ms(r.p99_ms)}</Text>
          </Pressable>
        )) : <Empty icon="swap-vertical-outline" title={filter ? "No route matches" : "No requests in this window"} />}
        {rows.some((r) => r.last_server_error) ? (
          <Text style={[s.meta, { marginTop: 8 }]}>
            {`Last server error: ${formatDateTime(Math.max(...rows.map((r) => parseTime(r.last_server_error) ?? 0)))}`}
          </Text>
        ) : null}
      </Card>}
    </View>
  );
}
