-- Owner migration on the independent operations database. Never run by the API.
BEGIN;
SET LOCAL lock_timeout = '3s';
DO $guard$
BEGIN
  IF current_database() <> 'tradeapp_ops' OR current_user <> 'tradeapp_ops_owner'
     OR to_regclass('ops.actions') IS NULL OR to_regnamespace('tradeapp') IS NOT NULL THEN
    RAISE EXCEPTION 'Use the independent Operations database owner';
  END IF;
END
$guard$;
SELECT pg_advisory_xact_lock(hashtext('tradeapp-backup-schema'));
CREATE SCHEMA IF NOT EXISTS backup;
CREATE TABLE IF NOT EXISTS backup.state (
    name text PRIMARY KEY, value jsonb NOT NULL, updated_at timestamptz NOT NULL DEFAULT clock_timestamp()
);
-- The writer can read and append, never UPDATE, TRUNCATE or DELETE. Runtime
-- and owner must be different roles. Keep this outside generic log rotation.
CREATE TABLE IF NOT EXISTS backup.journal (
    seq bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    identity_key text NOT NULL UNIQUE, occurred bigint NOT NULL,
    source text NOT NULL, kind text NOT NULL, result text NOT NULL,
    run text NOT NULL, actor text NOT NULL, detail jsonb NOT NULL,
    previous text NOT NULL, digest text NOT NULL,
    received_at timestamptz NOT NULL DEFAULT clock_timestamp()
);
CREATE INDEX IF NOT EXISTS backup_recent ON backup.journal (occurred DESC, seq DESC);
CREATE INDEX IF NOT EXISTS backup_run ON backup.journal (run, occurred DESC, seq DESC);
CREATE INDEX IF NOT EXISTS backup_attempt ON backup.journal ((detail->>'attempt')) WHERE detail ? 'attempt';
CREATE INDEX IF NOT EXISTS backup_source ON backup.journal (source, occurred DESC, seq DESC);
-- Append in SQL under one transaction lock. Hash the actual projected fields
-- (including the source event time) rather than trusting a client-supplied hash.
CREATE OR REPLACE FUNCTION backup.chain() RETURNS trigger LANGUAGE plpgsql
SET search_path = pg_catalog AS $$
BEGIN
    PERFORM pg_advisory_xact_lock(hashtext('tradeapp-backup-journal'));
    NEW.previous := coalesce((SELECT digest FROM backup.journal ORDER BY seq DESC LIMIT 1), '');
    NEW.digest := encode(sha256(convert_to(jsonb_build_array(NEW.previous, NEW.seq, NEW.identity_key,
        NEW.occurred, NEW.source, NEW.kind, NEW.result, NEW.run, NEW.actor, NEW.detail)::text,'UTF8')), 'hex');
    RETURN NEW;
END $$;
DROP TRIGGER IF EXISTS backup_link ON backup.journal;
CREATE TRIGGER backup_link BEFORE INSERT ON backup.journal
FOR EACH ROW EXECUTE FUNCTION backup.chain();
REVOKE ALL ON SCHEMA backup FROM PUBLIC;
REVOKE ALL ON ALL TABLES IN SCHEMA backup FROM PUBLIC;
GRANT USAGE ON SCHEMA backup TO tradeapp_ops_app;
GRANT SELECT, INSERT, UPDATE ON backup.state TO tradeapp_ops_app;
GRANT SELECT, INSERT ON backup.journal TO tradeapp_ops_app;
COMMIT;
