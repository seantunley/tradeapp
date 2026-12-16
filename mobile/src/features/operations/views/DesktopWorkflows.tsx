import React from "react";
import { Pressable, Text, View } from "react-native";
import Activity from "lucide-react-native/icons/activity";
import ArrowRight from "lucide-react-native/icons/arrow-right";
import CarFront from "lucide-react-native/icons/car-front";
import ChevronRight from "lucide-react-native/icons/chevron-right";
import CircleDashed from "lucide-react-native/icons/circle-dashed";
import FileText from "lucide-react-native/icons/file-text";
import HandCoins from "lucide-react-native/icons/hand-coins";
import House from "lucide-react-native/icons/house";
import Image from "lucide-react-native/icons/image";
import Info from "lucide-react-native/icons/info";
import KeyRound from "lucide-react-native/icons/key-round";
import Svg, { Circle, Defs, LinearGradient, Path, Stop } from "react-native-svg";
import { formatClock, formatNumber, levelOf } from "../model";
import { fmt } from "../noc/shared";
import { tasks } from "../workflowTasks";
import type { Workflow } from "../types";
import { DesktopBadge, tint, useLayout, useOpsStyles, useTone } from "../ui";

const icons: Record<string, typeof Activity> = {
  sign_in: KeyRound, get_cover: CarFront, photos: Image, trust_report: FileText, give_cover: HandCoins, home: House,
};
const line = { flexDirection: "row", alignItems: "center", gap: 9 } as const;
const name = (r: Workflow) => tasks[r.key]?.[0] ?? r.key;
const slow = (r: Workflow) => r.p95_ms != null && r.limits && r.p95_ms >= r.limits.p95_ms.warn;
const flagged = (r: Workflow) => r.status === "failed" || r.status === "degraded";

export function workflowPeriod(minutes: number, rows: Workflow[]) {
  return rows.some(r => !r.complete) ? minutes + " min · Partial window" : minutes + " completed minutes";
}

export function WorkflowIcon({ row, color, size = 16 }: { row: Workflow; color: string; size?: number }) {
  const Icon = icons[row.key] ?? Activity;
  return <Icon size={size} color={color} strokeWidth={1.6}/>;
}

export function useWorkflowStyle(stale: boolean) {
  const { c } = useOpsStyles();
  const tone = useTone();
  return (r: Workflow) => {
    const sampled = r.key === "home" && r.complete && r.requests > 0 && !flagged(r);
    const color = stale ? c.textSecondary : flagged(r) ? tone(levelOf(r.status)).color :
      !r.complete || !r.requests ? c.textSecondary : sampled ? c.info : tone(levelOf(r.status)).color;
    const label = stale ? "Last known" : !r.complete ? flagged(r) ? "Check · partial" : "Partial" :
      !r.requests ? "No samples" : r.status === "failed" ? "Critical" : r.status === "degraded" ? slow(r) ? "Slow" : "Check" :
      sampled ? "Sampled" : r.p95_ms == null ? "Low volume" : r.status === "healthy" ? "Normal" : "Unknown";
    return { color, label };
  };
}

// Draw only measured minutes. A gap breaks both the path and its fill.
export function MiniTrend({ values, color, width = 86, height = 22 }: {
  values: (number | null)[]; color: string; width?: number; height?: number;
}) {
  const { s } = useOpsStyles();
  const id = "trend" + React.useId().replace(/[^a-zA-Z0-9]/g, "");
  const known = values.filter((v): v is number => v != null);
  if (!known.length) return <Text style={s.meta}>—</Text>;
  const min = Math.min(...known), span = Math.max(...known) - min;
  const runs: {x: number; y: number}[][] = [];
  values.forEach((v, i) => {
    if (v == null) return;
    if (values[i - 1] == null) runs.push([]);
    runs[runs.length - 1].push({ x: 2 + i * (width - 4) / Math.max(1, values.length - 1),
      y: span ? 2 + (height - 6) * (1 - (v - min) / span) : height / 2 });
  });
  return <Svg width={width} height={height}>
    <Defs><LinearGradient id={id} x1="0%" x2="0%" y1="0%" y2="100%">
      <Stop offset="0%" stopColor={color} stopOpacity={.24}/><Stop offset="100%" stopColor={color} stopOpacity={0}/>
    </LinearGradient></Defs>
    {runs.map((points, i) => {
      const first = points[0];
      if (points.length === 1) return <Circle key={i} cx={first.x} cy={first.y} r={2} fill={color}/>;
      const d = points.map(({x,y}, j) => {
        if (!j) return `M${x} ${y}`;
        const prev = points[j-1], mid = (prev.x + x)/2;
        return `C${mid} ${prev.y} ${mid} ${y} ${x} ${y}`;
      }).join(" ");
      return <React.Fragment key={i}>
        <Path d={d + ` L${points[points.length-1].x} ${height} H${first.x} Z`} fill={`url(#${id})`}/>
        <Path d={d} stroke={color} strokeWidth={1.8} fill="none" strokeLinecap="round"/>
      </React.Fragment>;
    })}
  </Svg>;
}

