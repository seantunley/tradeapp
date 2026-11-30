-- Apply only to a dedicated operations database, never automatically at application startup.
BEGIN;
CREATE SCHEMA IF NOT EXISTS ops;
CREATE TABLE IF NOT EXISTS ops.snapshots (
 instance text PRIMARY KEY, observed_at timestamptz NOT NULL, payload jsonb NOT NULL
);
CREATE TABLE IF NOT EXISTS ops.incidents (
 id text PRIMARY KEY, instance text NOT NULL, service text NOT NULL,
 severity text NOT NULL, message text NOT NULL, opened_at timestamptz NOT NULL,
 last_seen timestamptz NOT NULL, acknowledged_at timestamptz, resolved_at timestamptz,
 notified_at timestamptz, last_attempt timestamptz
);
CREATE TABLE IF NOT EXISTS ops.actions (
 id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
 incident_id text NOT NULL, actor_id text NOT NULL, action text NOT NULL,
 at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS ops_incident_last_seen ON ops.incidents(last_seen);
CREATE UNIQUE INDEX IF NOT EXISTS ops_active_incident ON ops.incidents(instance,service) WHERE resolved_at IS NULL;
ALTER TABLE ops.actions ADD COLUMN IF NOT EXISTS reason text;
CREATE TABLE IF NOT EXISTS ops.history (
 instance text NOT NULL, observed_at timestamptz NOT NULL, payload jsonb NOT NULL,
 PRIMARY KEY(instance,observed_at)
);
CREATE INDEX IF NOT EXISTS ops_history_time ON ops.history(observed_at);
COMMIT;
