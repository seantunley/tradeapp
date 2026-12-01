# Operations Control Centre — stages 1–5

This is a WIP platform-administration surface, stacked on PR #32. It does not authorize multiple application replicas before HA prerequisites land.

## Activation

1. Deploy the app with its existing environment. Open /operations from the web admin cockpit. Only existing platform administrators can read the API or acknowledge incidents. Dealer access is denied by server authentication.
2. For shared telemetry, create a separate PostgreSQL database and run backend/operations_schema.sql explicitly against that database with a migration role. Give the application role only CONNECT, schema USAGE, SELECT/INSERT/UPDATE/DELETE on the operations tables and sequence USAGE; restrict the actions table to INSERT/SELECT. Do not point OPS_DATABASE_URL at the business database. Use separate databases for production and preview.
3. Set OPS_DATABASE_URL in the application environment. The collector publishes every five seconds plus collection time; the UI polls every five seconds plus request time. A stale heartbeat is detected after 20 seconds when another collector is alive. History is sampled per minute, retained seven days, and resolved incident records retained 90 days. Administrative action history is not purged by the collector.
4. Configure OPS_HEALTH_ENDPOINTS as a JSON object mapping trusted service identifiers to approved, non-billable HTTPS health endpoints. Never configure arbitrary user URLs, credentials, paid vendor APIs, or endpoints that mutate state. Use egress allowlists. A successful HTTP probe is reachability, not business correctness or replication certification.
5. Configure OPS_ALERT_WEBHOOK_URL and OPS_ALERT_WEBHOOK_TOKEN for a trusted HTTPS receiver. Receiver must deduplicate by Idempotency-Key; delivery is at least once for open incidents. Alert delivery is best-effort until configured and verified.
6. Optionally set OPS_VERCEL_TOKEN, OPS_VERCEL_PROJECT_ID and OPS_VERCEL_TEAM_ID for read-only deployment inventory. Limit token permissions to the intended project/team where supported. No rollback or other provider mutation API is exposed.
7. Run python backend/scripts/operations_watchdog.py on a separate always-on host with OPS_WATCHDOG_TARGET set to the production HTTPS /api/operations/ready endpoint and the alert receiver configured. The watchdog is not deployed by this PR. Its bounded queue is process-local; use a managed durable external monitor for stronger delivery guarantees.

## Safety and interpretation

- Snapshot metrics are bounded local observations, not whole-platform SLO measurements. Database size covers the current PostgreSQL database, not only the TradeApp schema. Latency includes pool acquisition. Database counters are cumulative. Missing metrics are not zero.
- Existing application authentication depends on the business database; if it fails, the authenticated dashboard can be unreachable. The standalone watcher remains the external detection path. Liveness reports process response; readiness currently checks DB connectivity only.
- Background task presence does not prove a job succeeded. Provider status is unknown without instrumentation. No replication lag, cross-region failover, restore success or SLA is inferred.
- Acknowledgement and closure of retired-instance incidents are transactional with their audit records. Closing an incident never changes the underlying infrastructure or declares it healthy.
- Maintenance mode, feature flags, queue retries, backup execution and provider rollback/failover remain disabled until the corresponding HA services, permissions and idempotency safeguards exist.
- Never enable multiple backend replicas until the audit and HA roadmap prerequisites are met.

## Release gates

Run backend and mobile CI. In an isolated environment provision the operations schema; test failed DB probes, store outage, duplicate acknowledgement, incident recovery, stale heartbeats, alert receiver failure and recovery, deployment adapter failure, and denied dealer access. Confirm no changes to business data, no credentials in telemetry, and that provider calls cannot incur paid transactions. Test browser navigation and accessibility. Rebase/merge only after PR #32 and dependent HA work are reviewed. No production provisioning or merge is part of this PR.
