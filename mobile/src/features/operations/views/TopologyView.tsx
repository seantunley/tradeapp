import React from "react";
import { Text, View } from "react-native";
import { Ionicons } from "@expo/vector-icons";
import { levelOf, type Level } from "../model";
import { fmt, pointsOf, span, useThresholds } from "../noc/shared";
import { levelFor } from "../noc/thresholds";
import { TimeSeries } from "../noc/TimeSeries";
import type { Flows, Topology, TopologyNode } from "../noc/types";
import { useInsight } from "../noc/useInsight";
import { Card, Empty, StatusMark, tint, useLayout, useOpsStyles, useTone } from "../ui";

const LANES: [TopologyNode["group"], string][] = [["clients", "Clients"], ["edge", "Edge"], ["app", "Application"],
  ["data", "Data"], ["providers", "Outside providers"]];

export function nodeLevel(n: TopologyNode): Level {
  return n.status === "planned" ? "none" : levelOf(n.status);
}

function Node({ n, dependsOn }: { n: TopologyNode; dependsOn: string[] }) {
  const { s, c } = useOpsStyles();
  const level = nodeLevel(n);
  const planned = n.status === "planned";
  const tone = useTone()(level);
  const color = planned ? c.info : tone.color;
  const bg = planned ? tint(c.info, 0.06) : tone.bg;
  return (
    <View testID={`topology-${n.id}`} accessibilityLabel={`${n.name}: ${planned ? "planned" : n.status}`}
      style={[s.card, { padding: 10, gap: 4, borderLeftWidth: 5, borderLeftColor: color, backgroundColor: bg,
        borderColor: level === "none" && !planned ? c.border : tint(color, 0.45) }, planned && { borderStyle: "dashed" }]}>
      <View style={{ flexDirection: "row", alignItems: "center", gap: 7 }}>
        <StatusMark level={level} size={9} />
        <Text style={[s.bodyStrong, { flex: 1, fontSize: 13 }]} numberOfLines={2}>{n.name}</Text>
      </View>
      <View style={{ alignSelf: "flex-start", backgroundColor: tint(color, 0.18), borderRadius: 999, paddingHorizontal: 8, paddingVertical: 2 }}>
        <Text style={[s.meta, { color, fontWeight: "800", textTransform: "uppercase", fontSize: 10, letterSpacing: 0.5 }]}>
          {planned ? "Planned" : n.status === "unknown" ? "No data" : n.status}
        </Text>
      </View>
      <Text style={s.meta} numberOfLines={3}>{planned ? `Needs: ${n.needs}` : n.source}</Text>
      {dependsOn.length ? <Text style={[s.meta, { fontSize: 11 }]} numberOfLines={2}>{`→ ${dependsOn.join(", ")}`}</Text> : null}
    </View>
  );
}

/** Every service in the catalogue, by layer, with live or planned status; and the measured data flows. */
export function TopologyView() {
  const { s, c } = useOpsStyles();
  const { wide } = useLayout();
  const { th } = useThresholds();
  const topo = useInsight<Topology>("/api/operations/topology", 15000);
  const flows = useInsight<Flows>("/api/operations/flows?minutes=5", 10000);
  const t = topo.data;
  if (!t) return <Card><Empty icon="git-network-outline" title={topo.failing ? "Topology unavailable. Retrying." : "Loading topology"} /></Card>;
  const name = Object.fromEntries(t.nodes.map((n) => [n.id, n.name]));
  const deps = (id: string) => t.edges.filter((e) => e.from === id).map((e) => name[e.to] ?? e.to);
  const f = flows.data;
  const [start, end] = span(f?.series.api);
  const palette = [c.primary, c.warning, c.success, c.accent, c.danger, c.neon];

  return (
    <View style={{ gap: 16 }}>
      <Card title="Topology" hint={"Each service in its layer, coloured by its live status. A dashed card is planned: it shows what it still needs."
        + (topo.failing ? " Not updating: showing the last reading." : "")}>
        <View style={{ flexDirection: wide ? "row" : "column", gap: 10, alignItems: "stretch" }}>
          {LANES.map(([group, label], i) => (
            <React.Fragment key={group}>
              <View style={{ flex: 1, gap: 8, minWidth: 0 }}>
                <Text style={[s.meta, { fontWeight: "800", textTransform: "uppercase", letterSpacing: 0.6, color: c.info }]}>{label}</Text>
                {t.nodes.filter((n) => n.group === group).map((n) => <Node key={n.id} n={n} dependsOn={deps(n.id)} />)}
              </View>
              {i < LANES.length - 1 ? (
                <View style={{ justifyContent: "center", alignItems: "center" }}>
                  <Ionicons name={wide ? "arrow-forward" : "arrow-down"} size={18} color={c.textSecondary} />
                </View>
              ) : null}
            </React.Fragment>
          ))}
        </View>
      </Card>
      <Card title="Data flows" hint={f ? `Last 5 minutes. ${f.scope}. ${f.accuracy}.${f.outbound_scope ? ` Outbound: ${f.outbound_scope}.` : ""}` : "Loading"}>
        {f ? (
          <View style={{ gap: 14 }}>
            <Text style={s.body}>
              {`Clients → API: ${fmt.count(f.inbound.per_minute)} requests/min, ${f.inbound.server_errors} server errors.`}
            </Text>
            {f.outbound.length ? (
              <>
                {f.outbound.map((r) => {
                  const lv = [levelFor(th, "provider_error_rate", r.error_rate), levelFor(th, "provider_p95_ms", r.p95_ms)];
                  const level: Level = lv.includes("down") ? "down" : lv.includes("warn") ? "warn" : "ok";
                  return (
                    <View key={r.key} testID={`flow-${r.key}`} style={{ flexDirection: "row", alignItems: "center", gap: 10, paddingVertical: 6,
                      borderBottomWidth: 1, borderColor: c.borderLight }}>
                      <StatusMark level={level} size={9} />
                      <Text style={[s.bodyStrong, { flex: 1 }]}>{`API → ${r.key}`}</Text>
                      <Text style={[s.meta, s.number, { width: 110, textAlign: "right" }]}>{`${fmt.count(r.per_minute)}/min`}</Text>
                      <Text style={[s.meta, s.number, { width: 110, textAlign: "right", color: r.server_errors ? c.danger : c.textSecondary }]}>
                        {`${fmt.rate(r.error_rate)} failed`}</Text>
                      <Text style={[s.meta, s.number, { width: 90, textAlign: "right" }]}>{r.p95_ms == null ? "-" : fmt.ms(r.p95_ms)}</Text>
                    </View>
                  );
                })}
                <TimeSeries testID="flows-chart" startMs={start} endMs={end} format={fmt.count}
                  series={Object.entries(f.series.providers).map(([k, pts], i) => ({ label: k, color: palette[i % palette.length], points: pointsOf(pts, "requests") }))} />
              </>
            ) : <Empty icon="swap-horizontal-outline" title="No calls to outside providers in the last 5 minutes" />}
          </View>
        ) : <Empty icon="swap-horizontal-outline" title={flows.failing ? "Data flows unavailable. Retrying." : "Loading data flows"} />}
      </Card>
    </View>
  );
}
