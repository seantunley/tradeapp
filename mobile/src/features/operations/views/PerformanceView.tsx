import { DesktopRegister } from "./DesktopRegister";
import { workflowPeriod } from "./DesktopWorkflows";
import React from "react";
import { Text, View } from "react-native";
import { tasks } from "../workflowTasks";
import { ResponseHistory } from "./ResponseHistory";
import { LatencyChart } from "../LatencyChart";
import { LIMITS, formatBytes, formatDateTime, formatNumber, formatPercent, parseTime, serviceName } from "../model";
import type { OperationsData } from "../useOperationsData";
import { Card, DesktopConsole, Empty, Meter, Row, StatusLabel, useLayout, useOpsStyles } from "../ui";

const JOB_NAMES: Record<string, string> = { trash_retention: "Trash clean-up", cover_expiry: "Cover expiry", outcome_expiry: "Automatic closing of cars", weekly_summary: "Weekly summaries", scan_link_purge: "Scan link clean-up", notify_outbox: "Notices to dealers", access_request_retention: "Access request clean-up", system_log_writer: "System log writer", system_log_prune: "System log clean-up", audit_event_retry: "Audit event retry" };

const BACKLOG: Record<string, string> = { trash_retention: "Eligible trash", cover_expiry: "Overdue covers",
  notify_outbox: "Pending notices", audit_event_retry: "Pending audit events", weekly_summary: "Pending summaries" };

function Fact({
  label,
  value,
  first,
  children,
}: {
  label: string;
  value: string;
  first?: boolean;
  children?: React.ReactNode;
}) {
  const { s } = useOpsStyles();
  return (
    <Row first={first}>
      <View style={{ flex: 1, gap: 6 }}>
        <View style={{ flexDirection: "row", justifyContent: "space-between", gap: 12 }}>
          <Text style={[s.body, { flex: 1 }]}>{label}</Text>
          <Text style={[s.bodyStrong, s.number]}>{value}</Text>
        </View>
        {children}
      </View>
    </Row>
  );
}

const CLIENT_LABELS: Record<string, string> = {
  cover_report: "Give Cover Trust Report", owner_report: "Owner Trust Report", pdf_headers: "PDF response",
  pdf_ready: "PDF downloaded", viewer_load: "Viewer load event", photo_wait: "Selected photo ready",
  cover_queue: "Give Cover", session_check: "Session check", home_analytics: "Home analytics",
  home_ticker: "Home ticker", paint_approx: "Frame estimate", navigation: "Menu press to frame",
};

