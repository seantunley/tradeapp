/** Shapes returned by /api/operations/* (backend/routes/operations.py). */
import type { MeterRow, Topology } from "./noc/types";

export type Workflow = {
  limits?: Record<"p95_ms" | "error_rate", { warn: number; crit: number }>;
  key: string; requests: number; server_errors: number; client_errors: number; complete: boolean;
  p95_ms: number | null; previous_ms: number | null; status: string; route: string | null;
  series: { at: number; requests: number | null; p95_ms: number | null }[];
};

/** `note`: something seen that doesn't change the status, e.g. the API's one slow minute, not repeated. */
export type ServiceStatus = { id: string; status: string; source?: string; latency_ms?: number; note?: string };

export type Observation = { severity: string; service: string; message: string };

export type StoredIncident = {
  id: string;
  /** The server instance that raised it. */
  instance?: string;
  service: string;
  severity: string;
  message: string;
  opened_at?: string | null;
  last_seen?: string | null;
  acknowledged_at: string | null;
  resolved_at: string | null;
  notified_at?: string | null;
  last_attempt?: string | null;
  /** Its latest alert was given up on after repeated failures (dead-lettered). */
  alert_failed?: boolean;
  /** The server that raised it shut down or was replaced; its replacement adopts it or confirms recovery. */
  handed_over_at?: string | null;
  /** Not seen since then, but recovery not yet confirmed (no traffic, no reading). */
  unconfirmed_since?: string | null;
  /** Who acknowledged it, and their note (schema 4). */
  acknowledged_by?: string | null;
  acknowledged_note?: string | null;
};

/** One thing done to an incident, newest first (GET /api/operations/incidents/{id}/actions). */
export type IncidentActionRecord = { action: string; actor_id: string; actor_email: string | null; reason: string | null; at: string };

/** A server process: which one, on which machine, since when. Missing from reports made before it was added. */
export type Identity = { id: string; host: string; pid: number; started_at: string; region?: string | null; version?: string | null };

/** A server's last report, as kept in the operations store. */
export type Instance = { id: string; observed_at: string; stale: boolean; snapshot?: Partial<Snapshot> };

export type Snapshot = {
  /** The server that answered. */
  instance?: Identity;
  observed_at: string;
  scope: string;
  database: {
    status: string;
    latency_ms: number | null;
    observed_at?: number;
    last_checked_at?: number | null;
    probe_timeout_seconds?: number;
    measurement?: "on_demand_only";
    size_bytes: number | null;
    pool_size?: number;
    pool_idle?: number;
    pool_max?: number;
    stats?: Record<string, number> | null;
    tls?: { status: "ok" | "fail" | "not_measured" | "not_required"; detail: string; version?: string; cipher?: string };
  };
  /** The last complete minute; requests null: this server was not running for all of it (unknown). */
  sign_in_timings?: { key: string; requests: number; p95_ms: number | null }[];
  api: { over_limit?: number; isolated_slow?: boolean; requests: number | null; errors: number | null; p95_ms: number | null; scope: string; minute?: string;
    slowest_route?: { key: string; requests: number; p95_ms: number } | null };
  /** The critical levels the server raised this snapshot's incidents at (the shared thresholds). */
  limits?: { api_p95_ms: number; api_error_rate: number; db_latency_ms: number;
    provider_error_rate?: number; db_connections_pct?: number; disk_pct?: number; cert_days?: number };
  services: ServiceStatus[];
  incidents: Observation[];
  deployment: { version: string | null; region: string | null };
  /** Development cost-control policy reported by the backend. */
  economy?: { enabled: boolean; background_database_probes?: boolean };
  /** error: the exception class a failed job ended with. */
  jobs: { id: string; status: string; error?: string; enabled?: boolean; health?: "healthy" | "failed" | "unknown" | "disabled"; health_error?: string | null; last_attempt?: string; last_success?: string; last_finished?: string; next_run?: string | null; in_progress?: boolean; last_error?: string | null; backlog?: number | null }[];
  modules: Record<string, { requests: number; errors: number }>;
  /** Per route over the last minute (core/ops_telemetry.py). */
  endpoints?: MeterRow[];
  flows?: MeterRow[];
  client_performance?: { enabled: boolean; scope: string; rows: MeterRow[] };
  /** "available" | "not_configured" | "failed": the optional store that keeps incidents and history. */
  shared_status: string;
  /** Whether this server keeps incidents (the operations store) and sends alerts (a webhook). */
  alerting?: { store: boolean; webhook: boolean; preview?: boolean };
  /** Views whose backend is installed here (the Security tab needs PRs #83/#85). */
  features?: { security: boolean; running_costs?: boolean };
  readiness_checks?: { stage: string; mfa_exception: boolean; billing: "configured" | "incomplete" | "disabled";
    backup_reporting: boolean; external_monitor: boolean };
  controls?: { can_acknowledge?: boolean };
  topology?: Topology;
  workflows?: { end: number; minutes: number; rows: Workflow[] };
  shared: { instances: Instance[]; incidents: StoredIncident[]; open_total?: number;
    /** Alert delivery: events waiting, the oldest one's wait, and how many were given up on in 7 days. */
    outbox?: { pending: number; oldest_seconds: number | null; dead: number; oldest_dead_seconds?: number | null } } | null;
};

export type HistoryPoint = { instance: string; at: string; database_ms: number | null; api_p95_ms: number | null };

export type Deployments = {
  status: string;
  items: { id: string; state: string; target: string; created_at_ms: number | null }[];
};

export type IncidentAction = "acknowledge" | "close-retired";
