# HA plan: HA-02 to HA-07 and the active PR dependency map

**Revision 2** (review of PR #39, issue #40). Baseline: `fix/audit-findings` at `edf391a`, where #37 RR-1 to RR-21 are
all fixed.

Inputs:
- [inventory](ha-inventory.md) (snapshot at `cad8db6`)
- [gap matrix](ha-gap-matrix.md) (the delta at `edf391a`)
- [decisions](ha-decisions.md)
- [target and failure model](ha-target.md)
- [SLOs and operations](ha-slo-and-operations.md)

Every PR follows the brief, section 6:
- a stated dependency;
- the actual code changed;
- behaviour compatibility (new switches keep today's behaviour);
- test commands and results;
- rollback steps;
- security implications;
- deferred risks.

No PR merges without a non-author approval. Items that need client input are marked **[CLIENT]**.

---

## 1. Active PR dependency map

**Stack:** `main` ← PR #3 (`tradeapp-import`, the PostgreSQL move) ← PR #32 (`fix/audit-findings`) ← HA branches
and PR #38.
- PR #3 must not deploy alone (#37, "Release evidence").
- **#37 is closed in code at `edf391a`.** Every RR item is fixed, logged and ticked, and none of its files is
  reserved any more.
- **PR #38 (Operations Control Centre, draft)** is stacked on #32. It is the operations page HA-R2 asks for (section 2,
  "Operations control"), and the HA PRs feed it data rather than building a second one.
- The HA branches are rebased onto the integration branch the reviewer names: the head of `fix/audit-findings` until
  #32 merges, then `tradeapp-import`. They are never merged in. Conflicting migrations are never merged automatically
  (brief 2).

### 1.1 What #37 already delivered, and how the HA PRs build on it

| #37 result | Commit | HA PR | Rule |
|---|---|---|---|
| Invoice ledger (`core/invoice_ledger.py`); generation serialised per dealership and period; daily reconciliation; backfill that pauses invoicing until reconciled | `7b40616`, `7c24e40`, `68e9ecb` | HA-05b | The job lease wraps this code. It does not change it. The ledger's `charge_key` is the invoice job's consumer dedup key. |
| Idempotency keys bound to a payload fingerprint (`_prior_by_key`) for payments and refunds; app-side unconfirmed attempts (`src/utils/moneyAttempt.ts`) | `0e72145`, `0d4677b`, `ed28901` | HA-05a | `idempotency.py` generalises `_prior_by_key`. There is no second scheme. |
| `spend_guard` and `docstore.snapshot()`; in-flight purchases expire | `62fd02e`, `2955c60` | HA-04 | The pool budget counts two connections per concurrent purchase check (gap row 29). |
| Push events (opaque payload) and device secret; one binding per device | `c939545`, `8d5e108` | HA-05b | The outbox sends the same payload. |
| CarTrust content refresh only from a verified fetch | `6588832` | HA-05b | The receipt, replay window and dedup are built on it. |
| Importer: locked cut-over, unique rules inside it, rollback with fingerprints, run lock | `433896f`, `c5733a7`, `33b90e7`, `edf391a` | HA-07 | The restore runbook uses it, after a rehearsal on a production copy. |
| Catalogue status in the shared marker; catalogue-dependent writes gated | `16dfc40`, `6f8e885` | HA-03 | Readiness reports it as `degraded` (ADR-HA-6). |
| `PUBLIC_PDF_SECRET` required in production; `APP_ENV` validated | `cff44f2`, `5478566` | HA-02 | Removed from HA-02's scope (already done). |

```mermaid
flowchart LR
  PR3[PR 3 tradeapp-import] --> PR32[PR 32 fix/audit-findings at edf391a]
  PR32 --> HA02[HA-02 config + identity]
  PR32 --> OCC[PR 38 Operations Control Centre]
  HA02 --> HA03[HA-03 health, readiness, drain, logs]
  HA03 --> OCC
  HA02 --> HA04[HA-04 DB contract, timeouts, pool budget]
  PR3 -. owner sign-off .-> HA04
  HA04 --> HA05a[HA-05a leases, outbox, idempotency, shared Kredo token]
  HA05a --> HA05b[HA-05b adopt in billing/cartrust/vehicles/push]
  HA03 --> HA06[HA-06 image, SBOM, portability gate]
  HA04 --> HA06
  HA05b --> HA07[HA-07 two-process drills, runbooks, acceptance]
  HA06 --> HA07
```

---

## 2. PRs

### HA-02: configuration and deployment identity

**Gate:** existing defaults unchanged.

| File | Change |
|---|---|
| `backend/core/config.py` | Append a validated block after the `APP_ENV` check. Every value is optional, and unset keeps today's behaviour. **`DEPLOYMENT_ID`** falls back to a platform id, then `GIT_COMMIT`. **`DEPLOY_REGION`**. **`DATABASE_READER_URL`** is validated as `postgres*://` if set, and unused until HA-04. **`RUN_BACKGROUND_JOBS`** is described below. **`JWT_SECRET_PREVIOUS`** is for verification only (ADR-HA-7). |
| `backend/core/auth.py` | Tokens carry a `kid`. Verification accepts the previous key until its deadline; signing uses only the current key. |
| `backend/server.py`, `backend/governance.py` | Background loops start only when `RUN_BACKGROUND_JOBS` allows. The system-log writer always runs. |
| `backend/push_direct.py` | Accept `FCM_SERVICE_ACCOUNT_JSON` and `APNS_KEY` contents as alternatives to file paths. |
| `backend/.env.example` | The new variables, empty. `test_env_example.py` enforces this. |
| `backend/tests_docstore/test_ha_config.py` (new) | All unset gives today's values. An invalid reader URL raises. Previous-key verification works within the window and fails after it. Jobs are off when switched off. |

**`RUN_BACKGROUND_JOBS` (HA-R6).** The default stays **on**, so today's single-server deployment keeps working
(brief 4.1: missing optional settings must not stop an existing deployment). The flag is **not** what makes scale-out
safe; HA-05a's database lease is. Until that lease is deployed, the release gate in section 4 forbids more than one
replica, whatever this flag says. An operator who sets the flag off on extra replicas reduces work; it does not remove
the gate.

### HA-03: health, readiness, draining and structured observability

**Gate:** no secret or topology leakage; bounded probes.

| File | Change |
|---|---|
| `backend/routes/health.py` (new) | `GET /api/health/live`, `/api/health/ready` and `/api/admin/health`, as in ADR-HA-6. Readiness checks three things: start-up finished (which includes the required unique rules), connected to the **writer** (`pg_is_in_recovery()` is false, with a bounded timeout), and not draining. The degraded list names: catalogue unverified (`catalogue_status()`), invoicing paused (`invoice_ledger.billing_paused()`), integrations switched off. |
| `backend/server.py` | Include the router. Set `app.state.started` at the end of `seed_data`. On SIGTERM: set draining, wait the grace period, then stop, and release job leases. |
| `backend/governance.py` | Optional JSON log formatter (`LOG_FORMAT=json`) with `request_id`, `deployment_id`, `region` and `level`, using the existing redaction. |
| `backend/llm_compat.py`, `backend/core/storage.py` | Explicit client timeouts. |
| `backend/tests_docstore/test_health.py` (new) | `live` is 200 with the database down. `ready` returns 503 within the bound when the database is unreachable, **when connected to a read-only replica** (simulated with a read-only role), and while draining. Bodies contain no host, URL, version or error text. `admin/health` is admin-only. |

**Deferred:** a metrics exporter, pending **[CLIENT]**'s monitoring provider. Circuit breakers go to the HA-07
release-blocker register.

### Operations control (PR #38, HA-R2)

The real-time operations page is **PR #38** (Operations Control Centre, draft, stacked on #32). HA-03 supplies its
data sources. Health endpoints alone are not monitoring, and this plan does not claim they are. Acceptance criteria
for PR #38, from HA-R2:

| Area | Must show or do |
|---|---|
| Status | HA status, database latency and size, pool saturation, replication lag (once a replica exists; "not applicable" until then), writer or reader identity, queue depth and oldest age (once HA-05a exists), vendor and scheduler status (lease holder, last run, invoicing paused), deployments, incidents |
| Freshness | Server-sent events with a polling fallback. Every value shows its age and becomes "unknown" past its freshness limit. History charts. |
| Access | Admin role only. Read-only by default. Any control is audited and needs an explicit confirmation. **No automatic failover control.** |
| Independence | Synthetic probes run from outside the hosting provider, with alert routing to people **[CLIENT]: provider and on-call**. |
| Tests | Acceptance tests for each state, including stale and unknown values. |

### HA-04: database routing contract, timeouts and the pool budget

**Gate:** coordinate with the database upgrade owner (PR #3). No production schema change.

| File | Change |
|---|---|
| `backend/docstore/__init__.py` | Optional `DB_ACQUIRE_TIMEOUT`, `DB_COMMAND_TIMEOUT`, and `statement_timeout` / `idle_in_transaction_session_timeout`. A read-only `Database` view (ADR-HA-2) that refuses writes before any SQL and skips DDL and the TTL purge. Pool rebuild on connection loss. Bounded, jittered retry of reads **outside** a transaction only; writes and commits are never retried. |
| `backend/routes/billing.py` | `_recompute_wallet`'s session lock becomes a transaction-scoped lock (gap row 4). |
| `backend/server.py` | The unique-index build moves inside the start-up lock, using a transaction-scoped lock. |
| `backend/query_indexes.py` | `CREATE INDEX CONCURRENTLY` keeps its session lock, on a **direct** connection (`DATABASE_DIRECT_URL`) when set. |
| `docs/deploy/connection-budget.md` (new) | `DB_POOL_SIZE` × instances × providers must stay under the plan's limit. Count two connections per concurrent purchase check (`docstore.snapshot`) and one per background job. |
| `backend/tests_docstore/test_docstore_routing.py` (new) | The reader refuses writes. With no reader URL, it uses the writer. Acquire times out on an exhausted pool. The statement timeout fires. Two concurrent `seed_data` runs both succeed. The pool recovers after `pg_terminate_backend`. |

**[CLIENT]** Neon pooler mode and connection limits.

### HA-05a: leases, outbox, idempotency and the shared Kredo token

**Gate:** schema work only after explicit approval. New collections are created only when `HA_JOBS_ENABLED=true`.

| File | Change |
|---|---|
| `backend/jobs.py` (new) | Leases timed by the database clock, with conditional renew and a fencing token checked at the write boundary (ADR-HA-3). The run wrapper provides attempts, timeout, dead letter, run id and checkpoint. |
| `backend/outbox.py` (new) | `enqueue()` inside the business transaction, and a leased consumer. Attempt states are `pending`, `sending`, `sent`, `ambiguous` and `failed`, resolved per vendor (ADR-HA-3, 5a). Provider message ids are stored. |
| `backend/idempotency.py` (new) | Generalises `_prior_by_key` (tenant- and operation-scoped key, fingerprint, conflict, stored outcome). Payments and refunds move onto it unchanged. |
| `backend/services/kredo_client.py` | The token moves to a `vendor_tokens` document, refreshed under a lease, so only one instance re-authenticates. |
| tests (new) | Run as **separate OS processes** against one database. Two lease holders: one runs. A paused holder's commit is rejected after expiry. A crash between the provider accepting a send and our commit is recorded as `ambiguous` and resolved by the vendor rule, with no double charge. Two Kredo clients produce one authentication. |

**[CLIENT]** Kredo's token policy (single active token?) and Resend's idempotency-key support on the plan.

### HA-05b: adoption in billing, CarTrust, the vehicle picker and push

| File | Change |
|---|---|
| `backend/routes/billing.py` | The scheduler loop (monthly batch, daily reconciliation, invoice e-mail retries, `release_stale_in_flight`) runs as one leased job with fencing. E-mail sends go through the outbox. |
| `backend/routes/cartrust.py` | Store the receipt before processing. A replay window (agreed with Kredo). Dedup on the receipt. A leased reconciliation poll. |
| `backend/push_direct.py`, `backend/core/notifications.py` | Through the outbox, with the same opaque payload. |
| `backend/routes/vehicles.py` | The picker cache is keyed on the catalogue marker. Stop writing the bundled file. |
| `backend/routes/kredo.py` | Market-value fetches become jobs, drained on shutdown. |
| tests (new) | Two processes: one batch and one e-mail per failure. A duplicate webhook has one effect. The picker cache is invalidated across processes. |

**Rule:** the old loop is removed in the same PR that enables the leased job (brief 4.4).

### HA-06: image, supply chain and portability

**Gate:** no live infrastructure changes.

| File | Change |
|---|---|
| `Dockerfile`, `.dockerignore` (new) | Python 3.11 slim, `requirements.txt`, Chromium baked in, `uvicorn server:app --proxy-headers --forwarded-allow-ips=<proxy addresses>` (ADR-HA-7). |
| `.github/workflows/portability.yml` (new) | Build once, generate an SBOM, scan (failing on high or critical, with dated exceptions), record the **digest**, start the image against PostgreSQL, and wait for `ready`. **A required gate before any standby release.** |
| `backend/scripts/check_secret_parity.py` (new) | Compares secret *names* on each provider with `.env.example`. Never reads values. |
| `backend/scripts/migrate.py` (new) | One-off migrations with a ledger, under an advisory lock on a direct connection (ADR-HA-5). |
| `docs/deploy/portable-build.md` (new) | Build and start, variables, health routes, one API hostname, CORS, digest promotion, IaC module boundaries. No credentials. |

**[CLIENT]** The standby provider, the Railway plan, and DNS or traffic management.

### HA-07: resilience drills, runbooks and foundation acceptance

**Gate:** all relevant regression tests pass.

| File | Change |
|---|---|
| `backend/tests_docstore/test_resilience.py` (new) | Brief section 7 cases with **two or more real processes**: database disconnect, pool exhaustion, slow vendor, duplicate webhook, worker crash, expired lease, stale worker, no duplicate scheduled effects, and cache loss. Isolated test database only. |
| `docs/runbooks/*.md` (new) | Failover and failback (ADR-HA-1 procedure with external fencing), backup and restore (the importer, after a rehearsal on a production copy), incident response (including immediate key revocation), and object-storage recovery. See [ha-slo-and-operations.md](ha-slo-and-operations.md). |
| `docs/architecture/ha-acceptance.md` (new) | The brief section 7 checklist with evidence, and the release-blocker register. |

---

## 3. Client inputs needed (consolidated)

| Topic | Question | Blocks |
|---|---|---|
| Data residency | South African users, EU hosting planned: the lawful basis for cross-border transfer, and whether the primary or DR copy must be in South Africa | Region choice |
| RPO for financial data | Is zero acknowledged loss required for payments, invoices and the wallet? | ADR-HA-1, database phase |
| Neon plan | HA behaviour, read replicas, PITR window, pooler mode, connection limit, direct endpoint, what independent DR copy is possible | HA-04, ADR-HA-1 |
| Railway plan | Replicas, regions, health checks, private networking, proxy chain | HA-02, HA-06 |
| Standby provider and routing | Which provider; DNS or traffic manager; TLS on the shared hostname | HA-06, infrastructure phases |
| Kredo | Token policy, webhook retry policy, timestamp window, callback IP ranges | HA-05a/b |
| Resend | Idempotency-key support on the plan | HA-05a outbox |
| Monitoring and on-call | An independent provider, alert routing, named people | PR #38, HA-03 |
| Secrets | Custody and rotation per provider; `PUBLIC_PDF_SECRET` set in production | Deployment |
| Migrations | Approval of new collections (`job_leases`, `outbox`, `vendor_tokens`, `schema_migrations`) | HA-05/HA-06 |
| Readiness policy | Confirm "degraded, not unready" for the catalogue and paused invoicing (both now fail safely, RR-18 and RR-20) | HA-03 |

## 4. Release gate for more than one backend replica (HA-R6)

Production runs **one** backend replica until **all** of the following are merged, deployed and tested together.
There is no partial gate.

1. **HA-02:** deployment identity, the background-jobs switch, and key ids.
2. **HA-03:** readiness that checks the writer role, plus draining on shutdown.
3. **HA-04:** bounded pools and timeouts, the connection budget, and DDL on a direct connection.
4. **HA-05a and HA-05b:** every background loop under a database lease with fencing, the shared Kredo token, the
   outbox, and the picker cache keyed on the shared marker.
5. **HA-07:** the two-process failure drills passed, with evidence in `ha-acceptance.md`.

The same gate applies to a second region and to the standby provider. Each of those also needs the ADR-HA-1 failover
procedure rehearsed.
