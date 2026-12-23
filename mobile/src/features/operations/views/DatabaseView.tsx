import { DesktopRegister } from "./DesktopRegister";
import React, { useState } from "react";
import { Text, View } from "react-native";
import { fonts } from "@/src/theme";
import { formatBytes } from "../model";
import { fmt, useThresholds } from "../noc/shared";
import { levelFor } from "../noc/thresholds";
import { Gauge, Grid, StatTile } from "../noc/Tiles";
import type { Database } from "../noc/types";
import { useInsight } from "../noc/useInsight";
import { Button, Card, Empty, StatusMark, useLayout, useOpsStyles } from "../ui";
import { FixForm, NEEDS, offered, remediate, useRemediation } from "../remediation";

const pct = (a?: number | null, b?: number | null) => (a != null && b ? (a / b) * 100 : null);
const UNKNOWN = "unknown";
const text = (v: number | null, show: (n: number) => string = String) => (v == null ? UNKNOWN : show(v));
const migrationLabels = {
  unknown: "Evidence unavailable",
  not_recorded: "No owner job recorded",
  prepared: "Waiting for the restricted check",
  incomplete: "Owner job incomplete",
  verified: "Restricted check passed",
  blocked: "Deploy blocked by a schema prerequisite",
};
const migrationDate = new Intl.DateTimeFormat("en-ZA", { dateStyle: "medium", timeStyle: "short", timeZone: "Africa/Johannesburg" });

function shownAt(value?: string | null) {
  if (!value) return null;
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? null : migrationDate.format(date) + " SAST";
}

const REPLICATION_HINT: Record<Database["replication"]["status"], string> = {
  measured: "Streaming replicas this database user can see.",
  none_visible: "None visible to this database user. A managed provider (Neon) runs its replicas out of this view, so this does not prove there are none.",
  not_permitted: "The database user may not read replication status.",
  unknown: "Unknown: no answer in time.",
};