export function PerformanceView({ ops }: { ops: OperationsData }) {
  const { s, c } = useOpsStyles();
  const desktop = React.useContext(DesktopConsole);
  const { wide } = useLayout();
  const { data } = ops;
  if (!data) {
    return (
      <Card>
        <Empty
          icon="pulse-outline"
          title="No readings yet"
          detail="Performance figures appear once the server answers."
        />
      </Card>
    );
  }
  const modules = Object.entries(data.modules).sort(
    (a, b) => b[1].errors - a[1].errors || b[1].requests - a[1].requests,
  );
  const busiest = Math.max(1, ...modules.map(([, m]) => m.requests));
  const db = data.database;
  const stats = db.stats;
  const used = db.pool_size != null && db.pool_idle != null ? Math.max(0, db.pool_size - db.pool_idle) : null;
  const poolPercent = used != null && db.pool_max ? (100 * used) / db.pool_max : null;
  const reads = stats ? stats.blks_read + stats.blks_hit : 0;
  const cacheRate = stats && reads > 0 ? (100 * stats.blks_hit) / reads : null;
  const column = wide ? { flex: 1, minWidth: 0 } : { alignSelf: "stretch" as const };

  return (
    <View style={{ gap: 16 }}>
      <DesktopRegister title="Performance by area" columns={["Area","Samples","Failed","p95"]}
        panel="Trace a slowdown" icon="speedometer-outline" period={data.workflows?.rows.length ? workflowPeriod(data.workflows.minutes, data.workflows.rows) : "Last minute"} stale={ops.phase !== "live"}
        guide="Compare client experience with server processing time. Start with the slowest request in the same time window."
        link={["endpoints","Endpoints"]} rows={data.workflows?.rows.length ? data.workflows.rows.map(r => ({
          id:r.key, values:[(tasks[r.key]?.[0] ?? r.key) + (r.complete ? "" : " · Partial"),formatNumber(r.requests),r.requests ? r.server_errors : "—",r.p95_ms == null ? "—" : Math.round(r.p95_ms) + " ms"],
          accent:3,level:r.status === "failed" ? "down" : r.status === "degraded" ? "warn" : "none", note:tasks[r.key]?.[2]
        })) : modules.map(([id,m]) => ({
          id, values: [serviceName(id),formatNumber(m.requests),m.errors,"—"], accent: 2, level: m.errors ? "warn" : "none",
          details: <Text style={s.meta}>Area totals only include request and failure counts. Open Endpoints for route timings.</Text>
        }))}/>
      {data.client_performance ? <Card title="Client responsiveness" hint={data.client_performance.scope}>
        {!data.client_performance.enabled ? <Text style={s.meta}>Collection disabled.</Text> :
          data.client_performance.rows.length ? <>
            <Text style={s.meta}>Compare the same platform and outcome. Report times start when the preview requests the PDF. A late response points to the server or network. If the download finishes quickly, check the viewer load event. It cannot confirm when page one became visible.</Text>
            {data.client_performance.rows.map((r, i) => (
              <Row key={r.key} first={i === 0}>
                <View style={{ flex: 1, gap: 4 }}>
                  <Text style={s.body}>{r.key.split("/").map(part => CLIENT_LABELS[part] ?? part.replace(/_/g, " ")).join(" · ")}</Text>
                  <Text style={[s.meta, s.number]}>{[`${r.requests} samples`, `P50 ${r.p50_ms ?? "—"} ms`,
                    r.requests >= 20 && `P95 ${r.p95_ms ?? "—"} ms`, r.requests >= 100 && `P99 ${r.p99_ms ?? "—"} ms`].filter(Boolean).join(" · ")}</Text>
                </View>
              </Row>
            ))}
          </> : <Text style={s.meta}>No sampled readings yet.</Text>}
      </Card> : null}
      {desktop ? <ResponseHistory history={ops.history} data={data} end={parseTime(data.observed_at)}/> : <LatencyChart
        history={ops.history}
        endMs={parseTime(data.observed_at)}
        storeOn={data.shared_status === "available"}
      />}
      <View style={{ flexDirection: wide ? "row" : "column", gap: 16, alignItems: "flex-start" }}>
        <View style={column}>
          <Card title="Requests by area" hint="The last minute on the server that answered this page.">
            {modules.length ? (
              <View style={{ marginTop: -6 }}>
                {modules.map(([name, m], i) => (
                  <Row key={name} first={i === 0}>
                    <View style={{ flex: 1, gap: 6 }}>
                      <View style={{ flexDirection: "row", justifyContent: "space-between", gap: 12 }}>
                        <Text style={[s.body, { flex: 1 }]}>{serviceName(name)}</Text>
                        <Text style={[s.meta, s.number, m.errors ? { color: c.danger, fontWeight: "700" } : null]}>
                          {m.errors ? formatNumber(m.errors) + " failed of " : ""}
                          {formatNumber(m.requests)}
                        </Text>
                      </View>
                      <Meter percent={(100 * m.requests) / busiest} alert={m.errors > 0} />
                    </View>
                  </Row>
                ))}
              </View>
            ) : (
              <Empty icon="swap-vertical-outline" title="No requests in the last minute" />
            )}
          </Card>
        </View>
        <View style={[column, { gap: 16 }]}>
          <Card title="Database">
            <View style={{ marginTop: -6 }}>
              <Fact
                first
                label="Connections in use"
                value={used == null || !db.pool_max ? "—" : used + " of " + db.pool_max}
              >
                <Meter percent={poolPercent} alert={poolPercent != null && poolPercent >= LIMITS.poolPercent} />
              </Fact>
              <Fact label="Size on disk" value={formatBytes(db.size_bytes)} />
              <Fact label="Reads served from memory" value={formatPercent(cacheRate)} />
              <Fact label="Open sessions" value={formatNumber(stats?.numbackends)} />
              <Fact label="Deadlocks since last reset" value={formatNumber(stats?.deadlocks)} />
            </View>
          </Card>
          <Card
            title="Background jobs"
            hint="Task state and last observed checks on this process. History resets after a restart; a successful scheduler check does not prove invoice delivery."
          >
            {data.jobs.length ? (
              <View style={{ marginTop: -6 }}>
                {data.jobs.map((job, i) => {
                  const level = job.health === "failed" || job.last_error || job.status === "failed" ? "down" : job.health === "healthy" ? "ok" : "none";
                  return (
                    <Row key={job.id} first={i === 0}>
                      <View style={{ flex: 1, gap: 4 }}>
                        <Text style={s.body}>{JOB_NAMES[job.id] ?? serviceName(job.id)}</Text>
                        {job.status === "disabled" ? <Text style={s.meta}>{JOB_NAMES[job.id] ?? serviceName(job.id)} is disabled.</Text> : (
                          <>
                            <Text style={s.meta}>Last attempt: {job.last_attempt ? formatDateTime(parseTime(job.last_attempt)) : "Not observed"}</Text>
                            <Text style={s.meta}>Last successful check: {job.last_success ? formatDateTime(parseTime(job.last_success)) : "Not observed"}</Text>
                            <Text style={s.meta}>Next check: {job.in_progress ? "In progress" : job.next_run ? formatDateTime(parseTime(job.next_run)) : "Unknown"}</Text>
                            <Text style={s.meta}>{BACKLOG[job.id] ?? "Pending work"} · {job.backlog ?? "Not measured"}</Text>
                            {job.health_error || job.last_error ? <Text style={[s.meta, { color: c.danger }]}>{job.health_error || job.last_error}</Text> : null}
                          </>
                        )}
                      </View>
                      <StatusLabel
                        level={level}
                        label={job.status === "disabled" ? "Disabled" : job.status === "failed" ? "Crashed" : job.health === "failed" || job.last_error ? "Needs attention" : job.status === "running" ? "Running" : "Not running"}
                      />
                    </Row>
                  );
                })}
              </View>
            ) : (
              <Empty icon="repeat-outline" title="No background jobs registered" />
            )}
          </Card>
        </View>
      </View>
    </View>
  );
}
