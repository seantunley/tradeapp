/** Shapes returned by the operations detail routes (backend routes/operations_insights.py). */

export type MeterRow = {
  key: string; // "GET /api/submissions/{sub_id}" for a route, a provider name for a data flow
  requests: number;
  per_minute: number;
  client_errors: number;
  server_errors: number;
  error_rate: number;
  p50_ms: number | null;
  p95_ms: number | null;
  p99_ms: number | null;
  last_server_error: string | null;
};

export type MinutePoint = { at: string; requests: number; server_errors: number; p95_ms: number | null };

export type Endpoints = { scope: string; accuracy: string; minutes: number; rows: MeterRow[]; series: MinutePoint[] };

export type Flows = {
  scope: string;
  accuracy: string;
  minutes: number;
  inbound: { requests: number; per_minute: number; server_errors: number };
  outbound: MeterRow[];
  series: { api: MinutePoint[]; providers: Record<string, MinutePoint[]> };
};

export type TopologyNode = {
  id: string;
  name: string;
  group: "clients" | "edge" | "app" | "data" | "providers";
  status: string; // healthy | degraded | failed | unknown | planned
  source: string;
  needs?: string;
};

export type Topology = { nodes: TopologyNode[]; edges: { from: string; to: string }[]; flows: MeterRow[] };

export type Database = {
  connections: { by_state: Record<string, number>; total: number; max: number; pool: { size: number; idle: number; max: number } };
  running: { pid: number; state: string; wait_event_type: string | null; seconds: number; query: string }[];
  waiting_locks: number;
  cache_hit_ratio: number | null;
  deadlocks: number;
  commits: number;
  rollbacks: number;
  temp_bytes: number;
  size: { bytes: number; limit_bytes: number | null; limit_source: string };
  tables: { name: string; bytes: number; rows: number; dead_rows: number }[];
  replication: { status: string; replicas: { application_name: string; state: string; sync_state: string; replay_lag_seconds: number | null }[] };
  instance_disk: { total_bytes?: number; used_bytes?: number; free_bytes?: number; status?: string };
};

export type EncryptionCheck = { id: string; label: string; status: "ok" | "warn" | "fail" | "provider" | "not_measured"; detail?: string; days_left?: number };

export type Encryption = { checked_at: string; checks: EncryptionCheck[] };

export type HistoryRange = {
  hours: number;
  points: {
    instance: string;
    at: string;
    minutes: number;
    database_ms: number | null;
    api_p95_ms: number | null;
    requests: number | null;
    errors: number | null;
    db_size_bytes: number | null;
    connections: number | null;
  }[];
};
