import React, { useId } from "react";
import { StyleSheet, Text, View, useWindowDimensions } from "react-native";
import Svg, { Circle, Defs, LinearGradient, Path, Stop } from "react-native-svg";
import { sastLocaleDateString, sastMonthStart } from "@/src/utils/sast";
import { body } from "../fonts";
import { C, HOME } from "../tokens";
import { cumulative, type Period } from "./dashboardAnalytics";

const monthName = (month: number) => sastLocaleDateString(sastMonthStart(month), "en-GB", { month: "short" });
function minutes(value: number) {
  const n = Math.round(value);
  if (n >= 1440) return (n / 1440).toFixed(1) + "d";
  return n >= 60 ? Math.floor(n / 60) + "h " + n % 60 + "m" : n + " min";
}

function Trend({ current, previous, time }: { current: number | null; previous: number | null; time?: boolean }) {
  const label = time ? "Median" : "Average";
  if (current == null || previous == null) return <Text style={s.detail}>{label}</Text>;
  const change = time ? Math.round(current - previous) : Number((current - previous).toFixed(1));
  const good = time ? change < 0 : change > 0;
  const delta = !change ? "unchanged" : time ? minutes(Math.abs(change)) + (good ? " faster" : " slower")
    : (good ? "up " : "down ") + Math.abs(change).toFixed(1);
  return <Text style={s.detail}>{label} · <Text style={{ color: !change ? HOME.muted : good ? C.green : C.amber }}>{delta}</Text></Text>;
}

function DealsChart({ month, current, previous }: { month: number; current: Period; previous: Period }) {
  const fade = "deals" + useId().replace(/[^a-z0-9]/gi, "");
  const a = cumulative(current), b = cumulative(previous);
  const days = Math.max(a.length, b.length) - 1;
  const peak = Math.max(1, ...a, ...b);
  const x = (i: number) => 4 + 512 * i / days;
  const y = (v: number) => 55 - 48 * v / peak;
  const step = (values: number[]) => "M4 55" + values.slice(1).map((n, i) => "H" + x(i + 1) + "V" + y(n)).join("");
  const ticks = Array.from(new Set(Array.from({ length: 5 }, (_, i) => 1 + Math.round(i * (days - 1) / 4))));
  return <View style={s.chart}>
    <View style={[s.line, { flexWrap: "wrap", marginBottom: 4 }]}>
      <Text style={[s.label, { marginRight: "auto", ...body(600) }]}>Cumulative deals</Text>
      {[a, b].map((values, i) => <View key={i} style={[s.line, { gap: 5 }]}>
        <View style={{ width: 15, borderTopWidth: 2, borderColor: i ? C.sky : C.green, borderStyle: i ? "dashed" : "solid" }} />
        <Text style={s.detail}>{monthName(month - i)} · {values[values.length - 1]}</Text>
      </View>)}
    </View>
    <View accessible accessibilityRole="image" accessibilityLabel={[a, b].map((v, i) =>
      monthName(month - i) + " cumulative deals by day " + v.slice(1).join(", ")).join(". ")}>
      <Svg width="100%" height={58} viewBox="0 0 520 60" preserveAspectRatio="none" aria-hidden>
        <Defs><LinearGradient id={fade} x1="0%" y1="0%" x2="0%" y2="100%">
          <Stop offset="0" stopColor={C.green} stopOpacity={.23} /><Stop offset="1" stopColor={C.green} stopOpacity={0} />
        </LinearGradient></Defs>
        <Path d="M4 7H516M4 31H516M4 55H516" stroke={HOME.track} strokeDasharray="3 4" fill="none" />
        <Path d={step(a) + "V55H4Z"} fill={"url(#" + fade + ")"} />
        <Path d={step(a)} fill="none" stroke={C.green} strokeWidth={2.6} strokeLinejoin="round" />
        <Path d={step(b)} fill="none" stroke={C.sky} strokeDasharray="6 4" strokeWidth={2} />
        {[a, b].map((v, i) => <Circle key={i} cx={x(v.length - 1)} cy={y(v[v.length - 1])} r={i ? 3 : 4} fill={i ? C.sky : C.green} />)}
      </Svg>
      <View style={{ height: 16 }}>
        {ticks.map(day => <Text key={day} style={[s.detail, { position: "absolute", right: `${(days - day) / days * 100}%` }]}>{day}</Text>)}
      </View>
    </View>
  </View>;
}

export function MonthlyPerformance({ current, previous, month }: { current: Period & { deals: unknown[] }; previous: Period; month: number }) {
  const tight = useWindowDimensions().width < 480;
  const n = current.deals.length;
  const fields = [
    { label: "Time to first cover", value: current.first_minutes == null ? "—" : minutes(current.first_minutes),
      detail: <Trend current={current.first_minutes} previous={previous.first_minutes} time /> },
    { label: "Deal conversion", value: current.outcomes ? Math.round(n * 100 / current.outcomes) + "%" : "—",
      detail: <Text style={s.detail}>{n} of {current.outcomes} outcomes</Text> },
    { label: "Covers per vehicle", value: current.average == null ? "—" : current.average.toFixed(1),
      detail: <Trend current={current.average} previous={previous.average} /> },
  ];
  return <>
    <View style={{ flexDirection: "row", paddingVertical: 10, gap: tight ? 6 : 10 }}>
      {fields.map((f, i) => <View key={f.label} style={[{ flex: 1, gap: 2, minWidth: 0 }, i > 0 && { borderLeftWidth: 1,
        borderColor: HOME.divider, paddingLeft: tight ? 6 : 12 }]}>
        <Text style={[s.label, tight && { minHeight: 34 }]}>{f.label}</Text>
        <Text style={[s.number, { fontSize: tight ? 19 : 24 }]}>{f.value}</Text>
        {f.detail}
      </View>)}
    </View>
    <DealsChart month={month} current={current} previous={previous} />
  </>;
}

const s = StyleSheet.create({
  line: { flexDirection: "row", gap: 15, alignItems: "center" },
  chart: { borderTopColor: HOME.divider, borderTopWidth: 1, paddingTop: 8, marginTop: "auto" },
  label: { ...body(400), fontSize: 13, color: C.white },
  detail: { ...body(400), fontSize: 12, color: HOME.muted },
  number: { ...body(700), letterSpacing: -.65, color: C.white, fontVariant: ["tabular-nums"] },
});
