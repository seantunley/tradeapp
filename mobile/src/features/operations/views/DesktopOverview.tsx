import React, { useState } from "react";
import { Pressable, Text, View } from "react-native";
import { Ionicons } from "@expo/vector-icons";
import Svg, { Circle } from "react-native-svg";
import { MiniTrend, WorkflowAdvice } from "./DesktopWorkflows";
import { formatClock, parseTime, serviceGroups, type Vital } from "../model";
import { Card, Row, StatusLabel, useLayout, useOpsStyles, type IconName } from "../ui";
import { useTheme } from "@/src/theme";
import type { Snapshot } from "../types";
import type { OperationsData } from "../useOperationsData";
import { WorkflowBoard, type WorkflowSelection } from "./WorkflowBoard";
import { ResponseHistory } from "./ResponseHistory";

const line = { flexDirection: "row", alignItems: "center", gap: 9 } as const;
const icons: Record<string, IconName> = { api: "pulse-outline", errors: "alert-circle-outline", database: "server-outline", pool: "git-network-outline" };
const destinations: Record<string, string> = { api: "performance", errors: "endpoints", database: "database", pool: "database" };

function VitalStrip({ data, vitals, open, stale, inspect }: { inspect?: boolean; data: Snapshot; vitals: Vital[]; open: (key: string) => void; stale: boolean }) {
  const { s, c } = useOpsStyles();
  const { width } = useLayout();
  const { mode } = useTheme();
  const db = data.database;
  const used = db.pool_max && db.pool_size != null && db.pool_idle != null ? (db.pool_size - db.pool_idle) / db.pool_max : null;
  return <View style={[{ flexDirection: "row", gap: width < 1200 ? 10 : 15 }, inspect && [s.card, { gap: 0, overflow: "hidden" }]]}>
    {vitals.map((v, index) => {
      const color = stale ? c.textSecondary : v.level === "down" ? c.danger : v.level === "warn" ? c.warning :
        [c.success, c.info, mode === "dark" ? "#B8A4FB" : "#6647A8", c.info][index];
      const missing = v.key === "errors" && (data.api.requests == null || data.api.errors == null);
      return <Pressable accessibilityRole="button" key={v.key} onPress={() => open(destinations[v.key])}
        style={({ pressed }) => [s.card, { flex: 1, padding: width < 1200 ? 12 : 17, gap: 7, borderRadius: 13 }, inspect && { borderRadius: 0, borderWidth: 0, borderLeftWidth: index ? 1 : 0 }, pressed && s.pressed]}>
        <View style={line}><Ionicons name={icons[v.key]} size={17} color={color}/>
          <Text style={[s.meta, { fontWeight: "600", flexShrink: 1 }]}>{v.label}</Text></View>
        <View style={[line, { justifyContent: "space-between", flexWrap: "wrap" }]}>
          <Text style={[s.number, { fontSize: width < 1200 ? 23 : 28, fontWeight: "700", letterSpacing: -.6, color: stale ? c.textSecondary : c.text }]}>
            {missing ? "—" : v.key === "pool" && used != null ? v.value.split(" of ")[0] : v.value.replace(/ (ms|s)$/, "")}
            {!missing && / (ms|s)$/.test(v.value) && <Text style={[s.meta, { fontSize: 15 }]}> {v.value.split(" ").pop()}</Text>}
            {v.key === "pool" && used != null && <Text style={[s.meta, { fontSize: 15 }]}> / {db.pool_max}</Text>}
          </Text>
          {v.trend.length > 1 && <MiniTrend values={v.trend} width={width < 1320 ? 52 : 82} height={29} color={color}/>}
          {v.key === "pool" && used != null && <View style={{ flexDirection: "row", gap: 3 }}>
            {Array.from({ length: 10 }, (_, i) => <View key={i} style={{ width: width < 1320 ? 3 : 6, height: 20, borderRadius: 2,
              backgroundColor: i < Math.round(used * 10) ? color : c.borderLight }}/>)}
          </View>}
        </View>
        <Text style={s.meta}>{stale ? "Last known reading" : missing ? "No complete reading" : v.note}</Text>
      </Pressable>;
    })}
  </View>;
}

