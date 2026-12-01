import React, { useMemo, useState } from "react";
import { Pressable, Text, View } from "react-native";
import { LIMITS, formatClock, formatMs, formatNumber, parseTime } from "./model";
import type { HistoryPoint } from "./types";
import { Card, Empty, Segmented, useOpsStyles } from "./ui";

type Metric = "api_p95_ms" | "database_ms";

const PLOT_HEIGHT = 168;
const GUTTER = 64; // room for the y-axis labels
const GAP_MS = 90000; // readings arrive once a minute; a longer silence is drawn as a gap

/** A straight line between two points, drawn as a rotated bar so it needs no SVG library. */
export function Segment({
  x1,
  y1,
  x2,
  y2,
  color,
  thickness = 2,
}: {
  x1: number;
  y1: number;
  x2: number;
  y2: number;
  color: string;
  thickness?: number;
}) {
  const dx = x2 - x1;
  const dy = y2 - y1;
  const length = Math.hypot(dx, dy);
  return (
    <View
      pointerEvents="none"
      style={{
        position: "absolute",
        left: (x1 + x2 - length) / 2,
        top: (y1 + y2 - thickness) / 2,
        width: length,
        height: thickness,
        borderRadius: thickness / 2,
        backgroundColor: color,
        transform: [{ rotate: Math.atan2(dy, dx) + "rad" }],
      }}
    />
  );
}

/** A round top for the scale: 1, 2 or 5 times a power of ten. */
export function niceTop(value: number): number {
  if (!(value > 0)) return 1;
  const power = Math.pow(10, Math.floor(Math.log10(value)));
  const lead = value / power;
  return (lead <= 1 ? 1 : lead <= 2 ? 2 : lead <= 5 ? 5 : 10) * power;
}

export function Sparkline({
  values,
  color,
  width = 72,
  height = 22,
}: {
  values: number[];
  color: string;
  width?: number;
  height?: number;
}) {
  if (values.length < 2) return <View style={{ width, height }} />;
  const max = Math.max(...values);
  const min = Math.min(...values);
  const span = max - min || 1;
  const x = (i: number) => (i / (values.length - 1)) * width;
  const y = (v: number) => height - 2 - ((v - min) / span) * (height - 4);
  return (
    <View accessibilityElementsHidden importantForAccessibility="no-hide-descendants" style={{ width, height }}>
      {values.slice(1).map((v, i) => (
        <Segment key={i} x1={x(i)} y1={y(values[i])} x2={x(i + 1)} y2={y(v)} color={color} thickness={1.5} />
      ))}
    </View>
  );
}

/**
 * Response time over the last hour for one server instance. The right edge is the time of the newest reading
 * from the server, not the last plotted sample, so an instance that stopped reporting shows as a gap.
 */
