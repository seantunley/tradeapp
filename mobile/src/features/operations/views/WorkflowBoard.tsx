import React, { useState } from "react";
import { Pressable, Text, View } from "react-native";
import { formatClock, formatNumber, levelOf } from "../model";
import { fmt } from "../noc/shared";
import { TimeSeries } from "../noc/TimeSeries";
import type { Snapshot, Workflow } from "../types";
import { Button, Segmented, StatusMark, tint, useDetailsTarget, useLayout, useOpsStyles, useTone } from "../ui";

const tasks: Record<string, [string, string, string]> = {
  sign_in: [
    "Sign-in",
    "Authentication requests",
    "Separate incorrect credentials from server errors. Compare sign-in stages with the first Home screen load.",
  ],
  home: [
    "Home",
    "Sampled first screen loads",
    "Compare first opens and return visits in Performance. A slow first screen can include work on the device.",
  ],
  get_cover: [
    "Get Cover",
    "New submissions",
    "Compare submission failures with photo transfers. A validation response does not mean a server outage.",
  ],
  photos: [
    "Photo upload",
    "Upload requests",
    "Compare storage operation times in Topology & flows. Retries can increase the request count.",
  ],
  trust_report: [
    "Trust Report",
    "PDF requests",
    "Check retrieval of original photos and report generation separately. Storage traffic includes other workflows.",
  ],
  give_cover: [
    "Give Cover",
    "Cover requests",
    "Check whether a cover was saved before suggesting a retry. Separate business rule refusals from server failures.",
  ],
};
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
  workflow?: string | null;
  setWorkflow?: (key: string) => void;
  investigate?: (evidence: Investigation, view: string) => void;
};

export function WorkflowBoard({
  data,
  stale,
  workflow,
  setWorkflow,
  investigate,
  onOpenView,
}: WorkflowSelection & { data: Snapshot; stale: boolean; onOpenView: (view: string) => void }) {
  const { s, c } = useOpsStyles();
  const { compact, width } = useLayout();
  const tone = useTone();
  const [measure, setMeasure] = useState<"requests" | "p95_ms">("p95_ms");
  const [target, reveal] = useDetailsTarget();
  const w = data.workflows;
  if (!w || !w.rows.length) return null;
  const selected =
    w.rows.find((r) => r.key === workflow) ??
    w.rows.find((r) => r.status === "failed") ??
    w.rows.find((r) => r.status === "degraded") ??
    w.rows.find((r) => r.requests) ??
    w.rows[0];
  const [title, what, next] = tasks[selected.key] ?? [selected.key, "Requests", "Check recent errors."];
  const end = w.end * 1000;
  const start = end - w.minutes * 60000;
  const split = width >= 1200;
  const colour = (r: Workflow) => tone(stale ? "none" : levelOf(r.status)).color;
  const status = (r: Workflow) =>
    stale
      ? "Last known"
      : !r.complete
        ? r.server_errors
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
  return (
    <View style={{ flexDirection: split ? "row" : "column", gap: 12 }}>
      <View style={[s.card, { padding: compact ? 12 : 16, gap: 8 }, split && { flex: 1.55 }]}>
        <Text accessibilityRole="header" style={s.title}>
          Dealer workflows
        </Text>
        <Text style={s.meta}>
          {formatClock(start)} – {formatClock(end)} SAST · Server {data.instance?.id?.slice(0, 8) || "local"} ·{" "}
          {w.minutes} completed minutes
        </Text>
        <View style={line}>
          <Text style={[s.meta, { flex: 1 }]}>Workflow</Text>
          {!compact && <Text style={[s.meta, { width: 94 }]}>Status</Text>}
          {["Samples", "Failed", "p95"].map((h) => (
            <Text key={h} style={[s.meta, { width: compact ? 52 : 72, textAlign: "right" }]}>
              {h}
            </Text>
          ))}
        </View>
        {w.rows.map((r) => (
          <Pressable
            key={r.key}
            testID={"workflow-" + r.key}
            accessibilityRole="button"
            accessibilityState={{ selected: r === selected }}
            onPress={() => {
              setWorkflow?.(r.key);
              reveal();
            }}
            style={({ pressed }) => [
              line,
              {
                minHeight: compact ? 52 : 44,
                borderTopWidth: 1,
                borderColor: c.border,
                backgroundColor: r === selected ? tint(c.info, 0.09) : "transparent",
              },
              pressed && s.pressed,
            ]}
          >
            <StatusMark level={stale ? "none" : levelOf(r.status)} size={8} />
            <View style={{ flex: 1 }}>
              <Text style={[s.bodyStrong, { fontSize: 13 }]}>{tasks[r.key]?.[0] ?? r.key}</Text>
              {compact && <Text style={[s.meta, { color: colour(r) }]}>{status(r)}</Text>}
            </View>
            {!compact && <Text style={[s.meta, { width: 94, color: colour(r) }]}>{status(r)}</Text>}
            {[formatNumber(r.requests), r.requests ? String(r.server_errors) : "—", display(r.p95_ms)].map((v, i) => (
              <Text key={i} style={[s.number, { fontSize: 13, textAlign: "right", width: compact ? 52 : 72 }]}>
                {v}
              </Text>
            ))}
          </Pressable>
        ))}
        {!w.rows.some((r) => r.key === "home") && (
          <Text style={s.meta}>Home needs operator access and enabled client sampling.</Text>
        )}
        <Text style={s.meta}>
          Samples count requests or screen loads. p95 is the time 95% finished within. It needs 20 samples.
        </Text>
      </View>
      <View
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
          {what} · {selected.server_errors} {selected.server_errors === 1 ? "failure" : "failures"}
          {selected.key !== "home" ? " · " + selected.client_errors + " client responses (4xx)" : ""}
        </Text>
        <View style={[line, { justifyContent: "space-between" }]}>
          <Text style={[s.bodyStrong, { fontSize: 21 }]}>{display(selected.p95_ms)}</Text>
          <Text style={s.meta}>
            Previous {w.minutes} min · {display(selected.previous_ms)}
          </Text>
        </View>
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
          <TimeSeries
            latestLabel={formatClock(end - 60000)}
            key={measure + selected.key}
            startMs={start}
            endMs={end - 60000}
            height={95}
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
        </View>
      </View>
    </View>
  );
}
