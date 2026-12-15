import React, { useState } from "react";
import { Pressable, Text, TextInput, View } from "react-native";
import { Ionicons } from "@expo/vector-icons";
import Svg, { Path } from "react-native-svg";
import { formatClock, formatNumber, levelOf, parseTime, type Level } from "../model";
import { fmt, pointsOf, span } from "../noc/shared";
import { TimeSeries } from "../noc/TimeSeries";
import type { Flows, MeterRow, Topology, TopologyNode } from "../noc/types";
import { Segmented, StatusMark, tint, useDetailsTarget, useLayout, useOpsStyles, useTone, type IconName } from "../ui";

const row = { flexDirection: "row", alignItems: "center" } as const;
const ends = { ...row, justifyContent: "space-between", gap: 8 } as const;
const small = { fontSize: 11, fontWeight: "700", textTransform: "uppercase", letterSpacing: 0.9 } as const;
const names: Record<string, string> = {
  api: "TradeApp API",
  vehicle_reports: "Vehicle data",
  storage: "File storage",
  web: "Web app",
  mobile: "Mobile apps",
  webhooks: "Webhooks",
  database: "Primary database",
  push: "Push notifications",
};
const icons: Record<string, IconName> = {
  web: "desktop-outline",
  mobile: "phone-portrait-outline",
  webhooks: "swap-horizontal-outline",
  api: "server-outline",
  database: "layers-outline",
  storage: "folder-open-outline",
  vehicle_reports: "car-outline",
  push: "notifications-outline",
};
const levelNames = { ok: "Healthy", warn: "Degraded", down: "Critical", none: "Unmeasured" };
const ms = (v?: number | null) => (v == null ? "—" : fmt.ms(v));
const failed = (r: MeterRow) => r.failures ?? r.server_errors;
const count = (a: MeterRow[]) => a.reduce((n, r) => n + r.requests, 0);
function state(n: TopologyNode) {
  if (n.latency_only) return "Slow";
  if (n.status === "planned") return "Planned";
  if (n.status === "disabled") return "Off by design";
  if (n.status === "not_configured") return "Setup pending";
  if (n.status === "unknown" && /^no (calls|sign-ins|app requests|traffic)/i.test(n.source)) return "No traffic";
  if (n.id === "authentication" && n.status === "unknown") {
    if (n.source?.includes("too few samples")) return "Low volume";
    if (n.source?.includes("partial window")) return "Partial";
  }
  return levelNames[levelOf(n.status)];
}

function LinkLines({
  incoming,
  colours,
  selected,
  seen = [],
}: {
  incoming: boolean;
  colours: string[];
  selected: number;
  seen?: boolean[];
}) {
  return (
    <View style={{ flex: 0.38, height: 360 }} pointerEvents="none">
      <Svg width="100%" height={360} viewBox="0 0 64 360" preserveAspectRatio="none">
        {colours.map((colour, i) => {
          const y = (incoming ? 15 : 0) + ((i + 0.5) * (incoming ? 330 : 360)) / colours.length;
          const a = incoming ? y : 180,
            b = incoming ? 180 : y;
          return (
            <React.Fragment key={i}>
              <Path
                d={`M0 ${a} C34 ${a} 30 ${b} 58 ${b}`}
                fill="none"
                stroke={colour}
                strokeWidth={selected === i ? 3 : 1.7}
                strokeDasharray={!seen[i] ? "5 5" : undefined}
              />
              <Path d={`M54 ${b - 4} L62 ${b} L54 ${b + 4}`} stroke={colour} strokeWidth={2} fill="none" />
            </React.Fragment>
          );
        })}
      </Svg>
    </View>
  );
}

