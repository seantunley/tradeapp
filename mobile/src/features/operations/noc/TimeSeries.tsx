import React, { useState } from "react";
import { Pressable, Text, View } from "react-native";
import { Segment, niceTop } from "../LatencyChart";
import { formatClock } from "../model";
import { useOpsStyles } from "../ui";

export type Series = { label: string; color: string; points: { t: number; v: number | null }[]; previous?: boolean };

/**
 * A time-series chart drawn with plain views (no chart library on the device). Several series share one scale;
 * a `previous` series (the period before, shifted onto this one) is drawn faint for comparison. Readings further
 * apart than `gapMs` are drawn as a gap, never joined. Tap or click anywhere to read the values at that time;
 * otherwise the newest values are shown. `limits` draws the warning and critical levels.
 */
export function TimeSeries({
  series,
  startMs,
  endMs,
  format,
  limits,
  height = 150,
  latestLabel = "Now",
  gapMs = 150000,
  testID,
}: {
  series: Series[];
  startMs: number;
  endMs: number;
  format: (v: number) => string;
  limits?: { warn: number; crit: number };
  height?: number;
  latestLabel?: string;
  gapMs?: number;
  testID?: string;
}) {
  const { s, c } = useOpsStyles();
  const [width, setWidth] = useState(0);
  const [cursor, setCursor] = useState<number | null>(null); // a time, ms
  const gutter = 56;
  const plotW = Math.max(0, width - gutter - 8);
  const values = series.flatMap((x) => x.points.map((p) => p.v)).filter((v): v is number => v != null && Number.isFinite(v));
  const highest = Math.max(0, ...values);
  const top = niceTop(Math.max(highest, limits && highest >= limits.warn * 0.5 ? limits.crit * 1.1 : 0));
  const xOf = (t: number) => ((t - startMs) / (endMs - startMs || 1)) * plotW;
  const yOf = (v: number) => height - (Math.min(v, top) / top) * height;
  const at = cursor ?? endMs;
  const readout = series.map((x) => {
    let best: { t: number; v: number | null } | null = null;
    for (const p of x.points) if (p.t <= at + gapMs / 2 && (!best || p.t > best.t)) best = p;
    return { label: x.label, color: x.color, previous: x.previous, v: best && at - best.t <= gapMs ? best.v : null };
  });

  return (
    <View testID={testID} onLayout={(e) => setWidth(e.nativeEvent.layout.width)}>
      <View style={{ flexDirection: "row", flexWrap: "wrap", gap: 14, marginBottom: 8 }}>
        <Text style={[s.meta, s.number]}>{cursor != null ? formatClock(cursor) : latestLabel}</Text>
        {readout.map((r) => (
          <View key={r.label} style={{ flexDirection: "row", alignItems: "center", gap: 6 }}>
            <View style={{ width: 10, height: r.previous ? 2 : 3, backgroundColor: r.color, opacity: r.previous ? 0.5 : 1 }} />
            <Text style={[s.meta, s.number]}>
              {r.label}: <Text style={{ color: c.text, fontWeight: "700" }}>{r.v == null ? "no reading" : format(r.v)}</Text>
            </Text>
          </View>
        ))}
      </View>
      <View style={{ flexDirection: "row" }}>
        <View style={{ width: gutter, height, justifyContent: "space-between" }}>
          {[top, top / 2, 0].map((v) => (
            <Text key={v} style={[s.meta, s.number, { fontSize: 11 }]} numberOfLines={1}>{format(v)}</Text>
          ))}
        </View>
        <Pressable
          accessibilityRole="image"
          accessibilityLabel={readout.map((r) => `${r.label} ${r.v == null ? "no reading" : format(r.v)}`).join(", ")}
          onPress={(e) => setCursor(cursor == null ? startMs + (e.nativeEvent.locationX / (plotW || 1)) * (endMs - startMs) : null)}
          style={{ width: plotW, height, borderLeftWidth: 1, borderBottomWidth: 1, borderColor: c.border }}
        >
          {[0.5].map((f) => (
            <View key={f} style={{ position: "absolute", left: 0, right: 0, top: height * f, height: 1, backgroundColor: c.borderLight }} />
          ))}
          {limits
            ? ([["warn", c.warning], ["crit", c.danger]] as const).map(([k, col]) =>
                limits[k] <= top ? (
                  <View key={k} style={{ position: "absolute", left: 0, right: 0, top: yOf(limits[k]), height: 1, backgroundColor: col, opacity: 0.6 }} />
                ) : null,
              )
            : null}
          {series.map((x) => {
            const pts = x.points.filter((p): p is { t: number; v: number } => p.v != null && Number.isFinite(p.v) && p.t >= startMs && p.t <= endMs);
            return pts.slice(1).map((p, i) =>
              p.t - pts[i].t > gapMs ? null : (
                <Segment key={`${x.label}${i}`} x1={xOf(pts[i].t)} y1={yOf(pts[i].v)} x2={xOf(p.t)} y2={yOf(p.v)}
                  color={x.previous ? x.color + "80" : x.color} thickness={x.previous ? 1.5 : 2.5} />
              ),
            );
          })}
          {cursor != null ? (
            <View style={{ position: "absolute", top: 0, bottom: 0, left: xOf(cursor), width: 1, backgroundColor: c.textSecondary }} />
          ) : null}
        </Pressable>
      </View>
      <View style={{ flexDirection: "row", justifyContent: "space-between", marginLeft: gutter, marginTop: 4 }}>
        {[startMs, (startMs + endMs) / 2, endMs].map((t) => (
          <Text key={t} style={[s.meta, s.number, { fontSize: 11 }]}>{formatClock(t)}</Text>
        ))}
      </View>
    </View>
  );
}
