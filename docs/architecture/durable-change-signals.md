# ADR: durable scoped change hints (candidate, not deployed)

**Decision:** Store random revision tokens per hashed audience shard transactionally in PostgreSQL, via the same connection as docstore's audited writes. No broker, global hot business counter or after-commit-only durability. Owner scope for cover writes uses the canonical projected lookup; user-specific saved/declined hints and auth revocation tokens are separate. Tokens carry no business fields.

**Migration:** `DURABLE_CHANGE_ENABLED=false` by default. Upgrade all API replicas, background writers and maintenance scripts before enabling; old writers or direct SQL do not emit these tokens, so mixed-version operation is not accepted. Prepare the table and canonical lookup tables before enabling a writer. Rollback by disabling the shared transport first, then the writer flag; retain the table (no destructive migration). Schema creation takes a bounded startup deployment operation, not a request-time DDL.

**Transport:** Not provided by this storage PR. A subsequent candidate must batch reads per replica, validate the pre-authentication fence and current revocation tokens, fail closed on unhealthy reads, and keep no transaction open while waiting. Economy mode must disable active transport. Current local pilot is unchanged.

**Risk and acceptance:** Test cross-process committed updates, rollback, old writer exclusion, legacy IDs and audience parity, lock/deadlock behaviour under concurrent multi-document transactions, and query/connection cost. The row count is proportional to distinct audience/shard keys; retention cleanup of inactive tokens is still required. A dropped or missing token must cause conservative resync, never authorize an action. Do not enable merely because storage CI passes.