type Props = {
  legacy?: boolean;
  graph: Topology;
  flows?: Flows;
  stale: boolean;
  minutes: number;
  setMinutes: (v: number) => void;
};
export function FlowBoard({ graph, flows, stale, minutes, setMinutes, legacy }: Props) {
  const { c, s } = useOpsStyles();
  const tone = useTone();
  const { compact, width } = useLayout();
  const [tab, setTab] = useState("map");
  const [target, reveal] = useDetailsTarget();
  const [selected, choose] = useState<string | null>(null);
  const select = (key: string | null) => {
    choose(key);
    if (key) reveal();
  };
  const [query, search] = useState("");
  const [metric, setMetric] = useState<"requests" | "p95_ms" | "failures">("p95_ms");
  const nodes = graph.nodes,
    index = new Map(nodes.map((n) => [n.id, n]));
  const outgoing = flows?.outbound ?? graph.flows;
  const severity = (r: MeterRow) => (r.status === "failed" ? 2 : r.status === "degraded" ? 1 : 0);
  const traffic = [...outgoing].sort(
    (a, b) => severity(b) - severity(a) || b.error_rate - a.error_rate || (b.p95_ms ?? 0) - (a.p95_ms ?? 0),
  );
  const reported = (n: TopologyNode) => traffic.filter((r) => n.providers?.includes(r.key));
  const level = (n: TopologyNode): Level => (stale ? "none" : levelOf(n.status));
  const caption = (n: TopologyNode) => (stale ? "Last known" : state(n));
  const get = (id: string) => index.get(id);
  const input = ["web", "mobile", "webhooks"].filter((id) => graph.edges.some((e) => e.from === id && e.to === "api"));
  const output = ["database", "storage", "vehicle_reports", "push"].filter((id) =>
    graph.edges.some((e) => e.from === "api" && e.to === id),
  );
  const mapIds = [...input, "api", ...output];
  const warning = nodes
    .filter((n) => ["warn", "down"].includes(level(n)))
    .sort((a, b) => Number(level(b) === "down") - Number(level(a) === "down"));
  const preferred = warning.find((n) => mapIds.includes(n.id)) ?? get("api") ?? nodes[0];
  const provider =
    traffic.find((r) => "flow:" + r.key === selected) ?? (tab === "flows" && !selected ? traffic[0] : undefined);
  const active = provider ? nodes.find((n) => n.providers?.includes(provider.key)) : (get(selected ?? "") ?? preferred);
  const picked = provider ?? (active && reported(active).length === 1 ? reported(active)[0] : undefined);
  const current = provider ? "flow:" + provider.key : active?.id;
  const isHub = !provider && active?.id === "api";
  const linked = (id: string, reverse = false) =>
    graph.edges
      .filter((e) => (reverse ? e.to : e.from) === id)
      .map((e) => get(reverse ? e.from : e.to)?.name ?? (reverse ? e.from : e.to));
  const source = (n: TopologyNode) => (n.status === "planned" ? "Needs: " + n.needs : n.source);
  const incoming = active && !provider ? flows?.sources?.[active.id] : undefined;
  const stats = picked ?? (isHub ? flows?.inbound : incoming);
  const routeLevel = (r: MeterRow): Level => (stale ? "none" : levelOf(r.status));
  const focusLevel = provider ? routeLevel(provider) : active ? level(active) : "none";
  const accent = tone(focusLevel).color;
  const plotted =
    (picked ? flows?.series.providers[picked.key] : isHub ? flows?.series.api : undefined)?.slice(-minutes) ?? [];
  const [start, end] = span(plotted);
  const cut = (n: TopologyNode) => {
    if (n.id === "api" && flows) return formatNumber(flows.inbound.requests) + " requests";
    const inbound = flows?.sources?.[n.id];
    if (inbound) return inbound.requests ? formatNumber(inbound.requests) + " requests" : inbound.complete ? "No traffic" : "Collecting";
    if (n.id === "database" && graph.database_ms != null) return ms(graph.database_ms) + " probe";
    const a = reported(n);
    return a.length ? formatNumber(count(a)) + " calls" : caption(n);
  };
  const node = (id: string, tight = false) => {
    const n = get(id);
    if (!n) return <View key={id} style={{ height: 76 }} />;
    const pickedHere = active?.id === id && !provider;
    const hue = level(n) === "none" ? c.info : tone(level(n)).color;
    return (
      <Pressable
        key={id}
        testID={"map-" + id}
        accessibilityRole="button"
        accessibilityState={{ selected: pickedHere }}
        accessibilityLabel={[n.name, caption(n), cut(n)].join(", ")}
        onPress={() => select(id)}
        style={({ pressed }) => [
          {
            paddingHorizontal: 11,
            paddingVertical: 9,
            gap: 5,
            borderRadius: 9,
            justifyContent: "center",
            borderWidth: 1,
            minHeight: tight ? 48 : id === "api" ? 116 : 76,
            backgroundColor: pickedHere ? tint(hue, 0.11) : c.cardElev,
            borderColor: pickedHere ? hue : c.borderLight,
          },
          pressed && s.pressed,
        ]}
      >
        <View style={[row, { gap: 7 }]}>
          <Ionicons name={icons[id] ?? "cube-outline"} size={17} color={pickedHere ? hue : c.textSecondary} />
          <Text style={[s.bodyStrong, { fontSize: 13, flex: 1 }]}>{names[id] ?? n.name}</Text>
          <StatusMark level={level(n)} size={8} />
          {tight && <Text style={s.meta}>{cut(n)}</Text>}
        </View>
        {!tight && <Text style={[s.meta, { color: pickedHere ? hue : c.textSecondary }]}>{cut(n)}</Text>}
        {!tight && id === "api" && <Text style={[s.meta, { color: tone(level(n)).color }]}>{caption(n)}</Text>}
      </Pressable>
    );
  };
  const lineColours = (ids: string[]) =>
    ids.map((id) => {
      const n = get(id);
      return n && level(n) !== "none" ? tint(tone(level(n)).color, active?.id === id ? 1 : 0.56) : c.textDisabled;
    });
  const measured = (r: MeterRow) => (
    <Pressable
      accessibilityRole="button"
      key={r.key}
      testID={"flow-" + r.key}
      onPress={() => select("flow:" + r.key)}
      accessibilityState={{ selected: current === "flow:" + r.key }}
      style={[
        s.row,
        {
          flexDirection: compact ? "column" : "row",
          alignItems: compact ? "stretch" : "center",
          paddingHorizontal: 6,
          gap: compact ? 4 : 12,
          minHeight: compact ? 68 : 46,
          backgroundColor: provider === r ? tint(c.info, 0.09) : "transparent",
        },
      ]}
    >
      <View style={[row, { flex: compact ? undefined : 1, minWidth: 146, gap: 8 }]}>
        <StatusMark level={routeLevel(r)} size={8} />
        <Text style={[s.bodyStrong, { flex: 1 }]}>API → {r.key}</Text>
      </View>
      <View style={[ends, { flex: compact ? undefined : 1.5, width: compact ? "100%" : undefined }]}>
        {[formatNumber(r.requests), String(failed(r)), fmt.rate(r.error_rate), ms(r.p95_ms)].map((v, i) => (
          <Text
            key={i}
            style={[
              s.meta,
              s.number,
              { flex: 1, textAlign: "right", color: i === 2 && failed(r) ? tone(routeLevel(r)).color : c.text },
            ]}
          >
            {v}
          </Text>
        ))}
      </View>
    </Pressable>
  );
  const decision = stale
    ? "Refresh the readings before drawing conclusions about service health."
    : active?.status === "planned"
      ? source(active)
      : active?.id === "storage"
        ? "Compare upload and Trust Report timings. Storage calls include all workflows on this server."
        : isHub
          ? "Compare slow routes with database timings. Check whether the same problem affects other servers."
          : active?.id === "database"
            ? "Check connection usage, waiting locks and long-running queries in Database."
            : picked
              ? "Compare failures with timeouts, rate limits and rejected requests. Check recent changes before retrying."
              : active?.id === "authentication"
                ? "Compare client and server failures. A rejected password alone does not indicate an outage."
                : "Check the measurement source and the services this component depends on.";
  const inspector = (
    <View
      ref={target}
      collapsable={false}
      testID="flow-inspector"
      style={[s.card, { padding: 16, gap: 12, flex: width >= 1200 ? 1 : undefined }]}
    >
      <View style={ends}>
        <Text style={[s.meta, small]}>Connection details</Text>
        <View style={[row, { gap: 7 }]}>
          <StatusMark level={focusLevel} size={8} />
          <Text style={[s.meta, { color: accent, fontWeight: "700" }]}>
            {stale ? "Last known" : provider ? levelNames[focusLevel] : active ? caption(active) : "Unknown"}
          </Text>
        </View>
      </View>
      <Text accessibilityRole="header" style={[s.bodyStrong, { fontSize: 19 }]}>
        {provider ? "API → " + provider.key : active ? (names[active.id] ?? active.name) : "Select a service"}
      </Text>
      {stats && (
        <View style={ends}>
          {[
            ["Requests", formatNumber(stats.requests)],
            [incoming ? "5xx" : "Failures", formatNumber(picked ? failed(picked) : stats.server_errors)],
            ["p95", ms(stats.p95_ms)],
          ].map(([label, v]) => (
            <View key={label} style={{ gap: 2, flex: 1 }}>
              <Text style={s.meta}>{label}</Text>
              <Text style={[s.number, { fontWeight: "700", fontSize: 17 }]}>{v}</Text>
            </View>
          ))}
        </View>
      )}
      {plotted.length > 0 && (
        <View style={{ gap: 9 }}>
          <Segmented
            label="Chart measure"
            stretch
            value={metric}
            onChange={setMetric}
            options={[
              { value: "p95_ms", label: "p95" },
              { value: "requests", label: "Volume" },
              { value: "failures", label: "Failures" },
            ]}
          />
          <TimeSeries
            key={current + metric + minutes}
            latestLabel={formatClock(end - 60000)}
            testID="flows-chart"
            startMs={start}
            endMs={plotted.length > 1 ? end - 60000 : end}
            height={100}
            format={metric === "p95_ms" ? fmt.ms : fmt.count}
            gapMs={90000}
            series={[
              {
                label: metric === "p95_ms" ? "p95" : metric === "requests" ? "Requests" : "Failures",
                color: accent,
                points:
                  metric === "failures"
                    ? plotted.map((p) => ({ t: parseTime(p.at) ?? 0, v: p.failures ?? p.server_errors }))
                    : pointsOf(plotted, metric),
              },
            ]}
          />
        </View>
      )}
      {picked && (
        <Text style={s.meta}>
          {fmt.rate(picked.error_rate)} failed ·{" "}
          {picked.key === "File storage SDK"
            ? "Whole storage operation, including reads and retries."
            : "HTTP timing includes the response body unless streamed."}
        </Text>
      )}
      {active && !provider && (!picked || level(active) !== routeLevel(picked)) && active.status !== "planned" && (
        <Text style={s.hint}>{active.source}</Text>
      )}
      {active && !provider && reported(active).length > 1 && (
        <View>
          {reported(active).map((r) => (
            <Pressable
              key={r.key}
              onPress={() => select("flow:" + r.key)}
              accessibilityRole="button"
              style={[ends, { minHeight: 42 }]}
            >
              <Text style={s.bodyStrong}>{r.key}</Text>
              <Text style={s.meta}>{ms(r.p95_ms)} ›</Text>
            </Pressable>
          ))}
        </View>
      )}
      <View style={{ borderTopWidth: 1, borderColor: c.border, paddingTop: 12, gap: 5 }}>
        <Text style={s.bodyStrong}>{active?.status === "planned" ? "Setup" : "What to check"}</Text>
        <Text style={s.hint}>{decision}</Text>
      </View>
      {tab === "services" && active && (
        <Text style={s.meta}>
          {["Depends on", "Used by"]
            .map((h, i) => h + " · " + (linked(active.id, !!i).join(", ") || "None declared"))
            .join("\n")}
        </Text>
      )}
    </View>
  );
  const tall = width >= 1200;
  return (
    <View style={{ gap: 14 }}>
      <View style={[ends, { flexWrap: "wrap" }]}>
        <View style={{ gap: 4 }}>
          <Text accessibilityRole="header" style={[s.bodyStrong, { fontSize: 22, letterSpacing: -0.4 }]}>
            Topology &amp; flows
          </Text>
          <Text style={s.meta}>
            {graph.instance ? "Server " + graph.instance.slice(0, 8) : "This server"} ·{" "}
            {formatClock(parseTime(graph.observed_at))} SAST · {minutes} min
          </Text>
        </View>
        {legacy ? (
          <Text style={s.meta}>Older server · separate readings</Text>
        ) : (
          <Segmented
            label="Measurement window"
            value={minutes}
            onChange={setMinutes}
            options={[
              { value: 5, label: "5 min" },
              { value: 15, label: "15 min" },
            ]}
          />
        )}
      </View>
      {!stale && flows?.inbound.complete === false && (
        <Text style={[s.meta, { color: c.warning }]}>Partial window · this server started recently.</Text>
      )}
      {stale && (
        <Text accessibilityRole="alert" style={[s.bodyStrong, { color: c.warning }]}>
          Current health unknown. Showing the last readings.
        </Text>
      )}
      <View style={[ends, { flexWrap: "wrap" }]}>
        <Segmented
          label="Topology view"
          value={tab}
          onChange={(v) => {
            setTab(v);
            select(null);
          }}
          stretch={compact}
          options={[
            { value: "map", label: "Map" },
            { value: "flows", label: "Traffic" },
            { value: "services", label: "Services (" + nodes.length + ")" },
          ]}
        />
        {!stale && warning.length > 0 && (
          <Pressable
            accessibilityRole="button"
            onPress={() => {
              setTab("services");
              search("");
              select(warning[0].id);
            }}
          >
            <Text style={[s.bodyStrong, { fontSize: 13, color: tone(level(warning[0])).color }]}>
              {warning.length === 1
                ? warning[0].name + " needs attention"
                : warning.length + " services need attention"}{" "}
              ›
            </Text>
          </Pressable>
        )}
      </View>
      <View style={{ flexDirection: tall ? "row" : "column", gap: 14, alignItems: "flex-start" }}>
        <View
          style={[
            s.card,
            {
              flex: tall ? 2.24 : undefined,
              width: tall ? undefined : "100%",
              minWidth: 0,
              padding: compact ? 12 : 17,
              gap: 10,
            },
          ]}
        >
          {tab === "map" && (
            <>
              {width >= 760 ? (
                <>
                  <View style={ends}>
                    {["Clients & events", "Application", "Dependencies"].map((h, i) => (
                      <Text
                        key={h}
                        style={[s.meta, small, { flex: 1, textAlign: i === 1 ? "center" : i === 2 ? "right" : "left" }]}
                      >
                        {h}
                      </Text>
                    ))}
                  </View>
                  <View style={row}>
                    <View style={{ flex: 1, height: 330, justifyContent: "space-around" }}>
                      {input.map((k) => node(k))}
                    </View>
                    <LinkLines incoming colours={lineColours(input)} selected={input.indexOf(current ?? "")}
                      seen={input.map((id) => !!flows?.sources?.[id]?.requests)} />
                    <View style={{ flex: 1 }}>{node("api")}</View>
                    <LinkLines
                      incoming={false}
                      seen={output.map((id) => !!get(id) && reported(get(id)!).length > 0)}
                      colours={lineColours(output)}
                      selected={output.indexOf(current ?? "")}
                    />
                    <View style={{ flex: 1.1, height: 360, justifyContent: "space-around" }}>
                      {output.map((k) => node(k))}
                    </View>
                  </View>
                </>
              ) : (
                <View style={{ gap: 7 }}>
                  <Text style={[s.meta, small]}>Incoming</Text>
                  {input.map((k) => node(k, true))}
                  {node("api", true)}
                  <Text style={[s.meta, small, { marginTop: 5 }]}>↓ Dependencies</Text>
                  {output.map((k) => node(k, true))}
                </View>
              )}
              <Text style={s.meta}>
                {width >= 760 ? "Dashed links show declared dependencies. Solid links show calls seen here. " : ""}A
                database probe measures connectivity only.
              </Text>
            </>
          )}
          {tab === "flows" && (
            <>
              <Text style={s.title}>Traffic by destination</Text>
              <Text style={s.meta}>
                {flows
                  ? formatNumber(flows.inbound.requests) +
                    " incoming requests · " +
                    formatNumber(flows.inbound.server_errors) +
                    " server errors"
                  : "Incoming traffic unavailable"}
              </Text>
              <View style={[ends, { gap: 12, paddingHorizontal: 6 }]}>
                {!compact && <Text style={[s.meta, { flex: 1 }]}>Connection</Text>}
                <View style={[ends, { flex: compact ? 1 : 1.5 }]}>
                  {["Calls", "Failed", "Rate", "p95"].map((l) => (
                    <Text key={l} style={[s.meta, { flex: 1, textAlign: "right" }]}>
                      {l}
                    </Text>
                  ))}
                </View>
              </View>
              {traffic.map(measured)}
              {!traffic.length && (
                <Text style={s.meta}>
                  {flows ? "No outbound calls observed in this window." : "Traffic unavailable"}
                </Text>
              )}
              <Text style={s.meta}>{flows?.outbound_scope}</Text>
            </>
          )}
          {tab === "services" && (
            <>
              <TextInput
                accessibilityLabel="Search services"
                placeholder="Search services"
                placeholderTextColor={c.textDisabled}
                value={query}
                onChangeText={search}
                style={[s.body, { padding: 11, borderWidth: 1, borderRadius: 7, borderColor: c.borderLight }]}
              />
              {!nodes.some((n) => n.name.toLowerCase().includes(query.trim().toLowerCase())) && (
                <Text style={s.meta}>No matching services</Text>
              )}
              {nodes
                .filter((n) => n.name.toLowerCase().includes(query.trim().toLowerCase()))
                .map((n) => (
                  <Pressable
                    key={n.id}
                    accessibilityRole="button"
                    onPress={() => select(n.id)}
                    testID={"topology-" + n.id}
                    style={[
                      s.row,
                      { paddingHorizontal: 5, backgroundColor: n === active ? tint(c.info, 0.07) : "transparent" },
                    ]}
                  >
                    <StatusMark level={level(n)} />
                    <View style={{ flex: 1, gap: 3 }}>
                      <Text style={s.bodyStrong}>{n.name}</Text>
                      <Text style={s.meta}>{source(n)}</Text>
                    </View>
                    <Text style={[s.meta, { color: tone(level(n)).color }]}>{caption(n)} ›</Text>
                  </Pressable>
                ))}
            </>
          )}
        </View>
        {tall ? inspector : <View style={{ width: "100%" }}>{inspector}</View>}
      </View>
      <Text style={s.meta}>
        Scope · {flows?.scope ?? "one server"}. API health uses the last complete minute. Provider traffic includes the
        current minute. {flows?.accuracy}
      </Text>
    </View>
  );
}