/** PostgreSQL from the inside: capacity, what is running and waiting, cache, growth and replication. */
export function DatabaseView() {
  const { s, c } = useOpsStyles();
  const { wide } = useLayout();
  const { th } = useThresholds();
  const got = useInsight<Database>("/api/operations/database", 10000);
  const fixes = useRemediation();
  const canStop = offered(fixes.data?.can_act, fixes.data?.act_needs);
  const [stopping, setStopping] = useState<{ pid: number; execution: string } | null>(null);
  const d = got.data;
  if (!d) return <Card><Empty icon="server-outline" title={got.failing ? "Database details unavailable. Retrying." : "Loading database details"} /></Card>;
  const conn = pct(d.connections?.total, d.connections?.max);
  const pool = d.connections?.pool;
  const size = pct(d.size.bytes, d.size.limit_bytes);
  const disk = pct(d.instance_disk.used_bytes, d.instance_disk.total_bytes);
  const longest = d.running ? d.running.reduce((m, q) => Math.max(m, q.seconds ?? 0), 0) : null;
  const migration = d.migration;
  const state = migration?.status ?? "unknown";

  return (
    <View style={{ gap: 16 }}>
      {got.failing ? <Text style={[s.meta, { color: c.danger }]}>Not updating: showing the last reading.</Text> : null}
      {!d.complete ? <Text style={[s.meta, { color: c.warning }]}>The database did not answer every check in time: figures marked unknown are not zero.</Text> : null}
      <DesktopRegister title="Database health" panel="Database checks" icon="server-outline" stale={got.failing}
        columns={["Measure","Reading","Warning","State"]} period={d.complete ? "Snapshot" : "Partial reading"}
        guide="Look for waiting locks and long-running queries before resizing the connection pool. Review usage alongside request volume."
        link={["performance","Performance"]} rows={([
          ["db_connections_pct","Connections",conn,fmt.pct],
          ["db_cache_hit","Cache hits",d.cache_hit_ratio,fmt.rate],
          ["waiting_locks","Waiting on locks",d.waiting_locks,fmt.count],
          ["query_seconds","Longest query",longest,(v:number) => v + " s"],
          ["db_size_pct","Storage used",size,fmt.pct],
          ["disk_pct","API instance disk",disk,fmt.pct],
        ] as const).map(([id,label,value,print]) => {
          const level = levelFor(th,id,value);
          return { id,values:[label,text(value,print),th[id] ? print(th[id].warn) : "—",
            { ok:"Normal", warn:"Warning", down:"Critical", none:"Unknown" }[level]], accent:3,level };
        })}/>
      <Grid>
        <Gauge testID="db-gauge-connections" label="Connections" percent={conn} level={levelFor(th, "db_connections_pct", conn)}
          detail={d.connections ? `${d.connections.total} of ${d.connections.max} server connections${pool ? ` · this app's pool ${pool.size - pool.idle} of ${pool.max} in use` : ""}` : "Unknown: no answer in time"} />
        <Gauge testID="db-gauge-size" label="Database size" unknownLabel={d.size.bytes != null && !d.size.limit_bytes ? "Limit unknown" : "Not measured"} percent={size} level={levelFor(th, "db_size_pct", size)}
          detail={d.size.limit_bytes ? `${formatBytes(d.size.bytes)} of ${formatBytes(d.size.limit_bytes)}`
            : `${formatBytes(d.size.bytes)} · plan limit not configured (OPS_DB_SIZE_LIMIT_GB)`} />
        <Gauge testID="db-gauge-cache" label="Cache hit ratio" percent={d.cache_hit_ratio == null ? null : d.cache_hit_ratio * 100}
          level={levelFor(th, "db_cache_hit", d.cache_hit_ratio)} detail="Reads served from memory since the server started" />
        <Gauge testID="db-gauge-disk" label="API instance disk" percent={disk} level={levelFor(th, "disk_pct", disk)}
          detail={d.instance_disk.total_bytes ? `${formatBytes(d.instance_disk.used_bytes)} of ${formatBytes(d.instance_disk.total_bytes)}` : "Not measured"} />
      </Grid>
      <Card title="Database migration" hint="Latest recorded owner job and deployment check.">
        <Text style={[s.body, { color: state === "blocked" || state === "incomplete" ? c.warning : c.textSecondary }]}>
          {migrationLabels[state]}
        </Text>
        {shownAt(migration?.prepared_at) ? <Text style={s.meta}>Prepared {shownAt(migration?.prepared_at)}
          {migration?.commit && migration.commit !== "unknown" ? " · " + migration.commit.slice(0, 8) : ""}</Text> : null}
        {shownAt(migration?.verified_at) ? <Text style={s.meta}>Last passed {shownAt(migration?.verified_at)}</Text> : null}
        {state === "blocked" && shownAt(migration?.failed_at) ? <Text style={s.meta}>Check refused {shownAt(migration?.failed_at)}. See the deployment log for the missing prerequisite.</Text> : null}
      </Card>
      <Grid>
        <StatTile label="Waiting on locks" value={text(d.waiting_locks)} level={levelFor(th, "waiting_locks", d.waiting_locks)} />
        <StatTile label="Longest query" value={longest == null ? UNKNOWN : longest ? fmt.ms(longest * 1000) : "none"} level={levelFor(th, "query_seconds", longest || null)} />
        <StatTile label="Deadlocks (since start)" value={text(d.deadlocks)} level={d.deadlocks == null ? "none" : d.deadlocks ? "warn" : "ok"} />
        <StatTile label="Rollbacks / commits" value={`${text(d.rollbacks, fmt.count)} / ${text(d.commits, fmt.count)}`} />
        <StatTile label="Temp files written" value={text(d.temp_bytes, formatBytes)} note="Queries too big for memory" />
      </Grid>
      <View style={{ flexDirection: wide ? "row" : "column", gap: 16, alignItems: "flex-start" }}>
        <Card title="Running now" hint="Oldest first. Each statement shows its kind and an id that matches it across readings; its text never leaves the server." style={wide ? { flex: 3 } : undefined}>
          {d.running == null ? <Empty icon="help-circle-outline" title="Unknown: no answer in time" /> : d.running.length ? d.running.map((q) => {
            // The run chosen with Stop is pinned: a later run on the same pooled pid is a different row and never
            // inherits the open form or its reason (#96 review).
            const pinned = stopping && stopping.pid === q.pid && stopping.execution === q.execution ? stopping.execution : null;
            const moved = stopping && stopping.pid === q.pid && !pinned;
            return (
            <View key={`${q.pid}:${q.execution ?? "none"}`} style={{ paddingVertical: 8, borderBottomWidth: 1, borderColor: c.borderLight, gap: 3 }}>
              <View style={{ flexDirection: "row", alignItems: "center", gap: 8 }}>
                <StatusMark level={levelFor(th, "query_seconds", q.seconds)} size={8} />
                <Text style={[s.meta, s.number]}>{`pid ${q.pid} · ${q.state}${q.wait_event_type ? ` · waiting on ${q.wait_event_type}${q.wait_event ? ` (${q.wait_event})` : ""}` : ""} · ${fmt.ms((q.seconds ?? 0) * 1000)}`}</Text>
              </View>
              <View style={{ flexDirection: "row", alignItems: "center", gap: 8 }}>
                <Text style={[s.meta, { fontFamily: fonts.mono, flex: 1 }]} numberOfLines={1}>{q.query ? q.query.operation + " · statement " + q.query.id : "(no statement)"}</Text>
                {q.query && q.execution && canStop && !pinned ? (
                  <Button testID={"db-stop-" + q.pid} label="Stop" onPress={() => setStopping({ pid: q.pid, execution: q.execution! })} />
                ) : null}
              </View>
              {moved ? (
                <Text testID={"db-stop-" + q.pid + "-moved"} style={[s.meta, { color: c.danger }]}>
                  The statement you chose to stop has finished, and this connection is running something else. Nothing was stopped. Press Stop again if this one should be.
                </Text>
              ) : null}
              {pinned && q.query ? (
                <FixForm testID={"db-stop-" + q.pid}
                  intro="Cancel stops this statement and rolls back its transaction; the connection stays. End connection also closes the connection, for a session stuck in a transaction or one that ignores a cancel. Only this exact statement is stopped: if it has finished or changed, nothing is."
                  placeholder="For example: a report query holding locks for 10 minutes"
                  actions={[
                    { label: "Cancel statement", primary: true, run: (reason, generation) => remediate(`/api/operations/queries/${q.pid}/stop`,
                      { mode: "cancel", execution_id: pinned, reason }, generation) },
                    { label: "End connection", run: (reason, generation) => remediate(`/api/operations/queries/${q.pid}/stop`,
                      { mode: "terminate", execution_id: pinned, reason }, generation) },
                  ]}
                  onDone={() => { setStopping(null); got.reload(); }} onCancel={() => setStopping(null)} />
              ) : null}
            </View>
            );
          }) : <Empty icon="checkmark-circle-outline" title="Nothing running apart from this check" />}
          {fixes.data && !canStop && d.running?.length ? <Text style={[s.meta, { paddingTop: 8 }]}>{NEEDS.operator}</Text> : null}
        </Card>
        <Card title="Connections by state" style={wide ? { flex: 2 } : undefined}>
          {Object.entries(d.connections?.by_state ?? {}).map(([state, n]) => (
            <View key={state} style={{ flexDirection: "row", paddingVertical: 5 }}>
              <Text style={[s.body, { flex: 1 }]}>{state}</Text>
              <Text style={[s.body, s.number]}>{n}</Text>
            </View>
          ))}
        </Card>
      </View>
      <View style={{ flexDirection: wide ? "row" : "column", gap: 16, alignItems: "flex-start" }}>
        <Card title="Largest tables" hint="Including indexes. Dead rows are reclaimed by autovacuum." style={wide ? { flex: 3 } : undefined}>
          {(d.tables ?? []).map((t) => (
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
          hint={REPLICATION_HINT[d.replication.status]}>
          {d.replication.replicas.length ? d.replication.replicas.map((r) => (
            <View key={r.application_name} style={{ flexDirection: "row", gap: 8, paddingVertical: 6 }}>
              <StatusMark level={r.state === "streaming" ? "ok" : "down"} size={9} />
              <Text style={[s.body, { flex: 1 }]}>{`${r.application_name} · ${r.state} · ${r.sync_state}`}</Text>
              <Text style={[s.body, s.number]}>{r.replay_lag_seconds == null ? "-" : `${r.replay_lag_seconds.toFixed(1)} s lag`}</Text>
            </View>
          )) : <Empty icon="copy-outline" title={d.replication.status === "none_visible" ? "No replica visible" : "Replica status unknown"} detail={REPLICATION_HINT[d.replication.status]} />}
        </Card>
      </View>
    </View>
  );
}
