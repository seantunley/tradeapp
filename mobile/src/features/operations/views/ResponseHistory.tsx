import React, { useState } from "react";
import { Pressable, Text, View } from "react-native";
import { formatClock, formatMs, parseTime } from "../model";
import { Ionicons } from "@expo/vector-icons";
import { OpenSection } from "./DesktopRegister";
import { Card, Segmented, useLayout, useOpsStyles } from "../ui";
import { DesktopPlot } from "./DesktopPlot";
import type { HistoryPoint, Snapshot } from "../types";

type Metric = "api_p95_ms" | "database_ms";

// History contains one hour. Compare adjacent windows only when the previous one is available.
export function historyWindow(history: HistoryPoint[], server: string, key: Metric, end: number, minutes: number) {
  const span = minutes * 60000;
  const start = end - span;
  const rows = history.filter(p => p.instance === server)
    .map(p => ({ t: parseTime(p.at) ?? 0, v: p[key] }))
    .filter(p => p.t > start - span && p.t <= end)
    .sort((a, b) => a.t - b.t);
  const previous = minutes > 30 ? [] : rows.filter(p => p.t <= start).map(p => ({ ...p, t: p.t + span }));
  return { current: rows.filter(p => p.t > start), previous, start };
}

export function ResponseHistory({ data, end, history }: { data: Snapshot; end: number | null; history: HistoryPoint[] }) {
  const { s, c } = useOpsStyles();
  const { width } = useLayout();
  const open = React.useContext(OpenSection);
  const [minutes, setMinutes] = useState(15);
  const [picked, setPicked] = useState("");
  const [metric, setMetric] = useState<Metric>("api_p95_ms");
  const servers = Array.from(new Set([data.instance?.id ?? "", ...history.map(p => p.instance)].filter(Boolean)));
  const server = servers.includes(picked) ? picked : servers[0];
  const window = historyWindow(history, server, metric, end ?? 0, minutes);
  const compare = window.previous.some(p => p.v != null);
  const current = window.current.some(p => p.v != null);
  const off = data.shared_status === "not_configured" && !history.length;
  const chooseMetric = <Segmented<Metric> label="What to plot" value={metric} onChange={setMetric}
    options={[{ value: "api_p95_ms", label: "API p95" }, { value: "database_ms", label: "Database" }]}/>;
  return <Card title="Response time" style={{ flexGrow: 1, minHeight: 325 }} right={!off && <View style={{ flexDirection: "row", gap: 10 }}>
    {width >= 1280 && chooseMetric}
    <Segmented label="Time range" value={minutes} onChange={setMinutes}
    options={[{ value: 15, label: "15 min" }, { value: 30, label: "30 min" }, { value: 60, label: "1 hour" }]}/></View>}>
    <View style={{ gap: 12 }}>
      {!off && width < 1280 && <View style={{ alignSelf: "flex-start" }}>{chooseMetric}</View>}
      {servers.length > 1 && <View style={{ flexDirection: "row", flexWrap: "wrap", gap: 6 }}>
        {servers.map(id => <Text key={id} accessibilityRole="button" accessibilityState={{ selected: id === server }}
          style={[s.meta, { color: id === server ? c.primary : c.textSecondary }]} onPress={() => setPicked(id)}>Server {id.slice(0, 8)}</Text>)}
      </View>}
      {current && end ? <DesktopPlot key={server + minutes + metric} startMs={window.start} endMs={end}
        format={formatMs} latestLabel={formatClock(end)} height={174} gapMs={90000}
        series={[{ label: metric === "api_p95_ms" ? "API p95" : "Database", color: c.success, points: window.current },
          ...(compare ? [{ label: "Previous " + minutes + " min", color: c.textSecondary, previous: true, points: window.previous }] : [])]}/>
        : <View style={{ minHeight: 175, justifyContent: "center", alignItems: "center", gap: 12 }}>
          <Ionicons name="analytics-outline" size={26} color={c.textSecondary}/>
          <Text style={s.title}>{off ? "History is unavailable" : "No readings in this interval"}</Text>
          <Text style={[s.hint, { textAlign: "center" }]}>{off ? "Connect the operations store to keep response history." : "Choose a longer period or refresh after the next completed minute."}</Text>
          {off && <Pressable accessibilityRole="button" onPress={() => open("infrastructure")}><Text style={s.bodyStrong}>View setup →</Text></Pressable>}
        </View>}
    </View>
  </Card>;
}
