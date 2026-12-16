-- Development owner job only, after explicit approval and secure provisioning
-- of the dedicated SQL login. Reapply after migrations, no default grants.
BEGIN;
DO $access$
BEGIN
  IF NOT EXISTS (
    SELECT FROM pg_roles r WHERE rolname = 'tradeapp_backup' AND rolcanlogin
      AND NOT (rolsuper OR rolcreaterole OR rolcreatedb OR rolreplication OR rolbypassrls)
      AND NOT EXISTS (SELECT FROM pg_auth_members WHERE member = r.oid)
      AND NOT has_schema_privilege(r.oid, 'tradeapp', 'CREATE')
      AND NOT has_schema_privilege(r.oid, 'docstore_internal', 'CREATE')
  ) THEN
    RAISE EXCEPTION 'Pre-provision an unprivileged backup-only login';
  END IF;
END
$access$;
GRANT USAGE ON SCHEMA tradeapp, docstore_internal TO tradeapp_backup;
GRANT SELECT ON ALL TABLES IN SCHEMA tradeapp, docstore_internal TO tradeapp_backup;
GRANT SELECT ON ALL SEQUENCES IN SCHEMA tradeapp, docstore_internal TO tradeapp_backup;
ALTER ROLE tradeapp_backup SET default_transaction_read_only = on;
COMMIT;
