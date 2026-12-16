import React, { useState } from "react";
import { Pressable, Text, View } from "react-native";
import { formatClock, formatNumber, levelOf } from "../model";
import { fmt } from "../noc/shared";
import { TimeSeries } from "../noc/TimeSeries";
import type { Snapshot, Workflow } from "../types";
import { Button, DesktopConsole, Segmented, StatusLabel, StatusMark, tint, useDetailsTarget, useLayout, useOpsStyles, useTone } from "../ui";

import { tasks } from "../workflowTasks";
import { Sparkline } from "../LatencyChart";
import { DesktopPlot } from "./DesktopPlot";
import { Ionicons } from "@expo/vector-icons";
const display = (value: number | null) => (value == null ? "—" : fmt.ms(value));
const line = { flexDirection: "row", alignItems: "center", gap: 8 } as const;

export type Investigation = {
  name: string;
  workflow: string;
  server: string;
  start: number;
  end: number;
  route?: string;
  p95: number | null;
  failures: number;
  volume: number;
  runbook: string;
};
export type WorkflowSelection = {
  inspect?: boolean;
  summaryPanel?: React.ReactNode;
  workflow?: string | null;
  setWorkflow?: (key: string) => void;
  investigate?: (evidence: Investigation, view: string) => void;
};

export function WorkflowBoard({
  data,
  stale,
  inspect,
  summaryPanel,
  workflow,
  setWorkflow,
  investigate,
  onOpenView,
}: WorkflowSelection & { data: Snapshot; stale: boolean; onOpenView: (view: string) => void }) {
  const { s, c } = useOpsStyles();
  const { compact, width } = useLayout();
  const desktop = React.useContext(DesktopConsole);
  const Plot = desktop ? DesktopPlot : TimeSeries;
  const summary = desktop && !inspect;
  const trends = summary && width >= 1270;
  const tone = useTone();
  const [measure, setMeasure] = useState<"requests" | "p95_ms">("p95_ms");
  const [target, reveal] = useDetailsTarget();
  const w = data.workflows;
  if (!w || !w.rows.length) return null;
  const selected =
    (!summary ? w.rows.find((r) => r.key === workflow) : undefined) ??
    w.rows.find((r) => r.status === "failed") ??
    w.rows.find((r) => r.status === "degraded") ??
    w.rows.find((r) => r.requests) ??
    w.rows[0];
  const [title, what, next] = tasks[selected.key] ?? [selected.key, "Requests", "Check recent errors."];
  const end = w.end * 1000;
  const start = end - w.minutes * 60000;
  const split = desktop || width >= 1200;
  const column = compact ? 52 : desktop && width < 1200 ? 62 : 72;
  const colour = (r: Workflow) => tone(stale ? "none" : levelOf(r.status)).color;
  const status = (r: Workflow) =>
    stale
      ? "Last known"
      : !r.complete
        ? r.server_errors || ["failed", "degraded"].includes(r.status)
          ? "Check · partial"
          : "Partial"
        : !r.requests
          ? r.key === "home"
            ? "No samples"
            : "No traffic"
          : r.status === "failed"
            ? "Critical"
            : r.status === "degraded"
              ? "Check"
              : r.key === "home"
                ? "Sampled"
                : r.p95_ms == null
                  ? "Low volume"
                  : "Normal";
  const open = (view: string) => {
    setWorkflow?.(selected.key);
    const evidence = {
      name: title,
      workflow: selected.key,
      server: data.instance?.id ?? "",
      start,
      end,
      route: selected.route ?? undefined,
      p95: selected.p95_ms,
      volume: selected.requests,
      failures: selected.server_errors,
      runbook: ["photos", "trust_report"].includes(selected.key) ? "provider" : "api",
    };
    if (investigate) investigate(evidence, view);
    else onOpenView(view);
  };
  const explain = selected.key === "home" ? "Performance" : "Topology & flows";
  const limits = selected.limits;
  const quiet = !w.rows.some(r => r.requests);
  const slow = limits && selected.p95_ms != null && selected.p95_ms >= limits.p95_ms.warn;
  const accent = colour(selected);
  const limitText = limits && <Text style={s.meta}>p95 · Warning {display(limits.p95_ms.warn)} · Critical {display(limits.p95_ms.crit)}
    {"\n"}Errors · Warning {Number((100 * limits.error_rate.warn).toFixed(4))}% · Critical {Number((100 * limits.error_rate.crit).toFixed(4))}%</Text>;
  return (
    <View style={{ flexDirection: split ? "row" : "column", gap: 12 }}>
      <View style={[s.card, { padding: compact ? 12 : 16, gap: 8 }, split && { flex: summary ? 1.9 : 1.55 }]}>
        <Text accessibilityRole="header" style={s.title}>
          Dealer workflows
        </Text>
        <Text style={s.meta}>
          {formatClock(start)} – {formatClock(end)} SAST · Server {data.instance?.id?.slice(0, 8) || "local"} ·{" "}
          {w.minutes} completed minutes
        </Text>
        <View style={line}>
          <Text style={[s.meta, { flex: 1 }]}>Workflow</Text>
          {!compact && <Text style={[s.meta, { width: 102 }]}>Status</Text>}
          {["Samples", "Failed", "p95"].map((h) => (
            <Text key={h} style={[s.meta, { width: column, textAlign: "right" }]}>
              {h}
            </Text>
          ))}
          {trends && <Text style={[s.meta, { width: 74, textAlign: "right" }]}>p95 trend</Text>}
          {desktop && <View style={{ width: 14 }}/>}
        </View>
        {w.rows.map((r) => (
          <Pressable
            key={r.key}
            testID={"workflow-" + r.key}
            accessibilityRole="button"
            accessibilityState={{ selected: !summary && r === selected }}
            onPress={() => {
              setWorkflow?.(r.key);
              if (!desktop) reveal();
            }}
            style={({ pressed }) => [
              line,
              {
                minHeight: compact ? 52 : 44,
                borderTopWidth: 1,
                borderColor: c.border,
                backgroundColor: !summary && r === selected ? tint(desktop ? accent : c.info, 0.1) : "transparent",
              },
              pressed && s.pressed,
            ]}
          >
            <StatusMark level={stale ? "none" : levelOf(r.status)} size={8} />
            <View style={{ flex: 1 }}>
              <Text style={[s.bodyStrong, { fontSize: 13 }]}>{tasks[r.key]?.[0] ?? r.key}</Text>
              {compact && <Text style={[s.meta, { color: colour(r) }]}>{status(r)}</Text>}
            </View>
            {!compact && <View style={{ width: 102 }}>{desktop
              ? <StatusLabel level={stale ? "none" : levelOf(r.status)} label={status(r)}/>
              : <Text style={[s.meta, { color: colour(r) }]}>{status(r)}</Text>}</View>}
            {[formatNumber(r.requests), r.requests ? String(r.server_errors) : "—", display(r.p95_ms)].map((v, i) => (
              <Text key={i} style={[s.number, { fontSize: 13, textAlign: "right", width: column },
                desktop && i === 2 && { color: colour(r), fontWeight: "700" }]}>
                {v}
              </Text>
            ))}
            {trends && (r.series.length > 1 && r.series.every(p => p.p95_ms != null)
              ? <Sparkline width={74} height={19} values={r.series.map(p => p.p95_ms!)} color={colour(r)}/>
              : <Text style={[s.meta, { width: 74, textAlign: "right" }]}>—</Text>)}
            {desktop && <Ionicons name="chevron-forward" size={14} color={c.textSecondary}/>}
          </Pressable>
        ))}
        {!w.rows.some((r) => r.key === "home") && (
          <Text style={s.meta}>Home needs operator access and enabled client sampling.</Text>
        )}
        <Text style={s.meta}>
          Samples count requests or screen loads. p95 is the time 95% finished within. It needs 20 samples.
        </Text>
      </View>
      {summaryPanel ?? (summary ? <View style={[s.card, { flex: 1, minWidth: 290, padding: 18, gap: 14 }]}>
        <StatusLabel level={stale || quiet ? "none" : levelOf(selected.status)} label={status(selected)}/>
        <Text style={s.title}>{stale ? "Last known workflow" : quiet ? "Waiting for workflow samples" :
          slow ? title + " is slow" : title}</Text>
        <Text style={s.hint}>{stale ? "Refresh before investigating. These are the last known readings." : quiet
          ? "Each workflow needs 20 samples to show p95. A dash means there is no reading yet."
          : what + " · " + selected.requests + " samples · " + selected.server_errors + " failed"}</Text>
        {!quiet && <Text style={[s.bodyStrong, { fontSize: 23, color: accent }]}>p95 {display(selected.p95_ms)}</Text>}
        {limits && !quiet && limitText}
        {!quiet && !stale && <Text style={s.hint}>{next}</Text>}
        <View style={{ flex: 1 }}/>
        <Button label={"Inspect " + title} icon="analytics-outline" onPress={() => setWorkflow?.(selected.key)}/>
        <Button label="Thresholds" icon="options-outline" onPress={() => onOpenView("thresholds")}/>
      </View> : <View
        ref={target}
        collapsable={false}
        style={[s.card, { padding: 16, gap: 10 }, split && { flex: 1 }]}
        testID="workflow-details"
      >
        <View style={[line, { justifyContent: "space-between" }]}>
          <Text style={[s.title, { flex: 1 }]}>{title}</Text>
          <Text style={[s.meta, { color: colour(selected) }]}>{status(selected)}</Text>
        </View>
        <Text style={s.meta}>
          {what} · {selected.requests ? selected.server_errors + (selected.server_errors === 1 ? " failure" : " failures") : "No samples"}
          {selected.key !== "home" && selected.requests ? " · " + selected.client_errors + " client responses (4xx)" : ""}
        </Text>
        <View style={[line, { justifyContent: "space-between" }]}>
          <Text style={[s.bodyStrong, { fontSize: 21 }]}>{display(selected.p95_ms)}</Text>
          <Text style={s.meta}>
            Previous {w.minutes} min · {display(selected.previous_ms)}
          </Text>
        </View>
        {desktop && limitText}
        <Segmented
          label="Workflow chart"
          value={measure}
          onChange={setMeasure}
          stretch
          options={[
            { value: "requests", label: "Volume" },
            { value: "p95_ms", label: "p95" },
          ]}
        />
        {selected.series.some((p) => p[measure] != null) ? (
          <Plot
            latestLabel={formatClock(end - 60000)}
            key={measure + selected.key}
            startMs={start}
            endMs={end - 60000}
            height={desktop ? 128 : 95}
            limits={desktop && measure === "p95_ms" ? limits?.p95_ms : undefined}
            format={measure === "requests" ? fmt.count : fmt.ms}
            gapMs={90000}
            series={[
              {
                label: measure === "requests" ? "Samples" : "p95",
                color: colour(selected),
                points: selected.series.map((p) => ({ t: p.at * 1000, v: p[measure] })),
              },
            ]}
          />
        ) : (
          <Text style={s.meta}>No complete minute with enough samples.</Text>
        )}
        <Text style={s.bodyStrong}>What to check</Text>
        <Text style={s.hint}>{stale ? "Refresh before investigating. These are the last known readings." : next}</Text>
        <View style={[line, { flexWrap: "wrap" }]}>
          {selected.route && investigate && (
            <Button
              label={selected.key === "sign_in" ? "Login endpoint" : "View endpoint"}
              onPress={() => open("endpoints")}
            />
          )}
          <Button label={explain} onPress={() => open(selected.key === "home" ? "performance" : "topology")} />
          <Button label="Releases" onPress={() => open("infrastructure")} />
          <Button label="Runbook" onPress={() => open("runbooks")} />
          {desktop && limits && <Button label="Thresholds" onPress={() => onOpenView("thresholds")}/>}
        </View>
      </View>)}
    </View>
  );
}
