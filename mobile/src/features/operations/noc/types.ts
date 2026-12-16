/** Shapes returned by the operations detail routes (backend routes/operations_insights.py). */

export type MeterRow = {
  key: string; // "GET /api/submissions/{sub_id}" for a route, a provider name for a data flow
  requests: number;
  per_minute: number;
  client_errors: number;
  server_errors: number;
  failures?: number;
  message_refusals?: number; // Postmark only, separate from failures and accepted messages
  status?: string;
  error_rate: number;
  p50_ms: number | null;
  p95_ms: number | null;
  p99_ms: number | null;
  last_server_error: string | null;
};

export type MinutePoint = { at: string; failures?: number | null; requests: number; server_errors: number; p95_ms: number | null };

export type Endpoints = { instance?: string; scope: string; accuracy: string; minutes: number; rows: MeterRow[]; series: MinutePoint[] };

export type SourceReading = {
  requests: number;
  per_minute: number;
  server_errors: number;
  client_errors: number;
  p95_ms: number | null;
  complete: boolean;
  status: string;
  last_at: string | null;
  latency_only?: boolean;
  duplicates?: number;
  unverified_4xx?: number;
};

export type InboundSource = SourceReading & {
  breakdown?: Record<string, SourceReading>;
  slowest_routes?: { route: string; peak_ms: number; at: string; status: number }[];
  history: (number | null)[];
  home?: { samples: number; p95_ms: number | null };
};

export type Flows = {
  sources?: Record<string, InboundSource>;
  provider_last_success?: Record<string, string>;
  scope: string;
  accuracy: string;
  /** What outbound counting covers and how a failure is classed. */
  outbound_scope?: string;
  minutes: number;
  inbound: { requests: number; per_minute: number; server_errors: number; p95_ms?: number | null; complete?: boolean };
  outbound: MeterRow[];
  series: { api: MinutePoint[]; providers: Record<string, MinutePoint[]> };
};

export type TopologyNode = {
  id: string;
  name: string;
  group: "clients" | "edge" | "app" | "data" | "providers";
  status: string; // healthy | degraded | failed | unknown | planned
  latency_only?: boolean;
  source: string;
  recovery?: {
    action: string; copied?: number; point?: number; restored?: number;
    tables?: number; rows?: number; objects?: number; mirrored?: number;
    enabled: boolean; served: number; errors: number; last_served: number | null;
    storage_check?: "reported" | "unavailable" | "pending";
    transfer?: {
      logical_bytes: number; new_bytes: number; uploaded_bytes: number; manifest_bytes: number;
      db_blocks: number; reused_blocks: number; fetched: number;
    };
    efficiency?: {
      points: number; logical_bytes: number; unique_bytes: number; physical_bytes: number;
      mirror_bytes: number; candidates: number; marked_bytes: number; applied: boolean; at: number;
    };
  };
  needs?: string;
  providers?: string[];
};

export type Topology = {
  instance?: string;
  observed_at?: string;
  minutes?: number;
  database_ms?: number | null;
  traffic?: Omit<Flows, "outbound">;
  nodes: TopologyNode[]; edges: { from: string; to: string }[]; flows: MeterRow[] };

/** Every figure is null when it didn't arrive within the server's deadline (unknown, not zero). */
export type Database = {
  migration?: {
    status: "unknown" | "not_recorded" | "prepared" | "incomplete" | "verified" | "blocked";
    prepared_at?: string | null;
    verified_at?: string | null;
    failed_at?: string | null;
    commit?: string | null;
  };
  connections: { by_state: Record<string, number>; total: number; max: number; pool: { size: number; idle: number; max: number } } | null;
  /** What kind of statement (SELECT, UPDATE, ... or OTHER) and an id to match the same one across readings; no text. */
  running: { pid: number; state: string; wait_event_type: string | null; wait_event: string | null; seconds: number | null;
    query: { operation: string; id: string } | null; execution?: string | null }[] | null;
  waiting_locks: number | null;
  cache_hit_ratio: number | null;
  deadlocks: number | null;
  commits: number | null;
  rollbacks: number | null;
  temp_bytes: number | null;
  size: { bytes: number | null; limit_bytes: number | null; limit_source: string };
  tables: { name: string; bytes: number; rows: number; dead_rows: number }[] | null;
  /** none_visible: this database user sees no replica; a managed provider's replicas may still exist. */
  replication: { status: "measured" | "none_visible" | "not_permitted" | "unknown";
    replicas: { application_name: string; state: string; sync_state: string; replay_lag_seconds: number | null }[] };
  instance_disk: { total_bytes?: number; used_bytes?: number; free_bytes?: number; status?: string };
  complete: boolean;
  age_seconds: number;
};

export type EncryptionCheck = { id: string; label: string; status: "ok" | "warn" | "fail" | "provider" | "not_measured" | "not_required"; detail?: string; days_left?: number };

export type Encryption = { checked_at: string; checks: EncryptionCheck[] };

/** One stored bucket (backend core/operations_store.history). A bucket nobody reported is absent: unknown, not zero. */
export type HistoryBucket = {
  at: string;
  minutes: number;
  /** Share of the bucket's minutes that were reported (below 1: partial, or an outage). */
  coverage: number;
  requests: number | null;
  errors: number | null;
  requests_per_minute: number | null;
  errors_per_minute: number | null;
  /** The bucket's own p95 from the merged requests (within 2%), not an average of minutes. */
  api_p95_ms: number | null;
  database_ms: number | null;
  db_size_bytes: number | null;
  connections: number | null;
};

export type HistoryRange = {
  hours: number;
  status: "available" | "not_configured";
  minutes?: number;
  truncated?: boolean;
  /** "observed": coverage counts the servers that reported in each bucket; one silent for a whole bucket isn't known. */
  coverage_basis?: "observed";
  points: (HistoryBucket & { instance: string })[];
  totals: (HistoryBucket & { servers: number })[];
};
