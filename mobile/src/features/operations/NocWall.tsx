import { manualMonitoring } from "./economy";
import React, { useEffect, useMemo, useState } from "react";
import { Platform, Pressable, ScrollView, Text, View } from "react-native";
import { darkPalette } from "@/src/theme";
import { currentIssues, headline, type Level } from "./model";
import { fmt, pointsOf, span, useThresholds } from "./noc/shared";
import { runbookFor } from "./noc/runbooks";
import { levelFor } from "./noc/thresholds";
import { Gauge, Grid, StatTile, useLevelColor } from "./noc/Tiles";
import { TimeSeries } from "./noc/TimeSeries";
import type { Database, Endpoints, Flows, Topology } from "./noc/types";
import { useInsight } from "./noc/useInsight";
import type { OperationsData } from "./useOperationsData";
import { PaletteOverride, StatusMark, tint, useLayout, useOpsStyles } from "./ui";
import { nodeLevel } from "./views/TopologyView";
import { sastLocaleTimeString } from "@/src/utils/sast";

const ROTATE_MS = 15000;
const PANELS = ["Services", "Database", "Data flows"] as const;

/** Full-screen network operations wall: always dark, readable across a room, rotating its detail panel. */
export function NocWall({ ops, onExit }: { ops: OperationsData; onExit: () => void }) {
  return (
    <PaletteOverride.Provider value={darkPalette}>
      <Wall ops={ops} onExit={onExit} />
    </PaletteOverride.Provider>
  );
}

function Clock() {
  const { s, c } = useOpsStyles();
  const [now, setNow] = useState(() => new Date());
  useEffect(() => {
    const t = setInterval(() => setNow(new Date()), 1000);
    return () => clearInterval(t);
  }, []);
  return <Text style={[s.number, { fontSize: 28, fontWeight: "800", color: c.text }]}>{sastLocaleTimeString(now, [], { hour12: false })}</Text>;
}

