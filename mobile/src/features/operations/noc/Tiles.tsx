import React from "react";
import { Pressable, Text, View } from "react-native";
import { Sparkline } from "../LatencyChart";
import type { Level } from "../model";
import { StatusMark, tint, useOpsStyles, useTone } from "../ui";

export function useLevelColor() {
  const { c } = useOpsStyles();
  return (level: Level) => (level === "down" ? c.danger : level === "warn" ? c.warning : level === "ok" ? c.success : c.textSecondary);
}

/** A big number for the NOC grid: coloured by its level, with a trend line; pressing it opens its detail. */
export function StatTile({
  label,
  value,
  level = "none",
  note,
  trend,
  onPress,
  big,
  testID,
}: {
  label: string;
  value: string;
  level?: Level;
  note?: string;
  trend?: number[];
  onPress?: () => void;
  big?: boolean;
  testID?: string;
}) {
  const { s, c } = useOpsStyles();
  const { color, bg } = useTone()(level);
  return (
    <Pressable
      testID={testID}
      disabled={!onPress}
      accessibilityRole={onPress ? "button" : "summary"}
      accessibilityLabel={`${label}: ${value}${note ? `, ${note}` : ""}`}
      onPress={onPress}
      style={({ pressed }) => [
        s.card,
        { padding: big ? 18 : 14, gap: 6, flexGrow: 1, flexBasis: big ? 220 : 170, minWidth: big ? 200 : 150,
          backgroundColor: bg === "transparent" ? c.card : bg, borderTopWidth: 4, borderTopColor: color },
        level === "down" || level === "warn" ? { borderColor: color, borderWidth: 2, borderTopWidth: 4 } : null,
        pressed && s.pressed,
      ]}
    >
      <View style={{ flexDirection: "row", alignItems: "center", gap: 8 }}>
        <StatusMark level={level} size={9} />
        <Text style={[s.meta, { flex: 1, fontWeight: "600" }]} numberOfLines={1}>{label}</Text>
      </View>
      <Text style={[s.number, { fontSize: big ? 38 : 26, fontWeight: "800", letterSpacing: -0.5, color: level === "none" ? c.text : color }]}
        numberOfLines={1} adjustsFontSizeToFit>
        {value}
      </Text>
      {trend && trend.length > 1 ? <Sparkline values={trend} color={color} width={big ? 180 : 120} height={big ? 34 : 24} /> : null}
      {note ? <Text style={s.meta} numberOfLines={2}>{note}</Text> : null}
    </Pressable>
  );
}

/** Capacity: used against its limit, the bar coloured by the measure's thresholds. */
export function Gauge({
  label,
  percent,
  level,
  detail,
  unknownLabel = "not measured",
  testID,
}: {
  label: string;
  percent: number | null;
  level: Level;
  detail: string;
  unknownLabel?: string;
  testID?: string;
}) {
  const { s, c } = useOpsStyles();
  const { color, bg } = useTone()(level);
  const p = percent == null ? null : Math.max(0, Math.min(100, percent));
  return (
    <View testID={testID} accessibilityLabel={`${label}: ${p == null ? unknownLabel : `${p.toFixed(0)} percent`}, ${detail}`}
      style={[s.card, { padding: 14, gap: 8, flexGrow: 1, flexBasis: 220, minWidth: 180, borderTopWidth: 4, borderTopColor: color,
        backgroundColor: bg === "transparent" ? c.card : bg }]}>
      <View style={{ flexDirection: "row", alignItems: "baseline", gap: 8 }}>
        <Text style={[s.meta, { flex: 1, fontWeight: "600" }]}>{label}</Text>
        <Text style={[s.number, { fontSize: 22, fontWeight: "800", color: p == null ? c.textSecondary : color }]}>
          {p == null ? unknownLabel : `${p.toFixed(p < 10 ? 1 : 0)}%`}
        </Text>
      </View>
      <View style={{ height: 10, borderRadius: 5, backgroundColor: tint(color, 0.2), overflow: "hidden" }}>
        {p != null ? <View style={{ width: `${p}%`, height: "100%", backgroundColor: color }} /> : null}
      </View>
      <Text style={s.meta}>{detail}</Text>
    </View>
  );
}

/** A responsive grid that fills the width: items wrap, never a centred column. */
export function Grid({ children, gap = 12 }: { children: React.ReactNode; gap?: number }) {
  return <View style={{ flexDirection: "row", flexWrap: "wrap", gap }}>{children}</View>;
}
