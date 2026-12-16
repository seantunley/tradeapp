import type { Snapshot } from "../types";
import type { Database, Encryption } from "../noc/types";
import { MEASURE_LABEL } from "../noc/thresholds";
import { tasks } from "../workflowTasks";

export function measureName(key: string) {
  const match = /^workflow_(.+)_(p95_ms|error_rate)$/.exec(key);
  if (!match) return MEASURE_LABEL[key] ?? key;
  return (tasks[match[1]]?.[0] ?? match[1]) + (match[2] === "p95_ms" ? " · p95 (ms)" : " · error rate (0–1)");
}

function extreme(values: (number | null | undefined)[], lowest = false) {
  const available = values.filter((v): v is number => v != null && Number.isFinite(v));
  return available.length ? (lowest ? Math.min(...available) : Math.max(...available)) : null;
}

export function thresholdReadings(data: Snapshot | null, db?: Database | null, tls?: Encryption | null) {
  const values: Record<string, number | null | undefined> = {};
  if (!data) return values;
  const { api, database: pool } = data;
  values.api_p95_ms = api.p95_ms;
  values.api_error_rate = api.requests && api.errors != null ? api.errors / api.requests : null;
  values.db_latency_ms = pool.latency_ms;
  values.db_connections_pct = pool.pool_max && pool.pool_size != null && pool.pool_idle != null
    ? (pool.pool_size - pool.pool_idle) * 100 / pool.pool_max : null;
  const providers = (data.flows ?? []).filter(row => row.requests > 0);
  values.provider_p95_ms = extreme(providers.map(row => row.p95_ms));
  values.provider_error_rate = extreme(providers.map(row => row.error_rate));
  for (const row of data.workflows?.rows ?? []) {
    if (!row.complete || !row.requests) continue;
    values["workflow_" + row.key + "_p95_ms"] = row.p95_ms;
    values["workflow_" + row.key + "_error_rate"] = row.server_errors / row.requests;
  }
  const stats = pool.stats;
  const blocks = stats && stats.blks_hit + stats.blks_read;
  values.db_cache_hit = db?.cache_hit_ratio ?? (blocks && stats ? stats.blks_hit / blocks : null);
  if (db) {
    values.waiting_locks = db.waiting_locks;
    values.query_seconds = extreme(db.running?.map(r => r.seconds) ?? []);
    values.db_size_pct = db.size?.limit_bytes && db.size.bytes != null ? db.size.bytes * 100 / db.size.limit_bytes : null;
    const disk = db.instance_disk;
    values.disk_pct = disk?.total_bytes && disk.used_bytes != null ? disk.used_bytes * 100 / disk.total_bytes : null;
  }
  values.cert_days = extreme(tls?.checks?.map(r => r.days_left) ?? [], true);
  return values;
}
