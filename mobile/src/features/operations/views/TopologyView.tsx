import { capeDev } from "../cape";
import { DesktopRegister } from "./DesktopRegister";
import React, { useState } from "react";
import { Text, View } from "react-native";
import { formatClock, formatNumber, parseTime, levelOf, type Level } from "../model";
import type { OperationsData } from "../useOperationsData";
import type { Flows, Topology, TopologyNode } from "../noc/types";
import { useInsight } from "../noc/useInsight";
import { Button, Card, Empty, useOpsStyles } from "../ui";
import { FlowBoard } from "./FlowBoard";

export function nodeLevel(n: TopologyNode): Level {
  return n.status === "planned" ? "none" : levelOf(n.status);
}

export function TopologyView({
  ops,
  minutes,
  setMinutes,
}: {
  ops: OperationsData;
  minutes: number;
  setMinutes: (v: number) => void;
}) {
  // During a rolling deployment older servers do not attach the graph to a snapshot.
  const { s, c } = useOpsStyles();
  const legacy = !!ops.data && ops.data.controls?.can_acknowledge === undefined;
  const old = useInsight<Topology>(legacy ? "/api/operations/topology" : null, 15000);
  const spare = useInsight<Flows>(legacy ? "/api/operations/flows?minutes=5" : null, 15000);
  const graph = legacy ? old.data : ops.data?.topology;
  const stale = ops.phase === "stale" || ops.phase === "unreachable" || old.failing || spare.failing;
  if (!graph) {
    return (
      <Card>
        <Empty
          icon="git-network-outline"
          title={stale ? "Topology unavailable. Use Refresh to retry." : "Loading topology"}
        />
      </Card>
    );
  }
  const flows = graph.traffic ? { ...graph.traffic, outbound: graph.flows } : (spare.data ?? undefined);
  return (
    <View style={{ gap: 14 }}>
      {!legacy && graph.minutes !== minutes && (
        <Text style={[s.meta, { color: c.warning }]}>
          {stale ? "Window unavailable. Use Refresh to retry." : "Loading the " + minutes + " minute window…"}
        </Text>
      )}
      <DesktopRegister title="Service map" panel="Follow the request" icon="git-network-outline" stale={stale}
        columns={["Service", "Requests", "Failed", "p95"]} period={flows ? "Last " + flows.minutes + " min" : "Traffic unavailable"}
        guide="Check API response time first, then compare database and provider timings for the same window. Provider calls can span multiple workflows."
        link={["endpoints","Endpoints"]}
        rows={flows ? [{...flows.inbound, key: "API"}, ...flows.outbound.map(r => ({ ...r, server_errors: r.failures ?? r.server_errors }))].map((r,i) => ({
          id: (i ? "provider-" : "api-") + r.key,
          values: [r.key, formatNumber(r.requests), r.server_errors, r.p95_ms == null ? "—" : Math.round(r.p95_ms) + " ms"],
          accent: 2, level: r.server_errors ? "warn" : "none",
          note: r.key === "Postmark" ? "Check the notification log before resending. A successful Postmark request confirms acceptance, not inbox delivery." : undefined,
        })) : []}/>
      <FlowBoard
        graph={graph}
        flows={flows}
        stale={stale}
        minutes={legacy ? 5 : (graph.minutes ?? minutes)}
        legacy={legacy}
        setMinutes={setMinutes}
      />
      {!legacy && (capeDev ? <Card title="Cloudflare Tunnel" hint="The gateway forwards web and API traffic to Cape Town. Domain firewall totals require zone analytics."><Text style={s.meta}>R2 holds the original media. Railway and Neon are manual recovery destinations.</Text></Card> : <EdgeReading />)}
    </View>
  );
}

export type Edge = {
  status: string;
  start?: string;
  end?: string;
  requests?: number;
  errors?: number;
  subrequests?: number;
  cpu_p99_ms?: number | null;
};

function EdgeReading() {
  const [shown, show] = useState(false);
  const { s, c } = useOpsStyles();
  const read = useInsight<Edge>(shown ? "/api/operations/edge" : null, 60000);
  const d = read.data;
  const states: Record<string, string> = {
    not_configured: "Worker analytics are not connected. Configure the read-only integration on the server.",
    invalid_configuration: "Check the account and Worker settings.",
    no_data: "No measurements returned for this window.",
    unavailable: "Worker analytics unavailable. Check analytics access and retry.",
  };
  return (
    <Card
      title="Cloudflare Worker"
      hint="Separate 15-minute window across the configured Worker. API requests are counted independently."
      right={<Button label={shown ? "Close" : "View"} onPress={() => show(!shown)} />}
    >
      {shown && (
        <View style={{ gap: 8 }}>
          {read.failing && (
            <Text style={[s.bodyStrong, { color: c.warning }]}>
              Edge readings unavailable. Any figures below are from the last read.
            </Text>
          )}
          {d?.end && (
            <Text style={s.meta}>
              {formatClock(parseTime(d.start))} – {formatClock(parseTime(d.end))} SAST
            </Text>
          )}
          {d?.status === "available" ? (
            <>
              <View style={{ flexDirection: "row", flexWrap: "wrap", gap: 18 }}>
                {[
                  ["Worker requests", formatNumber(d.requests)],
                  ["Worker errors", formatNumber(d.errors)],
                  ["Subrequests", formatNumber(d.subrequests)],
                  ["CPU p99", d.cpu_p99_ms == null ? "—" : formatNumber(d.cpu_p99_ms, 2) + " ms"],
                ].map(([label, value]) => (
                  <View key={label} style={{ minWidth: 112 }}>
                    <Text style={s.meta}>{label}</Text>
                    <Text style={[s.bodyStrong, s.number, { fontSize: 19 }]}>{value}</Text>
                  </View>
                ))}
              </View>
              <Text style={s.hint}>
                CPU excludes time spent waiting for the origin. A successful Worker invocation can still return an
                application error.
              </Text>
            </>
          ) : (
            <Text style={s.hint}>
              {d
                ? (states[d.status] ?? "Unknown reading")
                : read.failing
                  ? "Use Refresh to retry."
                  : "Reading analytics…"}
            </Text>
          )}
        </View>
      )}
    </Card>
  );
}
