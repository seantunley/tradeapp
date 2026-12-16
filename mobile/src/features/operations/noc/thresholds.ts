import type { Level } from "../model";

/** Warning and critical levels for every coloured measure (backend routes/operations_thresholds.py). */
export type Threshold = {
  warn: number;
  crit: number;
  higher_is_worse: boolean;
  default: { warn: number; crit: number };
  /** Lowest and highest level the server accepts. */
  range?: [number, number];
  /** The server raises an incident at its critical level; otherwise it colours the console only. */
  alerts?: boolean;
  inherits?: string;
  overridden?: boolean;
};
export type Thresholds = Record<string, Threshold>;

const t = (warn: number, crit: number, range: [number, number], higher_is_worse = true): Threshold =>
  ({ warn, crit, higher_is_worse, default: { warn, crit }, range });

/** Used until the server's levels arrive, and kept in step with the server's defaults and ranges. */
export const DEFAULT_THRESHOLDS: Thresholds = {
  api_p95_ms: { ...t(500, 800, [1, 60000]), alerts: true },
  api_error_rate: { ...t(0.01, 0.05, [0, 1]), alerts: true },
  provider_error_rate: t(0.02, 0.1, [0, 1]),
  provider_p95_ms: t(2000, 5000, [1, 120000]),
  db_latency_ms: { ...t(200, 500, [1, 60000]), alerts: true },
  db_connections_pct: t(70, 90, [1, 100]),
  db_size_pct: t(70, 85, [1, 100]),
  db_cache_hit: t(0.95, 0.9, [0, 1], false),
  disk_pct: t(80, 90, [1, 100]),
  waiting_locks: t(5, 20, [1, 10000]),
  query_seconds: t(30, 120, [1, 86400]),
  cert_days: t(21, 7, [1, 365], false),
};

export const MEASURE_LABEL: Record<string, string> = {
  api_p95_ms: "API response time, slowest 5% (ms)",
  api_error_rate: "API server error rate (0-1)",
  provider_error_rate: "Provider error rate (0-1)",
  provider_p95_ms: "Provider response time, slowest 5% (ms)",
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

export type Draft = Record<string, { warn: string; crit: string }>;

/** The measures whose typed levels differ from the stored ones, as the server's PATCH body expects. */
export function changedLevels(th: Thresholds, draft: Draft): Record<string, { warn: number; crit: number }> {
  const out: Record<string, { warn: number; crit: number }> = {};
  for (const [k, d] of Object.entries(draft)) {
    const warn = Number(d.warn);
    const crit = Number(d.crit);
    if (th[k] && (warn !== th[k].warn || crit !== th[k].crit)) out[k] = { warn, crit };
  }
  return out;
}

/** Why a typed pair can't be saved, or null. Mirrors the server's checks (routes/operations_thresholds.py). */
export function levelProblem(t: Threshold, warn: string, crit: string): string | null {
  const w = Number(warn);
  const c = Number(crit);
  if (warn.trim() === "" || crit.trim() === "" || !Number.isFinite(w) || !Number.isFinite(c)) return "Enter a number";
  if (t.range && (w < t.range[0] || w > t.range[1] || c < t.range[0] || c > t.range[1])) return "Between " + t.range[0] + " and " + t.range[1];
  if (t.higher_is_worse ? w > c : w < c) return "Warning must come before critical";
  return null;
}
