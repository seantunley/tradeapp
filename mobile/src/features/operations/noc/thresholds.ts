import type { Level } from "../model";

/** Warning and critical levels for every coloured measure (backend routes/operations_thresholds.py). */
export type Threshold = { warn: number; crit: number; higher_is_worse: boolean; default: { warn: number; crit: number } };
export type Thresholds = Record<string, Threshold>;

const t = (warn: number, crit: number, higher_is_worse = true): Threshold => ({ warn, crit, higher_is_worse, default: { warn, crit } });

/** Used until the server's levels arrive, and kept in step with the server's defaults. */
export const DEFAULT_THRESHOLDS: Thresholds = {
  api_p95_ms: t(500, 800),
  api_error_rate: t(0.01, 0.05),
  provider_error_rate: t(0.02, 0.1),
  provider_p95_ms: t(2000, 5000),
  db_latency_ms: t(200, 500),
  db_connections_pct: t(70, 90),
  db_size_pct: t(70, 85),
  db_cache_hit: t(0.95, 0.9, false),
  disk_pct: t(80, 90),
  waiting_locks: t(5, 20),
  query_seconds: t(30, 120),
  cert_days: t(21, 7, false),
};

export const MEASURE_LABEL: Record<string, string> = {
  api_p95_ms: "API response time, p95 (ms)",
  api_error_rate: "API server error rate (0-1)",
  provider_error_rate: "Provider error rate (0-1)",
  provider_p95_ms: "Provider response time, p95 (ms)",
  db_latency_ms: "Database response time (ms)",
  db_connections_pct: "Database connections used (%)",
  db_size_pct: "Database size of plan limit (%)",
  db_cache_hit: "Database cache hit ratio (0-1, lower is worse)",
  disk_pct: "Instance disk used (%)",
  waiting_locks: "Queries waiting on locks",
  query_seconds: "Longest running query (s)",
  cert_days: "Certificate days left (lower is worse)",
};

/** Green, amber or red for a value against its measure's levels; "none" when there is no value. */
export function levelFor(th: Thresholds, measure: string, value: number | null | undefined): Level {
  const m = th[measure];
  if (value == null || !Number.isFinite(value) || !m) return "none";
  const past = (limit: number) => (m.higher_is_worse ? value >= limit : value <= limit);
  return past(m.crit) ? "down" : past(m.warn) ? "warn" : "ok";
}
