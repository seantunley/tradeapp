# HA plan: HA-02 to HA-07 and the active PR dependency map

Inputs:
- [inventory](ha-inventory.md)
- [gap matrix](ha-gap-matrix.md)
- [decisions](ha-decisions.md)
- [target and failure model](ha-target.md)

Every PR follows the brief, section 6:
- a stated dependency;
- the actual code changed;
- behaviour compatibility, with all new switches defaulting off;
- test commands and results;
- rollback steps;
- security implications;
- deferred risks.

No PR merges without a non-author approval.

Items that need client input are marked **[CLIENT]**.

---

## 1. Active PR dependency map

**Stack:** `main` ← PR #3 (`tradeapp-import`, the PostgreSQL move) ← PR #32 (`fix/audit-findings`) ← the HA branches.
- PR #3 must not deploy alone (#37, "Release evidence").
- #36 is fully ticked except R3-4.
- #37 (RR-1 to RR-9) is being fixed now on `fix/audit-findings`.
- At the time of writing, the local `fix/audit-findings` is two commits ahead of `cad8db6`: `5478566` (RR-8) and
  `7c53eb4` (RR-9). `origin/fix/audit-findings` is still at `cad8db6`.

### 1.1 Files #37 is editing (do not touch until #37 is done)

| File | #37 finding | Status seen | HA work that needs this file |
|---|---|---|---|
| `backend/routes/billing.py` | RR-1 (scheduler re-sweep), RR-2 (invoice serialisation, unique charge allocation), RR-3 (payment idempotency), RR-4 (wallet guard) | open | HA-04 (wallet advisory lock, `:159-165`); HA-05b (scheduler lease, e-mail claim, refund idempotency) |
| `backend/routes/cartrust.py` | RR-5 (failed fetch overwrites completed content) | open | HA-05b (webhook receipt, replay window, event dedup) |
| `backend/routes/cover.py` | RR-4 (cover fee wallet guard), as listed in the brief | open | none planned |
| `backend/scripts/import_mongo_export.py` | RR-6 (importer replaces live collections) | open | HA-07 (backup and restore runbook relies on it) |
| `backend/push_direct.py` | RR-7 (push privacy, device revocation) | open | HA-02b (key contents from env); HA-05b (push via outbox) |
| `mobile/src/context/AuthContext.tsx` | RR-7 | open | none |
| `backend/core/config.py` | RR-8 (unknown `APP_ENV` rejected) | **done locally** (`5478566`) | HA-02 (HA settings, `PUBLIC_PDF_SECRET` check) |
| `backend/core/startup.py` | RR-9 (catalogue verified at start) | **done locally** (`7c53eb4`) | HA-03 (reads the RR-9 marker); HA-04 (start-up lock reorder) |
| `backend/routes/vehicles.py` | RR-9 (touched by `7c53eb4`; **not in the brief's list**) | done locally | HA-05b (picker cache version key, stop the file write) |
| `backend/.env.example` | RR-8 (touched by `5478566`; not in the brief's list) | done locally | HA-02, HA-03, HA-04 (new variables) |
| `backend/tests_docstore/test_lifecycle.py`, `test_docstore.py` | RR-8, RR-9 tests | done locally | HA PRs add **new** test files instead |
| likely: `backend/unique_indexes.py` (RR-2 unique source keys), `mobile/src/components/AdminBillingCockpit.tsx` (RR-3 admin client wiring) | RR-2, RR-3 | not yet seen | HA-04 (unique-index build under the lock) |

### 1.2 Findings mapped to brief workstreams

| Finding | Brief | HA PR that builds on it | Rule |
|---|---|---|---|
| RR-1 scheduler never revisits a month | 4.4 jobs | HA-05b wraps the fixed sweep in a lease with fencing | HA does **not** change the sweep logic. It adds the lease and the fencing check around #37's code. |
| RR-2 invoice generation not serialised; no unique charge identity | 4.4 jobs, 4.3 idempotency | HA-05b reuses RR-2's per-dealership-and-period lock and charge keys as the consumer dedup | #37's unique charge allocation becomes the idempotency key for the invoice job. |
| RR-3 payment idempotency optional and unbound | 4.3 | HA-05a generalises RR-3's scheme (tenant-scoped key, payload fingerprint, 409 on conflict, re-read) into a helper; HA-05b applies it to deposit refunds | The RR-3 implementation is the reference. HA-05 must not ship a second, different scheme. |
| RR-4 stale wallet authorises spending | 4.3 | HA-04's lock helper replaces the session lock in `_recompute_wallet` after RR-4 lands | If RR-4 moves to a ledger or reservations, HA-04 drops this change. |
| RR-5 CarTrust callback race | 4.4 webhooks | HA-05b adds receipt-first, a timestamp window, event dedup and a reconciliation poll | Built on RR-5's verified-fetch-only update. |
| RR-6 importer replaces live data | 8 (restore) | HA-07's backup and restore runbook | The runbook cites the fixed importer; it is not written before RR-6 is fixed. |
| RR-7 push cleanup and payload | 4.3 outbox, 4.6 | HA-05b sends pushes through the outbox, keeping RR-7's generic payload and device credential | Same file: after #37. |
| RR-8 unknown `APP_ENV` | 4.1 | HA-02 extends the same validation block | Append below RR-8's check. |
| RR-9 partial catalogue | 4.5 readiness | HA-03 reports the catalogue from the database marker `catalogue_versions.verified`, not `CATALOGUE_STATE` | ADR-HA-6 proposes "degraded, not unready". **The #37 reviewer must confirm.** |

### 1.3 Sequencing rules

1. HA branches start from the **head of `fix/audit-findings` after #37 is closed**, or from `tradeapp-import` once
   #32 is merged, whichever the reviewer names as the integration branch.
2. They are rebased, never merged in. Conflicting migrations are never merged automatically (brief 2).
3. Before #37 closes, only HA-03 and HA-05a may start. They touch no #37 file. Their only dependency is reading RR-9's
   marker field, which is already committed in `7c53eb4`.
4. HA-04 changes `docstore`, the layer PR #3 introduced. **Coordinate with the owner of the database upgrade**, and
   rebase after #3's review findings are settled.
5. Each "b" part (a #37 file) waits for #37 to close.

```mermaid
flowchart LR
  PR3[PR 3 tradeapp-import] --> PR32[PR 32 fix/audit-findings]
  I37[Issue 37 RR-1..RR-9] --> PR32
  PR32 --> HA02[HA-02 config + identity]
  HA01[HA-01 docs] --> HA03[HA-03 health + logs]
  HA01 --> HA05a[HA-05a jobs/outbox/idempotency core]
  HA02 --> HA03
  HA02 --> HA04[HA-04 DB contract]
  PR3 -. owner sign-off .-> HA04
  HA04 --> HA05b[HA-05b adopt in billing/cartrust/vehicles/push]
  HA05a --> HA05b
  I37 --> HA05b
  HA03 --> HA06[HA-06 portability + CI]
  HA04 --> HA06
  HA05b --> HA07[HA-07 resilience tests + runbooks]
  HA06 --> HA07
```

HA-03 can be drafted before HA-02. It reads its deployment fields with `os.environ.get` defaults, then switches to the
HA-02 settings at rebase.

---

## 2. PRs

### HA-02: configuration and deployment identity

**Gate:** existing defaults unchanged. The one exception is a deliberate fail-closed security change, flagged below.

| File | Change |
|---|---|
| `backend/core/config.py` | **Append** a validated block after RR-8's `APP_ENV` check. All of these are optional, and an unset value means today's behaviour: `DEPLOYMENT_ID` (falls back to a platform id, then `GIT_COMMIT`), `DEPLOY_REGION`, `DATABASE_READER_URL` (validated as `postgres*://` if set; unused until HA-04), `RUN_BACKGROUND_JOBS` (default **true**), `JWT_SECRET_PREVIOUS` (verification only). Production refuses to start without `PUBLIC_PDF_SECRET` or `SECRET_KEY`. |
| `backend/core/auth.py` | `_user_from_token` (`:55-60`) also tries `JWT_SECRET_PREVIOUS` when it is set. Signing still uses `JWT_SECRET`. |
| `backend/server.py` | Wrap the loop starts at `:312` and `:344-347` with `if RUN_BACKGROUND_JOBS`. The system-log writer always runs. |
| `backend/governance.py` | `start()` (`:288-300`) takes `with_prune` so the prune follows `RUN_BACKGROUND_JOBS`. |
| `backend/.env.example` | Add the new variables, empty. `test_env_example.py` enforces this. |
| `backend/tests_docstore/test_ha_config.py` (new) | Every variable unset gives today's values. An invalid `DATABASE_READER_URL` raises. Production without `PUBLIC_PDF_SECRET` raises. A previous JWT key verifies, and a token signed with an unknown key does not. `RUN_BACKGROUND_JOBS=false` starts no loops. |

- **Avoids #37:** it waits until #37 is done with `core/config.py` (RR-8 is already committed) and appends only.
- **Behaviour change:** requiring `PUBLIC_PDF_SECRET` in production. **[CLIENT]** Confirm it is set in every
  production environment before merging. Without it, public PDF links are forgeable today
  (`backend/routes/public_valuation.py:70-74`).
- **HA-02b (after #37 RR-7):** `backend/push_direct.py` accepts `FCM_SERVICE_ACCOUNT_JSON` and `APNS_KEY` contents as
  alternatives to the file paths.
- **Interim use:** with `RUN_BACKGROUND_JOBS=false` on all but one replica, N>1 becomes possible **except for Kredo**.
  The Kredo token still thrashes, so a single replica remains the rule until HA-05a.
- **Deferred:** a central settings object. Do not refactor existing reads in this PR (no blanket refactor).

### HA-03: health endpoints and structured observability

**Gate:** no secret or topology leakage; bounded probes.

| File | Change |
|---|---|
| `backend/routes/health.py` (new) | `/api/health/live`, `/api/health/ready` and `/api/admin/health`, as in ADR-HA-6. Readiness checks the start-up flag and a writer `SELECT 1` with a timeout. The catalogue state is read from `catalogue_versions` (the RR-9 marker field `verified`). |
| `backend/server.py` | Include the router. Set `app.state.started = True` as the last line of `seed_data`. Add a JSON exception handler that maps database timeouts to 503 (or leave this to HA-04). |
| `backend/governance.py` | Optional JSON log formatter (`LOG_FORMAT=json`, default text), carrying `request_id`, `deployment_id`, `region` and `level`, with existing redaction (`:135-144`). Installed in `start()`, so `core/config.py:88` is not touched. |
| `backend/llm_compat.py` | Explicit client timeouts at `:75` and `:98`. |
| `backend/core/storage.py` | Pass `timeout=` to the Cloudinary uploads at `:59` and `:116`. |
| `backend/.env.example` | `LOG_FORMAT`. |
| `backend/tests_docstore/test_health.py` (new) | `live` is 200 with the database unavailable. `ready` is 503 within the bound when the database is unreachable. `ready` bodies contain no host, URL, version or exception text. `/api/admin/health` gives 401 or 403 to non-admins. JSON logs carry the request id and redact tokens. |

- **Avoids #37:** it touches none of the #37 files. It depends on RR-9's marker field only.
- **Deferred:** a metrics exporter, pending **[CLIENT]**'s choice of monitoring provider. Circuit breakers go to the
  HA-07 test plan as a release blocker.

### HA-04: database routing contract and safe error handling

**Gate:** coordinate with the database upgrade owner (PR #3). No production schema change.

| File | Change |
|---|---|
| `backend/docstore/__init__.py` | 1. `_Pool` (`:64-75`): optional `DB_ACQUIRE_TIMEOUT`, `DB_COMMAND_TIMEOUT`, and `statement_timeout` / `idle_in_transaction_session_timeout` via `server_settings`. Unset means no timeout, as today; recommended values are documented and enabled per environment after a load test. 2. A read-only `Database` view (ADR-HA-2) that refuses writes before any SQL, skips `_conn_pool` DDL and the TTL purge, and uses the reader pool or the writer when no reader is configured. 3. `advisory_lock(key)`: a transaction-scoped lock on one pinned connection. 4. Rebuild the pool on connection-loss errors, and retry only reads that are outside a transaction (bounded, with jitter). Writes and commits are never retried. |
| `backend/core/db.py` | Expose `db` (writer, unchanged) and `db_reader` (opt-in). |
| `backend/server.py` | Move the unique-index build (`:325-331`) inside the start-up lock (`:353-359`), and use `advisory_lock`. |
| `backend/query_indexes.py` | Keep the session lock, because `CREATE INDEX CONCURRENTLY` cannot run in a transaction, but take it on a **direct** connection when `DATABASE_DIRECT_URL` is set. |
| `backend/.env.example` | The new database variables, plus `DATABASE_DIRECT_URL`. |
| `backend/tests_docstore/test_docstore_routing.py` (new) | The reader refuses insert, update and delete. With no reader URL, it uses the writer. The reader performs no DDL. Acquire times out with `DB_POOL_SIZE=1` and the connection held. The statement timeout cancels `pg_sleep`. Two concurrent `seed_data` runs on a fresh schema both succeed. The pool recovers after `pg_terminate_backend`. |

- **Avoids #37:** `billing.py:159-165` (wallet lock) changes in a follow-up after RR-4, which may replace it outright.
  If RR-2 edits `unique_indexes.py`, the lock reorder in `server.py` is rebased onto it.
- **Deferred:**
  - the migration ledger and runner (ADR-HA-5), which moves to HA-06;
  - routing any call site to the reader, which waits for a verified replica.
- **[CLIENT]** The Neon pooler mode and connection limits, to set `DB_POOL_SIZE` × instances.

### HA-05a: jobs, outbox and idempotency core (no #37 files)

**Gate:** schema work deferred until explicitly approved. New collections are created only when `HA_JOBS_ENABLED=true`
(default off), which in this phase means tests only.

| File | Change |
|---|---|
| `backend/jobs.py` (new) | Lease acquire, renew and release by compare-and-set on `job_leases`, with an incrementing fencing token (ADR-HA-3). `fenced(db, job, token)` is `docstore.transaction` plus `find_locked` on the lease, and aborts if the lease was lost. A run wrapper gives attempts, timeout, dead letter, run id and `governance.system_actor`. It reuses the pattern in `backend/routes/rewards.py:170-183`. |
| `backend/outbox.py` (new) | `enqueue()` inside a transaction. A claim-and-send consumer with an idempotent message id, storing the provider id. |
| `backend/idempotency.py` (new) | A helper that generalises RR-3: a key scoped by tenant and operation, a payload fingerprint, conflict detection and a stored outcome. It is written **after RR-3 lands**, from RR-3's code. |
| `backend/services/kredo_client.py` | Shared token: the cache moves to a `vendor_tokens` document, and refresh is lease-guarded so that one instance re-authenticates (`:168-181`). Behind `HA_JOBS_ENABLED`. |
| `backend/tests_docstore/test_jobs.py`, `test_outbox.py`, `test_idempotency.py` (new) | Two holders: one runs. Expired lease and stale owner: the write is rejected at commit. Same key at once: one effect. Different payload: 409. A key from another tenant does not replay. Crash after send: one dedup, not two sends. Two Kredo clients on one database: one auth. |

**[CLIENT]** Confirm with Kredo whether more than one active token per account is possible. If it is, the shared
token is unnecessary.

### HA-05b: adoption in the files #37 owns (after #37 closes)

| File | Change |
|---|---|
| `backend/routes/billing.py` | The scheduler loop (`:1455-1490`) runs under `jobs.py`. `retry_failed_invoice_emails` (`:883-893`) becomes outbox sends with a claim. The deposit refund (`:624-651`) uses `idempotency.py`. The wallet recompute uses `advisory_lock`, if RR-4 kept a lock. |
| `backend/routes/cartrust.py` | Store the callback receipt (event hash, timestamp) before processing. Reject a timestamp outside a window (to be agreed with Kredo). Dedup on the receipt. A reconciliation poll as a leased job. Move the direct Cloudinary call (`:299`) behind `core/storage.py`. |
| `backend/push_direct.py`, `backend/core/notifications.py` | Pushes go through the outbox, keeping RR-7's payload rules. |
| `backend/routes/vehicles.py` | Key the picker cache on `catalogue_versions.loaded_at` (one indexed read), or give it a short TTL. Stop writing the bundled file (`:44-55,409`); the database is authoritative. |
| `backend/routes/kredo.py` | Market-value fetches run as jobs and are drained on shutdown (`:331-339`). |
| new tests per change | Two instances (two app objects, one database): one invoice batch and one e-mail per failure. Duplicate webhook: one effect. Stale picker cache invalidated across instances. |

- **Gate:** #37 is closed, and its tests pass unchanged.
- **Rule:** both schedulers are never enabled at once. The old loop is removed in the same PR that enables the leased
  job (brief 4.4).

### HA-06: portability and CI validation

**Gate:** no live infrastructure changes.

| File | Change |
|---|---|
| `Dockerfile`, `.dockerignore` (new) | Python 3.11 slim; `requirements.txt`; Chromium baked in at build time (no runtime install); `uvicorn server:app --proxy-headers`; label `GIT_COMMIT`. |
| `.github/workflows/portability.yml` (new, `workflow_dispatch` only) | Build the image, run it against a Postgres 18 service, and wait for `/api/health/ready`. It does not edit `ci.yml` (the R32-14 audit gates live there). |
| `backend/scripts/migrate.py` (new) | A one-off migration runner (ADR-HA-5): `schema_migrations` ledger, `pg_advisory_lock` on `DATABASE_DIRECT_URL`, dry-run by default. The first entries are the `dealer_invoices` back-fill and the drop at `backend/unique_indexes.py:49-50` (moved there only with approval). |
| `docs/deploy/portable-build.md` (new) | Build and start commands, environment variable list, health routes, Vercel static-web assumptions, one API hostname, image pinned by SHA, and IaC module boundaries (compute, network, database, storage, queue = Postgres, monitoring), with no credentials. |

**[CLIENT]**
- the standby provider;
- the Railway plan (replicas, regions);
- the DNS or traffic manager (Cloudflare is already referenced at `backend/server.py:283-291`).

### HA-07: resilience tests, runbooks and foundation acceptance

**Gate:** all relevant regression tests pass.

| File | Change |
|---|---|
| `backend/tests_docstore/test_resilience.py` (new) | The brief section 7 cases: database disconnect, pool exhaustion, slow optional service (fake vendor), duplicate webhook, worker crash, expired lease, stale worker, two instances with no duplicate scheduled effects, and cache loss with no corruption. Isolated test database only. |
| `docs/runbooks/failover.md`, `failback.md`, `backup-restore.md`, `incident-response.md` (new) | Manual, fenced procedures (ADR-HA-1). Backup and restore uses the importer **after RR-6**. |
| `docs/architecture/ha-acceptance.md` (new) | A brief section 7 checklist with evidence, and a release-blocker register for every deferred durable component. |

**[CLIENT]** RPO and RTO for financial data; data residency (see section 3); backup retention; a restore-drill
schedule.

---

## 3. Client inputs needed (consolidated)

| Topic | Question | Blocks |
|---|---|---|
| Data residency | Dealers and the public are in South Africa (ZAR, SAST, POPIA redaction at `backend/governance.py:140-144`). Hosting is planned for the EU. Confirm the lawful basis for cross-border transfer, and whether a South African region is required for the primary or the DR copy. | Region choice (brief 4.6, 8.1) |
| RPO for financial data | Is zero acknowledged loss required for payments, invoices and the wallet? That decides synchronous versus asynchronous replication. | ADR-HA-1, database phase |
| Neon plan | HA and replica features, PITR window, pooler mode, connection limit, direct-endpoint availability. | HA-04 values, ADR-HA-5 (physical versus logical) |
| Railway plan | Replica count, regions, health-check configuration, private networking. | HA-02/HA-06 |
| Standby provider and routing | Which provider; DNS or traffic manager; TLS on the shared hostname. | HA-06, infrastructure phases |
| Kredo | Token policy (single active?), webhook retry policy, callback timestamp window, callback IP ranges. | HA-05a/b |
| Monitoring | An independent provider and alert routing. | HA-03 exporter |
| Secrets | Custody and rotation per provider; `PUBLIC_PDF_SECRET` set in production. | HA-02 |
| Migrations | Approval of new collections (`job_leases`, `outbox`, `vendor_tokens`, `schema_migrations`) and of the first ledger entries. | HA-05/HA-06 go-live |
| Readiness policy | Confirm with the #37 reviewer: an unverified catalogue means "degraded", not "unready". | HA-03 |

## 4. Until these land

Run **one** backend replica. Production must not scale out until both of these are merged and tested:
- HA-05a's shared Kredo token and job leases;
- HA-04's timeouts.

This is the explicit release blocker for any N>1 topology (brief 10).