type Props = {
  rows: Workflow[]; selected: Workflow; stale: boolean; inspect: boolean; select: (key: string) => void;
  start: number; end: number; minutes: number;
};
export function WorkflowTable({ rows, selected, stale, inspect, select, start, end, minutes }: Props) {
  const { s, c } = useOpsStyles();
  const { width } = useLayout();
  const style = useWorkflowStyle(stale);
  const trend = !inspect && width >= 1180;
  const tight = width < 1250;
  const gutter = tight ? 12 : 21;
  const row = { ...line, gap: tight ? 6 : 12, paddingHorizontal: gutter, borderTopWidth: 1, borderColor: c.border };
  const weights = trend ? [1.55, 1.15, .85, .7, .95, 1.05] : width < 1100 ? [1.4, 1.15, .83, .68, .86] : [1.4, .93, .72, .72, .78];
  const count = rows.filter(flagged).length;
  const missing = !rows.some(r => r.key === "home");
  return <View nativeID="ops-workflows" style={[s.card, { overflow: "hidden", flexGrow: 1 }]}>
    <View style={[line, { paddingHorizontal: gutter, paddingTop: 18, paddingBottom: 15 }]}>
      <View style={{ flex: 1, gap: 4 }}>
        <Text style={s.title} accessibilityRole="header">Dealer workflows</Text>
        <Text style={s.meta}>{formatClock(start)} – {formatClock(end)} SAST   ·   {workflowPeriod(minutes, rows)}</Text>
      </View>
      {inspect ? <DesktopBadge label={stale ? "Last known" : count === 1 && rows.some(r => r.complete && flagged(r) && slow(r)) ? "1 slow workflow" : count ? count + " flagged" : style(selected).label} color={style(rows.find(flagged) ?? selected).color}/> :
        <Pressable accessibilityRole="button" onPress={() => select(selected.key)} style={line}>
          <Text style={s.meta}>Inspect</Text><ArrowRight size={15} color={c.textSecondary}/>
        </Pressable>}
    </View>
    <View style={[row, { minHeight: 35, backgroundColor: c.paper }]}>
      {["Workflow", "Status", "Samples", "Failed", "p95", "Trend"].slice(0, weights.length).map((h,i) =>
        <Text key={h} style={[s.meta, { fontSize: 11.5, flex: weights[i], minWidth: i === 1 ? 82 : 0, textAlign: i > 1 ? "right" : "left" }]}>{h}</Text>)}
      <View style={{ width: 14 }}/>
    </View>
    {rows.map(r => {
      const active = inspect && r === selected;
      const { color, label } = style(r);
      return <Pressable key={r.key} testID={"workflow-" + r.key} accessibilityRole="button" accessibilityState={{ selected: active }}
        aria-selected={active} onPress={() => select(r.key)} style={({ pressed }) => [row, { flexGrow: 1, paddingVertical: 6,
          minHeight: inspect ? 64 : 45, backgroundColor: active ? tint(color,.08) : pressed ? c.cardElev : "transparent" }]}>
        {active && <View style={{ position: "absolute", left: 0, top: 0, bottom: 0, width: 3, backgroundColor: color }}/>}
        <View style={[line, { flex: weights[0], gap: tight ? 5 : 9 }]}>
          <WorkflowIcon row={r} color={active ? color : c.textSecondary}/>
          <Text style={[s.bodyStrong, { flexShrink: 1, fontSize: tight ? 12 : 13 }]}>{name(r)}</Text>
        </View>
        <View style={{ flex: weights[1], minWidth: 82 }}><DesktopBadge label={label} color={color}/></View>
        {[formatNumber(r.requests), r.requests ? String(r.server_errors) : "—", r.p95_ms == null ? "—" : fmt.ms(r.p95_ms)].map((value,i) =>
          <Text key={i} style={[s.number, { flex: weights[i+2], fontSize: tight ? 12 : 13, fontWeight: i === 2 ? "600" : "500",
            textAlign: "right", color: i === 2 && flagged(r) ? color : c.text }]}>{value}</Text>)}
        {trend && <View style={{ flex: weights[5], alignItems: "flex-end" }}>
          <MiniTrend color={color} width={tight ? 65 : 86} values={r.series.map(p => p.p95_ms)}/>
        </View>}
        <ChevronRight size={14} color={c.textSecondary}/>
      </Pressable>;
    })}
    <View style={[row, { paddingVertical: 11 }]}>
      <Info size={14} color={c.textSecondary}/>
      <Text style={[s.meta, { fontSize: 11.5, flex: 1 }]}>{missing ? "Home requires operator access and client sampling." :
        "95% of requests finished within the p95 time. Each workflow needs 20 samples."}</Text>
    </View>
  </View>;
}

