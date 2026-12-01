import React from "react";
import { Text, View } from "react-native";
import { fonts } from "@/src/theme";
import { formatBytes } from "../model";
import { fmt, useThresholds } from "../noc/shared";
import { levelFor } from "../noc/thresholds";
import { Gauge, Grid, StatTile } from "../noc/Tiles";
import type { Database } from "../noc/types";
import { useInsight } from "../noc/useInsight";
import { Card, Empty, StatusMark, useLayout, useOpsStyles } from "../ui";

const pct = (a?: number | null, b?: number | null) => (a != null && b ? (a / b) * 100 : null);

/** PostgreSQL from the inside: capacity, what is running and waiting, cache, growth and replication. */
export function DatabaseView() {
  const { s, c } = useOpsStyles();
  const { wide } = useLayout();
  const { th } = useThresholds();
  const got = useInsight<Database>("/api/operations/database", 10000);
  const d = got.data;
  if (!d) return <Card><Empty icon="server-outline" title={got.failing ? "Database details unavailable. Retrying." : "Loading database details"} /></Card>;
  const conn = pct(d.connections.total, d.connections.max);
  const poolUsed = d.connections.pool.size - d.connections.pool.idle;
  const size = pct(d.size.bytes, d.size.limit_bytes);
  const disk = pct(d.instance_disk.used_bytes, d.instance_disk.total_bytes);
  const longest = d.running.reduce((m, q) => Math.max(m, q.seconds ?? 0), 0);

  return (
    <View style={{ gap: 16 }}>
      {got.failing ? <Text style={[s.meta, { color: c.danger }]}>Not updating: showing the last reading.</Text> : null}
      <Grid>
        <Gauge testID="db-gauge-connections" label="Connections" percent={conn} level={levelFor(th, "db_connections_pct", conn)}
          detail={`${d.connections.total} of ${d.connections.max} server connections · this app's pool ${poolUsed} of ${d.connections.pool.max} in use`} />
        <Gauge testID="db-gauge-size" label="Database size" percent={size} level={levelFor(th, "db_size_pct", size)}
          detail={d.size.limit_bytes ? `${formatBytes(d.size.bytes)} of ${formatBytes(d.size.limit_bytes)}`
            : `${formatBytes(d.size.bytes)} · plan limit not configured (OPS_DB_SIZE_LIMIT_GB)`} />
        <Gauge testID="db-gauge-cache" label="Cache hit ratio" percent={d.cache_hit_ratio == null ? null : d.cache_hit_ratio * 100}
          level={levelFor(th, "db_cache_hit", d.cache_hit_ratio)} detail="Reads served from memory since the server started" />
        <Gauge testID="db-gauge-disk" label="API instance disk" percent={disk} level={levelFor(th, "disk_pct", disk)}
          detail={d.instance_disk.total_bytes ? `${formatBytes(d.instance_disk.used_bytes)} of ${formatBytes(d.instance_disk.total_bytes)}` : "Not measured"} />
      </Grid>
      <Grid>
        <StatTile label="Waiting on locks" value={String(d.waiting_locks)} level={levelFor(th, "waiting_locks", d.waiting_locks)} />
        <StatTile label="Longest query" value={longest ? fmt.ms(longest * 1000) : "none"} level={levelFor(th, "query_seconds", longest || null)} />
        <StatTile label="Deadlocks (since start)" value={String(d.deadlocks)} level={d.deadlocks ? "warn" : "ok"} />
        <StatTile label="Rollbacks / commits" value={`${fmt.count(d.rollbacks)} / ${fmt.count(d.commits)}`} />
        <StatTile label="Temp files written" value={formatBytes(d.temp_bytes)} note="Queries too big for memory" />
      </Grid>
      <View style={{ flexDirection: wide ? "row" : "column", gap: 16, alignItems: "flex-start" }}>
        <Card title="Running now" hint="Oldest first. Values are parameters, so they never appear here." style={wide ? { flex: 3 } : undefined}>
          {d.running.length ? d.running.map((q) => (
            <View key={q.pid} style={{ paddingVertical: 8, borderBottomWidth: 1, borderColor: c.borderLight, gap: 3 }}>
              <View style={{ flexDirection: "row", alignItems: "center", gap: 8 }}>
                <StatusMark level={levelFor(th, "query_seconds", q.seconds)} size={8} />
                <Text style={[s.meta, s.number]}>{`pid ${q.pid} · ${q.state}${q.wait_event_type ? ` · waiting on ${q.wait_event_type}` : ""} · ${fmt.ms((q.seconds ?? 0) * 1000)}`}</Text>
              </View>
              <Text style={[s.meta, { fontFamily: fonts.mono }]} numberOfLines={2}>{q.query}</Text>
            </View>
          )) : <Empty icon="checkmark-circle-outline" title="Nothing running apart from this check" />}
        </Card>
        <Card title="Connections by state" style={wide ? { flex: 2 } : undefined}>
          {Object.entries(d.connections.by_state).map(([state, n]) => (
            <View key={state} style={{ flexDirection: "row", paddingVertical: 5 }}>
              <Text style={[s.body, { flex: 1 }]}>{state}</Text>
              <Text style={[s.body, s.number]}>{n}</Text>
            </View>
          ))}
        </Card>
      </View>
      <View style={{ flexDirection: wide ? "row" : "column", gap: 16, alignItems: "flex-start" }}>
        <Card title="Largest tables" hint="Including indexes. Dead rows are reclaimed by autovacuum." style={wide ? { flex: 3 } : undefined}>
          {d.tables.map((t) => (
            <View key={t.name} style={{ flexDirection: "row", paddingVertical: 6, borderBottomWidth: 1, borderColor: c.borderLight, gap: 8 }}>
              <Text style={[s.body, { flex: 1, fontFamily: fonts.mono, fontSize: 12 }]} numberOfLines={1}>{t.name}</Text>
              <Text style={[s.meta, s.number, { width: 90, textAlign: "right" }]}>{formatBytes(t.bytes)}</Text>
              <Text style={[s.meta, s.number, { width: 110, textAlign: "right" }]}>{`${fmt.count(t.rows)} rows`}</Text>
              <Text style={[s.meta, s.number, { width: 110, textAlign: "right", color: t.dead_rows > t.rows * 0.2 ? c.warning : c.textSecondary }]}>
                {`${fmt.count(t.dead_rows)} dead`}</Text>
            </View>
          ))}
        </Card>
        <Card title="Replication (HA)" style={wide ? { flex: 2 } : undefined}
          hint={d.replication.status === "not_permitted" ? "The database user may not read replication status." : "Streaming replicas of this database."}>
          {d.replication.replicas.length ? d.replication.replicas.map((r) => (
            <View key={r.application_name} style={{ flexDirection: "row", gap: 8, paddingVertical: 6 }}>
              <StatusMark level={r.state === "streaming" ? "ok" : "down"} size={9} />
              <Text style={[s.body, { flex: 1 }]}>{`${r.application_name} · ${r.state} · ${r.sync_state}`}</Text>
              <Text style={[s.body, s.number]}>{r.replay_lag_seconds == null ? "-" : `${r.replay_lag_seconds.toFixed(1)} s lag`}</Text>
            </View>
          )) : <Empty icon="copy-outline" title="No replica" detail="Planned: HA adds a streaming replica and failover. Until then there is one copy." />}
        </Card>
      </View>
    </View>
  );
}