function Wall({ ops, onExit }: { ops: OperationsData; onExit: () => void }) {
  const { s, c } = useOpsStyles();
  const { wide } = useLayout();
  const color = useLevelColor();
  const { th } = useThresholds();
  const ep = useInsight<Endpoints>("/api/operations/endpoints?minutes=5", 10000);
  const [panel, setPanel] = useState(0);
  const topo = useInsight<Topology>(panel === 0 ? "/api/operations/topology" : null, 15000);
  const db = useInsight<Database>(panel === 1 ? "/api/operations/database" : null, 15000);
  const flows = useInsight<Flows>(panel === 2 ? "/api/operations/flows?minutes=5" : null, 15000);
  const [paused, setPaused] = useState(false);
  useEffect(() => {
    if (paused || manualMonitoring()) return;
    const t = setInterval(() => setPanel((p) => (p + 1) % PANELS.length), ROTATE_MS);
    return () => clearInterval(t);
  }, [paused]);
  useEffect(() => {
    if (Platform.OS !== "web" || typeof document === "undefined") return;
    const key = (e: KeyboardEvent) => e.key === "Escape" && onExit();
    document.addEventListener("keydown", key);
    document.documentElement.requestFullscreen?.().catch(() => undefined);
    return () => {
      document.removeEventListener("keydown", key);
      if (document.fullscreenElement) document.exitFullscreen?.().catch(() => undefined);
    };
  }, [onExit]);

  const issues = useMemo(() => currentIssues(ops.data), [ops.data]);
  const head = headline(ops.phase, ops.data, issues);
  const rows = ep.data?.rows ?? [];
  const total = rows.reduce((n, r) => n + r.requests, 0);
  const errors = rows.reduce((n, r) => n + r.server_errors, 0);
  const errRate = total ? errors / total : 0;
  const p95 = ops.data?.api.p95_ms ?? null;
  const dbMs = ops.data?.database.latency_ms ?? null;
  const [start, end] = span(ep.data?.series);
  const d = db.data;
  const connPct = d?.connections ? (d.connections.total / d.connections.max) * 100 : null;
  const sizePct = d?.size.limit_bytes && d.size.bytes != null ? (d.size.bytes / d.size.limit_bytes) * 100 : null;
  const headColor = color(head.level);

  return (
    <View testID="noc-wall" style={{ flex: 1, backgroundColor: c.bg }}>
      <View style={{ flexDirection: "row", alignItems: "center", gap: 18, paddingHorizontal: 24, paddingVertical: 14, borderBottomWidth: 4, borderColor: headColor, backgroundColor: head.level === "none" ? c.paper : tint(headColor, 0.18) }}>
        <Text style={{ color: c.textSecondary, fontWeight: "800", letterSpacing: 2, fontSize: 13 }}>TRADEAPP · NETWORK OPERATIONS</Text>
        <StatusMark level={head.level} size={18} />
        <View style={{ flex: 1 }}>
          <Text style={{ color: headColor === c.textSecondary ? c.text : headColor, fontSize: 24, fontWeight: "800" }} numberOfLines={1}>{head.title}</Text>
          <Text style={s.meta} numberOfLines={1}>{head.detail}</Text>
        </View>
        <Clock />
        {manualMonitoring() ? <>
          <Text style={s.meta}>On demand · development only</Text>
          <Pressable testID="noc-refresh" accessibilityRole="button" onPress={ops.refresh} style={s.button}><Text style={s.buttonText}>Refresh</Text></Pressable>
        </> : null}
        <Pressable testID="noc-exit" accessibilityRole="button" accessibilityLabel="Leave the wall display" onPress={onExit} style={s.button}>
          <Text style={s.buttonText}>Exit (Esc)</Text>
        </Pressable>
      </View>
      <ScrollView contentContainerStyle={{ padding: 20, gap: 16 }}>
        <Grid gap={14}>
          <StatTile big label="Requests / min" value={fmt.count(total / 5)} level={ep.failing ? "warn" : "ok"} trend={pointsOf(ep.data?.series, "requests").map((p) => p.v ?? 0)} />
          <StatTile big label="Server error rate" value={fmt.rate(errRate)} level={levelFor(th, "api_error_rate", errRate)} note={`${errors} errors, 5 min`} />
          <StatTile big label="Slowest 5% of requests" value={p95 == null ? "n/a" : fmt.ms(p95)} level={levelFor(th, "api_p95_ms", p95)} />
          <StatTile big label="Database" value={dbMs == null ? "down" : fmt.ms(dbMs)} level={dbMs == null ? "down" : levelFor(th, "db_latency_ms", dbMs)} />
          <StatTile big label="Database TLS" value={ops.data?.database.tls?.status === "ok" ? "Verified" : ops.data?.database.tls?.status === "fail" ? "Failed" : ops.data?.database.tls?.status === "not_required" ? "Not required" : "Unknown"}
            level={ops.data?.database.tls?.status === "ok" ? "ok" : ops.data?.database.tls?.status === "fail" ? "down" : "none"} note={ops.data?.database.tls?.detail} />
          <StatTile big label="Open incidents" value={String(issues.length)} level={issues.length ? "down" : "ok"} />
        </Grid>
        <View style={{ flexDirection: wide ? "row" : "column", gap: 16, alignItems: "stretch" }}>
          <View style={[s.card, { flex: 2, padding: 16, gap: 18 }]}>
            <Text style={s.title}>Traffic and response time, last 15 minutes</Text>
            <TimeSeries testID="noc-traffic" startMs={start} endMs={end} format={fmt.count} height={130} series={[
              { label: "Requests", color: c.primary, points: pointsOf(ep.data?.series, "requests") },
              { label: "Server errors", color: c.danger, points: pointsOf(ep.data?.series, "server_errors") }]} />
            <TimeSeries startMs={start} endMs={end} format={fmt.ms} height={110} limits={th.api_p95_ms}
              series={[{ label: "slowest 5%", color: c.accent, points: pointsOf(ep.data?.series, "p95_ms") }]} />
          </View>
          <View style={[s.card, { flex: 1, padding: 16, gap: 10, minWidth: 280 }]}>
            <Text style={s.title}>{`Incident feed (${issues.length})`}</Text>
            {issues.length ? issues.slice(0, 8).map((i) => (
              <View key={i.key} testID={`noc-incident-${i.key}`} style={{ borderLeftWidth: 4, borderLeftColor: c.danger, paddingLeft: 10, gap: 2 }}>
                <Text style={[s.bodyStrong, { color: c.text }]} numberOfLines={2}>{i.title}</Text>
                <Text style={s.meta} numberOfLines={1}>{`Runbook: ${runbookFor(i.service)?.title ?? "see Runbooks"}`}</Text>
              </View>
            )) : <Text style={[s.body, { color: c.success, fontWeight: "700" }]}>No open incidents</Text>}
          </View>
        </View>
        <View style={[s.card, { padding: 16, gap: 12 }]}>
          <View style={{ flexDirection: "row", alignItems: "center", gap: 12 }}>
            <Text style={[s.title, { flex: 1 }]}>{PANELS[panel]}</Text>
            {PANELS.map((p, i) => (
              <Pressable key={p} accessibilityRole="button" accessibilityLabel={`Show ${p}`} onPress={() => { setPanel(i); setPaused(true); }}>
                <View style={{ width: 10, height: 10, borderRadius: 5, backgroundColor: i === panel ? c.text : c.border }} />
              </Pressable>
            ))}
            {!manualMonitoring() && <Pressable accessibilityRole="button" onPress={() => setPaused((x) => !x)} style={s.button}>
              <Text style={s.buttonText}>{paused ? "Rotate" : "Pause"}</Text>
            </Pressable>}
          </View>
          {(ep.failing || topo.failing || db.failing || flows.failing) && <Text style={[s.bodyStrong,{color:c.warning}]}>One or more readings are unavailable. Last known values shown.</Text>}
          {panel === 0 ? (
            <Grid gap={10}>
              {(topo.data?.nodes ?? []).map((n) => {
                const lv: Level = nodeLevel(n);
                return (
                  <View key={n.id} style={{ flexBasis: 190, flexGrow: 1, padding: 10, borderRadius: 8, borderWidth: 1,
                    borderColor: lv === "none" ? c.border : color(lv), borderStyle: n.status === "planned" ? "dashed" : "solid", gap: 4 }}>
                    <View style={{ flexDirection: "row", alignItems: "center", gap: 7 }}>
                      <StatusMark level={lv} size={10} />
                      <Text style={[s.bodyStrong, { flex: 1, fontSize: 13 }]} numberOfLines={1}>{n.name}</Text>
                    </View>
                    <Text style={[s.meta, { fontSize: 11, textTransform: "uppercase" }]}>{n.status}</Text>
                  </View>
                );
              })}
            </Grid>
          ) : panel === 1 ? (
            <Grid>
              <Gauge label="Connections" percent={connPct} level={levelFor(th, "db_connections_pct", connPct)}
                detail={d ? (d.connections ? `${d.connections.total} of ${d.connections.max}` : "Unknown: no answer in time") : "Loading"} />
              <Gauge label="Size of plan" unknownLabel={d?.size.bytes != null && !d.size.limit_bytes ? "Limit unknown" : "Not measured"} percent={sizePct} level={levelFor(th, "db_size_pct", sizePct)}
                detail={d?.size.bytes != null ? `${(d.size.bytes / 1024 / 1024).toFixed(1)} MiB measured · ${d.size.limit_bytes ? "against configured plan limit" : "plan limit not configured"}` : "Database size not measured"} />
              <Gauge label="Cache hit" percent={d?.cache_hit_ratio == null ? null : d.cache_hit_ratio * 100}
                level={levelFor(th, "db_cache_hit", d?.cache_hit_ratio)} detail="Reads served from memory" />
              <StatTile label="Waiting on locks" value={d ? String(d.waiting_locks) : "-"} level={levelFor(th, "waiting_locks", d?.waiting_locks)} />
            </Grid>
          ) : (
            <View style={{ gap: 6 }}>
              {(flows.data?.outbound ?? []).length ? flows.data!.outbound.map((r) => (
                <View key={r.key} style={{ flexDirection: "row", alignItems: "center", gap: 10 }}>
                  <StatusMark level={flows.failing ? "none" : ([levelFor(th, "provider_error_rate", r.error_rate),levelFor(th, "provider_p95_ms", r.p95_ms)].sort((a,b) => ["down","warn","ok","none"].indexOf(a) - ["down","warn","ok","none"].indexOf(b))[0])} size={10} />
                  <Text style={[s.bodyStrong, { flex: 1 }]}>{`API → ${r.key}`}</Text>
                  <Text style={[s.body, s.number]}>{`${fmt.count(r.per_minute)}/min · ${fmt.rate(r.error_rate)} failed · ${r.p95_ms == null ? "-" : fmt.ms(r.p95_ms)}`}</Text>
                </View>
              )) : <Text style={s.body}>{flows.failing ? "Traffic unavailable" : flows.data ? "No calls to outside providers in the last 5 minutes." : "Reading traffic…"}</Text>}
            </View>
          )}
        </View>
        <Text style={s.meta}>
          {`Health from the operations snapshot ${manualMonitoring() ? "on demand" : "every 5 s"}; traffic from ${ep.data?.scope ?? "this instance"}. ${ep.data?.accuracy ?? ""}.`}
        </Text>
      </ScrollView>
    </View>
  );
}