export function WorkflowAdvice({ selected: r, stale, select }: Pick<Props,"selected"|"stale"|"select">) {
  const { s,c } = useOpsStyles();
  const { color } = useWorkflowStyle(stale)(r);
  const title = name(r);
  // The server assesses error rates against effective thresholds, including workflow overrides.
  const attention = !stale && flagged(r);
  const waiting = !stale && !attention && !r.server_errors && r.p95_ms == null;
  const warn = r.limits?.p95_ms.warn;
  const latency = attention && r.complete && slow(r) && !r.server_errors;
  const scale = Math.max(1, r.p95_ms ?? 0, r.limits?.p95_ms.crit ?? 0);
  const accent = waiting ? c.warning : color;
  const Icon = waiting ? CircleDashed : Activity;
  const heading = stale ? "Last known workflow" : waiting ? "Waiting for workflow samples" :
    latency ? title + " is slow" : attention ? "Check " + title : title;
  const detail = stale ? "Refresh to confirm the latest reading before investigating." :
    waiting ? "Each workflow needs 20 samples to show p95. A dash means there’s no reading yet." :
    latency && r.p95_ms != null && warn != null ?
      `95% of ${r.key === "get_cover" ? "submissions" : "requests"} finished within ${fmt.ms(r.p95_ms)}. ${r.p95_ms === warn ? "That matches the warning level." : `That’s ${fmt.ms(r.p95_ms-warn)} over the warning level.`}` :
      `${formatNumber(r.requests)} ${r.requests === 1 ? "sample" : "samples"} · ${r.server_errors} failed${r.complete ? "" : " · Partial window"}`;
  const bar = (label: string, value: number, fill: string) => <View style={{ gap: 7 }}>
    <View style={[line, { justifyContent: "space-between" }]}><Text style={s.meta}>{label}</Text>
      <Text style={[s.bodyStrong, { color: fill === color ? color : c.text }]}>{fmt.ms(value)}</Text></View>
    <View style={[s.track, {height: 6}]}><View style={{ height: 6, width: `${100 * value / scale}%`, backgroundColor: fill }}/></View>
  </View>;
  return <View style={[s.card, { padding: 21, gap: 16, flexGrow: 1 }]}>
    <View style={line}><Icon size={16} color={accent}/>
      <Text style={[s.meta, { fontSize: 10, fontWeight: "800", letterSpacing: 1.35, color: accent }]}>
        {stale ? "LAST KNOWN" : waiting ? "SAMPLING" : attention ? "NEEDS ATTENTION" : "WORKFLOW DETAIL"}
      </Text>
    </View>
    <View style={{ gap: 7 }}><Text style={[s.title, { fontSize: 19, lineHeight: 24 }]}>{heading}</Text>
      <Text style={s.hint}>{detail}</Text></View>
    {waiting && r.requests < 20 && <View style={{ gap: 7 }}>
      <View style={[line, { justifyContent: "space-between" }]}><Text style={s.meta}>{title}</Text><Text style={s.meta}>{r.requests} of 20</Text></View>
      <View style={[line, { gap: 4 }]}>{Array.from({length:20},(_,i) =>
        <View key={i} style={{ flex: 1, height: 10, borderRadius: 2, backgroundColor: i < r.requests ? c.info : c.borderLight }}/>)}</View>
    </View>}
    {!stale && r.p95_ms != null && <View style={{ gap: 12 }}>
      {bar(title, r.p95_ms, color)}{warn != null && bar("Warning level", warn, "#6C7987")}
    </View>}
    {!stale && <Text style={s.hint}>{waiting ? "Refresh after the next period of dealer activity." :
      latency && r.key === "get_cover" ? "Check submission times alongside photo uploads to narrow down the delay." : tasks[r.key]?.[2]}</Text>}
    <View style={{ flex: 1 }}/>
    <Pressable accessibilityRole="button" style={[s.button, { backgroundColor: c.cardElev }]} onPress={() => select(r.key)}>
      <Text style={s.buttonText}>{(waiting || stale ? "Inspect " : "Investigate ") + title}</Text><ArrowRight color={c.text} size={15}/>
    </Pressable>
  </View>;
}
