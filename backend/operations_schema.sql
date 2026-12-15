-- Apply only to a dedicated operations database, never automatically at application startup.
BEGIN;
-- One upgrade at a time (#111): two runs at once wait for each other instead of racing on CREATE ... IF NOT EXISTS.
-- Everything below is one transaction, so a failure part-way leaves the previous version untouched.
SELECT pg_advisory_xact_lock(hashtext('tradeapp-ops-schema'));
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
ALTER TABLE ops.actions ADD COLUMN IF NOT EXISTS actor_email text;  -- schema 4: who acknowledged, shown in the console
-- Latest acknowledgement on an incident page and in the shared snapshot. No actor details in the index.
CREATE INDEX IF NOT EXISTS ops_actions_ack ON ops.actions(incident_id, id DESC) WHERE action='acknowledge';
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
CREATE INDEX IF NOT EXISTS ops_alert_events_incident ON ops.alert_events(incident_id, id);
-- The machine the raising server ran on: a local problem (disk, pool, its API, its jobs) handed over is adopted or
-- closed only by that server's successor on the same machine, never by an unrelated server.
ALTER TABLE ops.incidents ADD COLUMN IF NOT EXISTS host text;
-- The server named as its replacement when it was handed over (NULL: the next one started on the same machine).
ALTER TABLE ops.incidents ADD COLUMN IF NOT EXISTS successor text;
-- Open incidents from before alert events existed, never sent: given their 'opened' event, so none is lost.
INSERT INTO ops.alert_events(incident_id,kind,severity,service,instance,message)
SELECT i.id,'opened',i.severity,i.service,i.instance,i.message FROM ops.incidents i
WHERE i.resolved_at IS NULL AND i.notified_at IS NULL
  AND NOT EXISTS (SELECT 1 FROM ops.alert_events e WHERE e.incident_id=i.id);
-- The schema version the application checks before it writes (core/operations_store.SCHEMA_VERSION).
CREATE TABLE IF NOT EXISTS ops.meta (key text PRIMARY KEY, value text NOT NULL);
-- Schema 5 (#111). A replayed alert is marked, so the receiver can tell history from the latest state.
ALTER TABLE ops.alert_events ADD COLUMN IF NOT EXISTS replayed_at timestamptz;
-- Operator actions across the two databases (replay, retire) by an id the console chose: a repeat with the same id
-- returns the recorded result, and an unknown outcome (a timeout) can be looked up.
CREATE TABLE IF NOT EXISTS ops.operator_actions (
 action_id text PRIMARY KEY, kind text NOT NULL, actor_id text NOT NULL, reason text NOT NULL,
 result jsonb NOT NULL, at timestamptz NOT NULL DEFAULT now()
);
-- This operations database's own name for its alerts' idempotency keys: made once, never changed by a restore of
-- another environment's database or by APP_ENV.
INSERT INTO ops.meta VALUES ('namespace', gen_random_uuid()::text) ON CONFLICT (key) DO NOTHING;
INSERT INTO ops.meta VALUES ('schema_version','5') ON CONFLICT (key) DO UPDATE SET value=EXCLUDED.value;
COMMIT;