function Coverage({ data, stale, open }: { data: Snapshot; stale: boolean; open: (id: string) => void }) {
  const { s, c } = useOpsStyles();
  const [expanded, setExpanded] = useState(false);
  const { monitored, unmonitored } = serviceGroups(data);
  const total = monitored.length + unmonitored.length;
  const groups = [
    { label: "Working", count: monitored.filter(x => x.level === "ok").length, color: c.success },
    { label: "Degraded", count: monitored.filter(x => x.level === "warn").length, color: c.warning },
    { label: "Down", count: monitored.filter(x => x.level === "down").length, color: c.danger },
    { label: "Unmonitored", count: unmonitored.length, color: c.textDisabled },
  ];
  const segments = groups.flatMap(g => Array<string>(g.count).fill(g.color));
  const circumference = Math.PI * 100;
  const tls = data.database.tls;
  const alerting = data.alerting;
  const box = data.shared?.outbox;
  const delivery = !alerting ? "Unknown" : !alerting.store || !alerting.webhook ? "Off" :
    (box?.oldest_seconds ?? 0) > 120 ? "Delayed" : data.shared_status !== "available" ? "Unavailable" : "Configured";
  return <Card title="Service coverage" style={{ flexGrow: 1 }} right={<Pressable accessibilityRole="button" accessibilityState={{ expanded }}
    onPress={() => setExpanded(v => !v)}><Text style={s.meta}>{expanded ? "Hide details ↑" : "View all ↓"}</Text></Pressable>}>
    <View style={[line, { paddingVertical: 13, justifyContent: "space-between", flexWrap: "wrap" }]}>
      <View style={{ width: 114, height: 114, justifyContent: "center", alignItems: "center" }}>
        <Svg width={112} height={112} viewBox="0 0 112 112" style={{ position: "absolute" }}>
          {segments.map((color, i) => <Circle key={i} cx={56} cy={56} r={50} strokeWidth={9} fill="none"
            stroke={stale || color === c.textDisabled ? c.borderLight : color} rotation={-90 + i * 360 / total} origin="56,56"
            strokeDasharray={[Math.max(.1, circumference / total - 2), circumference]} />)}
        </Svg>
        <Text style={[s.number, { fontSize: 24, fontWeight: "700" }]}>{monitored.length}<Text style={s.meta}> / {total}</Text></Text>
        <Text style={s.meta}>{stale ? "Last check" : "Checked"}</Text>
      </View>
      <View style={{ flex: 1, gap: 8 }}>
        {groups.map(g => <View key={g.label} style={line}>
          <View style={{ width: 7, height: 7, borderRadius: 4, backgroundColor: stale ? c.textDisabled : g.color }}/>
          <Text style={[s.meta, { flex: 1 }]}>{g.label}</Text><Text style={s.bodyStrong}>{g.count}</Text>
        </View>)}
      </View>
    </View>
    {[
      ["shield-checkmark-outline", tls?.status === "ok" ? "Verified client TLS" : "Client TLS", tls?.status === "ok" ? "Details" : "Review", "protection"],
      ["notifications-outline", "Alert delivery", delivery, "incidents"],
      ["server-outline", "Database checks", !data.economy ? "Unknown" : data.economy.background_database_probes === false ? "On demand" :
        data.economy.background_database_probes ? "Automatic" : "Unknown", "database"],
    ].map(([icon, name, value, destination]) => <Pressable key={name} accessibilityRole="button" onPress={() => open(destination)}
      style={[line, { paddingVertical: 12, paddingHorizontal: 21, marginHorizontal: -21, borderTopWidth: 1, borderColor: c.border }]}>
      <Ionicons name={icon as IconName} size={16} color={c.textSecondary}/>
      <Text style={[s.body, { fontSize: 13, flex: 1 }]}>{name}</Text>
      <Text style={[s.meta, !stale && ["Off", "Delayed", "Unavailable", "Review"].includes(value) && { color: c.warning }]}>{value}</Text>
      <Ionicons name="chevron-forward" size={13} color={c.textSecondary}/>
    </Pressable>)}
    {expanded && <>
      {monitored.map(svc => <Row key={svc.id}><View style={{ flex: 1 }}>
        <Text style={s.body}>{svc.name}</Text><Text style={s.meta}>{svc.detail}</Text></View>
        <StatusLabel level={stale ? "none" : svc.level} label={stale ? "Last known" : svc.level === "ok" ? "Working" : svc.level === "warn" ? "Slow" : "Down"}/>
      </Row>)}
      {!!unmonitored.length && <Text style={s.hint}>Unmonitored · {unmonitored.join(", ")}</Text>}
    </>}
  </Card>;
}

export function DesktopOverview({ ops, data, vitals, onOpenView, ...selection }: WorkflowSelection & {
  ops: OperationsData; data: Snapshot; vitals: Vital[]; onOpenView: (v: string) => void;
}) {
  const { s, c } = useOpsStyles();
  const stale = ops.phase !== "live";
  const groups = data.workflows?.rows;
  const quiet = !stale && !selection.inspect && !!groups?.length && !groups.some(r => r.requests);
  const showFirst = selection.inspect || quiet || data.shared_status === "not_configured";
  const history = <View style={{ flex: selection.inspect ? 1.42 : 1.95, gap: 6 }}>
    <ResponseHistory history={ops.history} data={data} end={parseTime(data.observed_at)} />
    {ops.historyAt && !ops.historyFailed ? <Text style={s.meta}>History received at {formatClock(ops.historyAt, true)} SAST</Text> : null}
  </View>;
  const coverage = <View style={{ flex: 1, minWidth: selection.inspect ? 366 : 300 }}><Coverage data={data} open={onOpenView} stale={stale}/></View>;
  const charts = <View style={{ flexDirection: "row", gap: 16 }}>{history}
    {quiet ? <View style={{ flex: 1, minWidth: selection.inspect ? 366 : 300 }}>
      <WorkflowAdvice selected={groups[0]} stale={stale} select={key => selection.setWorkflow?.(key)}/>
    </View> : coverage}
  </View>;
  const board = groups?.length ? <WorkflowBoard {...selection} summaryPanel={quiet ? coverage : undefined} stale={stale} data={data} onOpenView={onOpenView}/>
    : <Card title="Dealer workflows"><Text style={s.hint}>Workflow readings unavailable. Refresh to request a new snapshot.</Text></Card>;
  return <>
    <VitalStrip inspect={selection.inspect} open={onOpenView} data={data} vitals={vitals} stale={stale}/>
    {showFirst ? board : charts}
    {showFirst ? charts : board}
    {data.alerting?.preview && <Text style={[s.meta, { color: c.info }]}>Alerting is in preview. Keep independent uptime monitoring in place until external checks are confirmed.</Text>}
  </>;
}