export function LatencyChart({
  history,
  endMs,
  storeOn,
}: {
  history: HistoryPoint[];
  endMs: number | null;
  storeOn: boolean;
}) {
  const { s, c } = useOpsStyles();
  const [metric, setMetric] = useState<Metric>("api_p95_ms");
  const [minutes, setMinutes] = useState(60);
  const [picked, setPicked] = useState("");
  const [hover, setHover] = useState<number | null>(null);
  const [width, setWidth] = useState(0);

  const instances = useMemo(() => {
    const newest = new Map<string, number>();
    for (const p of history) {
      const t = parseTime(p.at);
      if (t != null) newest.set(p.instance, Math.max(newest.get(p.instance) ?? 0, t));
    }
    return Array.from(newest.entries())
      .sort((a, b) => b[1] - a[1])
      .map(([id]) => id);
  }, [history]);
  const instance = instances.includes(picked) ? picked : instances[0];

  const rows = useMemo(
    () =>
      history
        .filter((p) => p.instance === instance)
        .map((p) => ({ t: parseTime(p.at), api_p95_ms: p.api_p95_ms, database_ms: p.database_ms }))
        .filter((p): p is { t: number; api_p95_ms: number | null; database_ms: number | null } => p.t != null)
        .sort((a, b) => a.t - b.t),
    [history, instance],
  );

  const limit = metric === "api_p95_ms" ? LIMITS.apiMs : LIMITS.databaseMs;
  const end = endMs ?? (rows.length ? rows[rows.length - 1].t : 0);
  const start = end - minutes * 60000;
  const visible = rows
    .filter((p) => p.t >= start && p.t <= end + 60000)
    .map((p) => ({ t: p.t, v: p[metric] }))
    .filter((p): p is { t: number; v: number } => p.v != null && Number.isFinite(p.v));
  const highest = visible.length ? Math.max(...visible.map((p) => p.v)) : 0;
  const showLimit = highest >= limit * 0.5;
  const top = niceTop(Math.max(highest, showLimit ? limit * 1.15 : 0));
  const plotWidth = Math.max(0, width - GUTTER - 12);
  const xOf = (t: number) => Math.min(plotWidth, Math.max(0, ((t - start) / (end - start || 1)) * plotWidth));
  const yOf = (v: number) => PLOT_HEIGHT - (Math.min(v, top) / top) * PLOT_HEIGHT;
  const coords = visible.map((p) => ({ ...p, x: xOf(p.t), y: yOf(p.v) }));
  const last = coords[coords.length - 1];
  const shown = hover != null && coords[hover] ? coords[hover] : null;
  const strip = coords.length > 1 ? Math.max(8, plotWidth / coords.length) : 24;

  const controls = (
    <View style={{ flexDirection: "row", flexWrap: "wrap", gap: 8 }}>
      <Segmented
        label="What to plot"
        value={metric}
        onChange={(m) => {
          setMetric(m);
          setHover(null);
        }}
        options={[
          { value: "api_p95_ms", label: "Requests" },
          { value: "database_ms", label: "Database" },
        ]}
      />
      <Segmented
        label="Time range"
        value={minutes}
        onChange={(m) => {
          setMinutes(m);
          setHover(null);
        }}
        options={[
          { value: 15, label: "15 min" },
          { value: 30, label: "30 min" },
          { value: 60, label: "1 hour" },
        ]}
      />
      {instances.length > 1 ? (
        <Segmented
          label="Server instance"
          value={instance}
          onChange={(id) => {
            setPicked(id);
            setHover(null);
          }}
          options={instances.slice(0, 4).map((id, i) => ({ value: id, label: "Server " + (i + 1) }))}
        />
      ) : null}
    </View>
  );

  if (!storeOn && !history.length) {
    return (
      <Card title="Response time">
        <Empty
          icon="analytics-outline"
          title="No history to chart yet"
          detail="The current readings above are live. To keep an hour of history, the server needs its operations database switched on (OPS_DATABASE_URL)."
        />
      </Card>
    );
  }

  return (
    <Card
      title="Response time"
      hint={
        metric === "api_p95_ms"
          ? "How long the slowest 5% of requests take, minute by minute."
          : "How long the database takes to answer a test query."
      }
    >
      <View style={{ gap: 14 }}>
        {controls}
        <View onLayout={(e) => setWidth(e.nativeEvent.layout.width)} style={{ height: PLOT_HEIGHT + 26 }}>
          {!coords.length ? (
            <View style={{ flex: 1, justifyContent: "center" }}>
              <Empty
                icon="analytics-outline"
                title={"No readings in the last " + (minutes === 60 ? "hour" : minutes + " minutes")}
              />
            </View>
          ) : width > 0 ? (
            <>
              {[top, top / 2, 0].map((value, i) => (
                <View
                  key={i}
                  pointerEvents="none"
                  style={{
                    position: "absolute",
                    left: 0,
                    right: 0,
                    top: (i * PLOT_HEIGHT) / 2 - 8,
                    height: 16,
                    flexDirection: "row",
                    alignItems: "center",
                  }}
                >
                  <Text
                    numberOfLines={1}
                    style={[
                      s.meta,
                      s.number,
                      { width: GUTTER - 8, textAlign: "right", color: c.textSecondary, fontSize: 11 },
                    ]}
                  >
                    {formatNumber(value, value < 10 && value % 1 ? 1 : 0)}
                    {i === 0 ? " ms" : ""}
                  </Text>
                  <View
                    style={{
                      flex: 1,
                      marginLeft: 8,
                      marginRight: 12,
                      height: 1,
                      backgroundColor: i === 2 ? c.borderLight : c.border,
                    }}
                  />
                </View>
              ))}
              <View style={{ position: "absolute", left: GUTTER, top: 0, width: plotWidth, height: PLOT_HEIGHT }}>
                {showLimit ? (
                  <View
                    pointerEvents="none"
                    style={{
                      position: "absolute",
                      left: 0,
                      right: 0,
                      top: yOf(limit),
                      flexDirection: "row",
                      alignItems: "center",
                    }}
                  >
                    <View
                      style={{ flex: 1, borderTopWidth: 1, borderStyle: "dashed", borderColor: c.danger, opacity: 0.7 }}
                    />
                    <Text style={[s.meta, { position: "absolute", left: 0, top: -17, fontSize: 11, color: c.danger }]}>
                      Slow above {limit} ms
                    </Text>
                  </View>
                ) : null}
                {coords.slice(1).map((b, i) => {
                  const a = coords[i];
                  if (b.t - a.t > GAP_MS) return null;
                  return <Segment key={b.t} x1={a.x} y1={a.y} x2={b.x} y2={b.y} color={c.text} />;
                })}
                {coords.map((p) =>
                  p.v > limit ? (
                    <View
                      key={p.t}
                      pointerEvents="none"
                      style={{
                        position: "absolute",
                        left: p.x - 3,
                        top: p.y - 3,
                        width: 6,
                        height: 6,
                        borderRadius: 3,
                        backgroundColor: c.danger,
                      }}
                    />
                  ) : null,
                )}
                {last && !shown ? (
                  <View
                    pointerEvents="none"
                    style={{
                      position: "absolute",
                      left: last.x - 5,
                      top: last.y - 5,
                      width: 10,
                      height: 10,
                      borderRadius: 5,
                      borderWidth: 2,
                      borderColor: c.card,
                      backgroundColor: last.v > limit ? c.danger : c.text,
                    }}
                  />
                ) : null}
                {shown ? (
                  <>
                    <View
                      pointerEvents="none"
                      style={{
                        position: "absolute",
                        left: shown.x,
                        top: 0,
                        width: 1,
                        height: PLOT_HEIGHT,
                        backgroundColor: c.textSecondary,
                      }}
                    />
                    <View
                      pointerEvents="none"
                      style={{
                        position: "absolute",
                        left: shown.x - 5,
                        top: shown.y - 5,
                        width: 10,
                        height: 10,
                        borderRadius: 5,
                        borderWidth: 2,
                        borderColor: c.card,
                        backgroundColor: shown.v > limit ? c.danger : c.text,
                      }}
                    />
                    <View
                      pointerEvents="none"
                      style={{
                        position: "absolute",
                        left: Math.min(Math.max(0, shown.x - 60), Math.max(0, plotWidth - 120)),
                        top: shown.y > 64 ? shown.y - 58 : shown.y + 14,
                        width: 120,
                        paddingVertical: 6,
                        paddingHorizontal: 10,
                        borderRadius: 6,
                        borderWidth: 1,
                        borderColor: c.borderLight,
                        backgroundColor: c.cardElev,
                      }}
                    >
                      <Text style={[s.bodyStrong, s.number]}>{formatMs(shown.v)}</Text>
                      <Text style={[s.meta, s.number]}>at {formatClock(shown.t)}</Text>
                    </View>
                  </>
                ) : null}
                {coords.map((p, i) => (
                  <Pressable
                    key={p.t}
                    accessibilityLabel={formatClock(p.t) + ", " + formatMs(p.v)}
                    onHoverIn={() => setHover(i)}
                    onHoverOut={() => setHover((h) => (h === i ? null : h))}
                    onPress={() => setHover((h) => (h === i ? null : i))}
                    style={{ position: "absolute", left: p.x - strip / 2, top: 0, width: strip, height: PLOT_HEIGHT }}
                  />
                ))}
              </View>
              <View
                pointerEvents="none"
                style={{
                  position: "absolute",
                  left: GUTTER,
                  right: 12,
                  top: PLOT_HEIGHT + 8,
                  flexDirection: "row",
                  justifyContent: "space-between",
                }}
              >
                <Text style={[s.meta, s.number, { fontSize: 11 }]}>{formatClock(start)}</Text>
                <Text style={[s.meta, s.number, { fontSize: 11 }]}>{formatClock((start + end) / 2)}</Text>
                <Text style={[s.meta, s.number, { fontSize: 11 }]}>{formatClock(end)}</Text>
              </View>
            </>
          ) : null}
        </View>
      </View>
    </Card>
  );
}
