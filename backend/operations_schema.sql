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
-- Handed over: the server that raised it shut down or was replaced; its replacement adopts it or confirms recovery.
ALTER TABLE ops.incidents ADD COLUMN IF NOT EXISTS handed_over_at timestamptz;
-- Not seen since, but recovery not yet confirmed by fresh evidence (no traffic, no reading).
ALTER TABLE ops.incidents ADD COLUMN IF NOT EXISTS unconfirmed_since timestamptz;
-- Every change of an incident (opened, worse, reopened, resolved, handed over, retired) as a durable event to send:
-- its id is the alert's idempotency key; a claim is a lease (claim_token, next_attempt); failures back off and
-- after a number of attempts the event is dead-lettered (dead_at), never silently dropped.
CREATE TABLE IF NOT EXISTS ops.alert_events (
 id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
 incident_id text NOT NULL, kind text NOT NULL, severity text NOT NULL, service text NOT NULL,
 instance text NOT NULL, message text NOT NULL, created_at timestamptz NOT NULL DEFAULT now(),
 attempts int NOT NULL DEFAULT 0, next_attempt timestamptz NOT NULL DEFAULT now(),
 claim_token text, sent_at timestamptz, dead_at timestamptz
);
CREATE INDEX IF NOT EXISTS ops_alert_events_due ON ops.alert_events(next_attempt) WHERE sent_at IS NULL AND dead_at IS NULL;
COMMIT;
