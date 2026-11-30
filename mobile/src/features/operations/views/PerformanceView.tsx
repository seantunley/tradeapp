import React from "react";
import { Text, View } from "react-native";
import { LatencyChart } from "../LatencyChart";
import { LIMITS, formatBytes, formatNumber, formatPercent, levelOf, parseTime, serviceName } from "../model";
import type { OperationsData } from "../useOperationsData";
import { Card, Empty, Meter, Row, StatusLabel, useLayout, useOpsStyles } from "../ui";

const JOB_NAMES: Record<string, string> = { trash_retention: "Trash clean-up", billing_scheduler: "Monthly invoicing" };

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

export function PerformanceView({ ops }: { ops: OperationsData }) {
  const { s, c } = useOpsStyles();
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
      <LatencyChart
        history={ops.history}
        endMs={parseTime(data.observed_at)}
        storeOn={data.shared_status === "available"}
      />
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
            hint="Whether each job's process is alive. It does not confirm the last run succeeded."
          >
            {data.jobs.length ? (
              <View style={{ marginTop: -6 }}>
                {data.jobs.map((job, i) => {
                  const level = levelOf(job.status);
                  return (
                    <Row key={job.id} first={i === 0}>
                      <Text style={[s.body, { flex: 1 }]}>{JOB_NAMES[job.id] ?? serviceName(job.id)}</Text>
                      <StatusLabel
                        level={level}
                        label={level === "ok" ? "Running" : level === "down" ? "Crashed" : "Not running"}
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
