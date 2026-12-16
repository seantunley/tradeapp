import React, { useId, useState } from "react";
import { Pressable, Text, View } from "react-native";
import Svg, { Circle, Defs, Line, LinearGradient, Path, Stop } from "react-native-svg";
import { niceTop } from "../LatencyChart";
import { formatClock } from "../model";
import type { Series, TimeSeries } from "../noc/TimeSeries";
import { useOpsStyles } from "../ui";

type Point = { t: number; v: number };

// Split at unknown minutes. A single measured minute still gets a visible point.
function runs(series: Series, start: number, end: number, gap: number) {
  const groups: Point[][] = [];
  let current: Point[] = [];
  for (const { t, v } of series.points) {
    if (t < start || t > end) continue;
    if (v == null || !Number.isFinite(v)) { current = []; continue; }
    if (!current.length || t - current[current.length - 1].t > gap) {
      current = [];
      groups.push(current);
    }
    current.push({ t, v });
  }
  return groups;
}

export function DesktopPlot({ series, startMs, endMs, height = 160, format, limits, gapMs = 90000 }: React.ComponentProps<typeof TimeSeries>) {
  const { s, c } = useOpsStyles();
  const [width, setWidth] = useState(0);
  const [cursor, setCursor] = useState<number | null>(null);
  const gradient = "area" + useId().replace(/[^a-zA-Z0-9]/g, "");
  const traces = series.map(row => ({ ...row, groups: runs(row, startMs, endMs, gapMs) }));
  const max = Math.max(0, ...traces.flatMap(row => row.groups.flat().map(p => p.v)));
  const top = niceTop(Math.max(max * 1.06, limits && max >= limits.warn / 2 ? limits.crit * 1.05 : 0));
  const span = Math.max(1, endMs - startMs);
  const x = (t: number) => (t - startMs) / span * width;
  const y = (v: number) => height * (1 - v / top);
  const at = cursor == null ? endMs : startMs + cursor * span;
  const nearest = traces.map(row => row.groups.flat().reduce<Point | null>((best, p) =>
    Math.abs(p.t - at) < (cursor == null ? 60000 : 30001) && (!best || Math.abs(p.t - at) < Math.abs(best.t - at)) ? p : best, null));
  const read = (offset: number) => {
    if (width > 0 && Number.isFinite(offset)) setCursor(Math.max(0, Math.min(1, offset / width)));
  };
  const ticks = [0, .25, .5, .75, 1];
  return <View style={{ gap: 10 }}>
    <View style={{ flexDirection: "row", alignItems: "center", flexWrap: "wrap", gap: 12 }}>
      <Text style={s.meta}>{formatClock(nearest[0]?.t ?? at)}</Text>
      {traces.map((r, i) => <View key={r.label} style={{ flexDirection: "row", alignItems: "center", gap: 5 }}>
        <View style={{ width: 14, borderTopWidth: 2, borderColor: r.color, borderStyle: r.previous ? "dashed" : "solid" }}/>
        <Text style={[s.meta, { color: r.color }]}>{r.label} · {nearest[i] ? format(nearest[i]!.v) : "—"}</Text>
      </View>)}
    </View>
    <View style={{ flexDirection: "row", gap: 10, paddingVertical: 5 }}>
      <View style={{ width: 53 }}>{ticks.map(k => <Text key={k} style={[s.meta, { position: "absolute", right: 0, top: k * height - 8, fontSize: 11 }]}>
        {format((1 - k) * top)}
      </Text>)}</View>
      <Pressable accessibilityRole="image" accessibilityLabel={traces.map(t => t.label).join(", ")}
        style={{ flex: 1, height, marginRight: 6 }} onLayout={e => setWidth(e.nativeEvent.layout.width)}
        onPointerMove={e => read(e.nativeEvent.offsetX)} onPointerLeave={() => setCursor(null)}
        onPress={e => read(e.nativeEvent.locationX)}>
        {width > 0 && <Svg width={width} height={height} pointerEvents="none" style={{ overflow: "visible" }}>
          <Defs><LinearGradient id={gradient} x1="0%" x2="0%" y1="0%" y2="100%">
            <Stop offset="0%" stopColor={series[0].color} stopOpacity={.24}/>
            <Stop offset="100%" stopColor={series[0].color} stopOpacity={.01}/>
          </LinearGradient></Defs>
          {ticks.map(k => <Line key={k} x1={0} x2={width} y1={k * height} y2={k * height}
            stroke={c.borderLight} strokeDasharray="3 3"/>)}
          {limits && [limits.warn, limits.crit].map((value, i) => value <= top && <Line key={i} x1={0} x2={width}
            y1={y(value)} y2={y(value)} stroke={i ? c.danger : c.warning} strokeDasharray="5 4" opacity={.8}/>)}
          {traces.map(r => r.groups.map(group => {
            const first = group[0], last = group[group.length - 1];
            const path = group.map((p, i) => {
              if (!i) return "M" + x(p.t) + " " + y(p.v);
              const prev = group[i-1], mid = (x(prev.t) + x(p.t)) / 2;
              return `C${mid} ${y(prev.v)} ${mid} ${y(p.v)} ${x(p.t)} ${y(p.v)}`;
            }).join(" ");
            return <React.Fragment key={r.label + first.t}>
              {!r.previous && <Path d={path + " L" + x(last.t) + " " + height + " L" + x(first.t) + " " + height + " Z"} fill={"url(#" + gradient + ")"}/>}
              <Path d={path} fill="none" stroke={r.color} strokeWidth={r.previous ? 1.4 : 2.1} strokeLinejoin="round" strokeDasharray={r.previous ? "4 4" : undefined}/>
              {group.length === 1 && <Circle cx={x(first.t)} cy={y(first.v)} r={3} fill={r.color}/>}
            </React.Fragment>;
          }))}
          {nearest[0] && <Line x1={x(nearest[0].t)} x2={x(nearest[0].t)} y1={0} y2={height} stroke={c.textDisabled} strokeDasharray="3 3"/>}
          {nearest.map((p, i) => p && <Circle key={i} cx={x(p.t)} cy={y(p.v)} r={4.5} fill={traces[i].color} stroke={c.card} strokeWidth={2}/>)}
        </Svg>}
      </Pressable>
    </View>
    <View style={{ flexDirection: "row", justifyContent: "space-between", marginLeft: 55 }}>
      {ticks.map(k => <Text key={k} style={[s.meta, { fontSize: 11 }]}>{formatClock(startMs + k * span)}</Text>)}
    </View>
  </View>;
}
