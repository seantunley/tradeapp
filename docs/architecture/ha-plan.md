# HA plan: HA-02 to HA-07 and the active PR dependency map

**Revision 5** (5 December 2026, `main` at `abf2c0d`): status refreshed. #32 (#37's findings) merged on 30 November,
so section 1.2's register is closed. Billing was removed on 3 December, which takes HA-05b's billing work and every
billing input out of scope. What exists now, against each PR below: HA-03 is largely in (`/live`, `/ready`,
draining); HA-06 has a container build in CI; HA-05a has one adopter (the e-mail outbox). Nothing of HA-02, HA-04's
reader contract, job leases, the shared Kredo token or HA-07 exists yet. The current gaps are in
[the gap matrix, delta at `abf2c0d`](ha-gap-matrix.md#delta-at-abf2c0d-5-december-2026). Sections 3 and 4 are
rewritten for today.

**Revision 4** (issue #40, HA-R16 to HA-R19): accepted as a documentation foundation only. Baseline:
`fix/audit-findings` at `156a0be`; PR #32 is accepted for integration, release gates remain (section 1.2). **Revision 3** (HA-R9 to HA-R15).
#37 RR-1 to RR-21 are fixed; RR-22 to RR-27, from the re-review of `edf391a`, are fixed and **awaiting re-review**
(section 1.2).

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
- **#37 is not closed.** RR-22 to RR-27 are fixed at `9b2ea92` and await the reviewer (section 1.2). Until then
  their files (`docstore`, billing, CarTrust, the importer, the catalogue gate) stay reserved for #37.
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
| `spend_guard`, with the balance and purchases in flight read in one statement on its own connection (`docstore.read_together`); in-flight purchases expire, and late completions are re-authorised or held | `62fd02e`, `2955c60`, `7b2e3d0`, `eba1fbf` | HA-04 | One connection per purchase check (RR-22). |
| Push events (opaque payload) and device secret; one binding per device | `c939545`, `8d5e108` | HA-05b | The outbox sends the same payload. |
| CarTrust content refresh only from a verified fetch | `6588832` | HA-05b | The receipt, replay window and dedup are built on it. |
| Importer: locked cut-over, unique rules inside it, rollback with fingerprints, run lock, no rows changed outside the export | `433896f`, `c5733a7`, `33b90e7`, `edf391a`, `fcf83d9` | HA-07 | A **migration** tool (Emergent export to PostgreSQL), not the DR restore path; DR restores native PostgreSQL backups (ADR-HA-5). |
| Catalogue status in the shared marker; catalogue-dependent writes gated | `16dfc40`, `6f8e885` | HA-03 | Readiness reports it as `degraded` (ADR-HA-6). |
| `PUBLIC_PDF_SECRET` required in production; `APP_ENV` validated | `cff44f2`, `5478566` | HA-02 | Removed from HA-02's scope (already done). |

### 1.2 Live blocker register: #37 (HA-R9, HA-R16)

**PR #32 is accepted for integration, not production; release gates remain.** Nothing below is closed until the reviewer closes it; this plan treats none of it as
resolved. Status as of the latest review (6117523568, at `8d3f4eb`/`99607e3`: **remediation accepted for integration**; release gates remain) and the fixes pushed since (head `156a0be`).

| Finding | Reviewer's status | Fix (commit) | Bearing on the HA PRs |
|---|---|---|---|
| RR-22 pool deadlock in the purchase check | Accepted | One statement on the lock's connection (`7b2e3d0`) | HA-04 budget: one connection per purchase |
| RR-23 late completion charged after release | Partial, continued in RR-29 | Re-authorise or hold (`eba1fbf`) | HA-05b's CarTrust receipt and poll build on the held state |
| RR-24 ledger acknowledgment | Partial, continued in RR-30 and RR-33 | Per-finding resolutions (`03f20d7`) | "Invoicing paused" stays `degraded` only once accepted |
| RR-25 import side effects | Accepted | Migrations scoped to imported collections (`fcf83d9`) | DR restores native backups (ADR-HA-5) |
| RR-26 missing catalogue marker fails open | Accepted | Fails closed in production (`8ffdc47`) | Catalogue `degraded` policy depends on it |
| RR-27 reconciliation scale | Improved, continued in RR-31 and RR-34 | Pages, cursor, indexed look-ups (`9b2ea92`, `94184d5`) | HA-05b's leased job renews between months |
| RR-28 wallet recompute nested connection | Accepted | One transaction, transaction lock (`4e66578`) | HA-04: no session locks left on pooled connections in billing |
| RR-29 late settlement race | Accepted | Wallet lock then order row, decided on the current reservation (`c3e8460`) | Lock order wallet → row is a rule for HA-05b's adopters |
| RR-30 ledger resolution integrity | Accepted | Serialised, canonical kind, amount and month (`fe5ad5a`) | — |
| RR-31 full-sweep recovery | Accepted | Last successful full sweep persisted (`871fba2`) | HA-05b's job contract: retry until success |
| RR-32 catalogue status vs gate | Accepted | One rule for both (`292dae1`) | HA-03 readiness reads `picking_blocked` |
| RR-33 evidence override; same-invoice duplicate | Accepted as a manual control pending the owner's finance approvers | Separate finance approval, line-indexed allocations (`a0dd25e`) | — |
| RR-34 orphan dealership; durable register | Partial; edge cases in RR-36 | Existence check, `billing_exceptions` register (`7fea11c`) | PR #38 shows the register |
| RR-35 duplicate finding ids without line index; approval binding | Accepted | Line-indexed finding ids as primary keys; approvals bound to charge and amount, designated finance approvers (`1256e34`) | — |
| RR-36 truncated malformed scan; undated charges | Accepted; residual in RR-37 | No truncation; undated charges registered (`9c04f59`) | — |
| RR-37 (P2) real timestamp validity; closing entries the scan didn't cover | Accepted | Real-timestamp check; entries close only after a direct re-check of the record (`99607e3`) | HA-05b's leased sweep keeps the direct re-check rule |
| RR-38 (P2) finance-approver designation by any admin | Accepted | Configured owners only, never themselves, append-only record (`8d3f4eb`) | The owner must name the owners and approvers before enabling |
| RR-39 (P2, release validation) canonical UTC charge dates | Fixed; awaiting re-review | Only canonical UTC dates invoiced; others registered (`7db7cdc`) | — |
| RR-40 (P2, release validation) owner identity | Fixed; awaiting re-review | Owners by immutable user id (`BILLING_OWNER_USER_IDS`, `156a0be`) | — |

```mermaid
flowchart LR
  PR3[PR 3 tradeapp-import] --> PR32[PR 32 fix/audit-findings at 156a0be, accepted for integration]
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
| `backend/core/config.py` | Append a validated block after the `APP_ENV` check. Every value is optional, and unset keeps today's behaviour. **`DEPLOYMENT_ID`** falls back to a platform id, then `GIT_COMMIT`. **`DEPLOY_REGION`**. **`DATABASE_READER_URL`** is validated as `postgres*://` if set, and unused until HA-04. **`DEPLOYMENT_MODE`** and **`RUN_BACKGROUND_JOBS`** are described below. **`JWT_SECRET_PREVIOUS`** is for verification only (ADR-HA-7). |
| `backend/jobs_guard.py` (new) | Single-instance mode: the background loops run only while this process holds `pg_try_advisory_lock('tradeapp-jobs')` on a dedicated direct connection (`DATABASE_DIRECT_URL`, HA-04). Another process (a rollout overlap or an accidental replica) runs none and reports `jobs: standby`. |
| `scripts/check_deploy.py` (new), CI and the deploy pipeline | Preflight: reads the provider's replica count (`railway.json` / service config) and rejects more than one replica unless `DEPLOYMENT_MODE=multi`. |
| `backend/core/auth.py` | Tokens carry a `kid`. Verification accepts the previous key until its deadline; signing uses only the current key. |
| `backend/server.py`, `backend/governance.py` | Background loops start only when `RUN_BACKGROUND_JOBS` allows. The system-log writer always runs. |
| `backend/push_direct.py` | Accept `FCM_SERVICE_ACCOUNT_JSON` and `APNS_KEY` contents as alternatives to file paths. |
| `backend/.env.example` | The new variables, empty. `test_env_example.py` enforces this. |
| `backend/tests_docstore/test_ha_config.py` (new) | All unset gives today's values. An invalid reader URL raises. Previous-key verification works within the window and fails after it. Jobs are off when switched off. Two processes in single mode: one runs the loops, the other reports standby. `multi` without the lease runtime refuses to start. The preflight rejects two replicas in single mode. |

**Enforcing the replica limit (HA-R6, HA-R13).** Prose alone doesn't stop a second replica, so the limit is enforced
in code and in the pipeline:
- **`DEPLOYMENT_MODE=single`** (the default) keeps today's behaviour, including jobs on by default (brief 4.1). It is
  the only mode in which `RUN_BACKGROUND_JOBS` defaults to on. Jobs run only under the single-instance guard above,
  so a rollout overlap or an accidental replica can't run them twice; two instances in single mode raise an alert.
- **`DEPLOYMENT_MODE=multi`** refuses to start unless the HA-05a lease runtime is enabled (`HA_JOBS_ENABLED=true`)
  and HA-03 readiness is deployed. Every job then runs under a database lease with fencing.
- **The deploy preflight** rejects more than one replica in single mode, in CI and before every deploy.
- The guard's session lock needs a direct (unpooled) connection, so single mode with jobs on requires
  `DATABASE_DIRECT_URL` once a transaction-mode pooler is in use (HA-04).

### HA-03: health, readiness, draining and structured observability

**Gate:** no secret or topology leakage; bounded probes.

| File | Change |
|---|---|
| `backend/routes/health.py` (new) | `GET /api/health/live`, `/api/health/ready` and `/api/admin/health`, as in ADR-HA-6. Readiness checks: start-up finished; **write authority** (a rolled-back write probe, and the session and role not read-only); the writer epoch unchanged; the schema version and required indexes valid; not draining. Bounded and cached, as ADR-HA-6 sets out. The degraded list names: catalogue unverified (`catalogue_status()`), invoicing paused (`invoice_ledger.billing_paused()`), integrations switched off. |
| `backend/server.py` | Include the router. Set `app.state.started` at the end of `seed_data`. On SIGTERM: set draining, wait the grace period, then stop, and release job leases. |
| `backend/governance.py` | Optional JSON log formatter (`LOG_FORMAT=json`) with `request_id`, `deployment_id`, `region` and `level`, using the existing redaction. |
| `backend/llm_compat.py`, `backend/core/storage.py` | Explicit client timeouts. |
| `backend/tests_docstore/test_health.py` (new) | `live` is 200 with the database down. `ready` returns 503 within the bound when the database is unreachable, **with a role that can only read**, **with `default_transaction_read_only` on**, after the writer epoch changes, with an invalid required index, with a schema version mismatch, and while draining; each of these is a separate test that must fail readiness. Bodies contain no host, URL, version or error text. `admin/health` is admin-only. |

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
| `docs/deploy/connection-budget.md` (new) | `DB_POOL_SIZE` × instances × providers must stay under the plan's limit. A purchase check uses one connection (RR-22), plus one direct connection per instance for the jobs guard. |
| `backend/tests_docstore/test_docstore_routing.py` (new) | The reader refuses writes. With no reader URL, it uses the writer. Acquire times out on an exhausted pool. The statement timeout fires. Two concurrent `seed_data` runs both succeed. The pool recovers after `pg_terminate_backend`. |

**[CLIENT]** Neon pooler mode and connection limits.

### HA-05a: leases, outbox, idempotency and the shared Kredo token

**Gate:** schema work only after explicit approval. New collections are created only when `HA_JOBS_ENABLED=true`.

| File | Change |
|---|---|
| `backend/jobs.py` (new) | Leases timed by `clock_timestamp()` after the lease row is locked, acquired and renewed by single conditional statements, with a monotonic fencing token and a final expiry check before every commit (ADR-HA-3). The run wrapper provides attempts, timeout, dead letter, run id and checkpoint. |
| `backend/outbox.py` (new) | `enqueue()` inside the business transaction, and a leased consumer. Attempt states are `pending`, `sending`, `sent`, `ambiguous` and `failed`, resolved per vendor (ADR-HA-3, 5a). Provider message ids are stored. |
| `backend/idempotency.py` (new) | Generalises `_prior_by_key` (tenant- and operation-scoped key, fingerprint, conflict, stored outcome). Payments and refunds move onto it unchanged. |
| `backend/services/kredo_client.py` | The token moves to a `vendor_tokens` document, refreshed under a lease, so only one instance re-authenticates. |
| tests (new) | Run as **separate OS processes** against one database. Two lease holders: one runs. A paused holder's commit is rejected after expiry. **A transaction stalled past the TTL is rejected at its final check. A worker waiting on a row lock across expiry is rejected.** A process killed after recording `sending` leaves an attempt the next holder marks `ambiguous`. Ambiguous attempts are resolved by the vendor rule, with no double charge. Two Kredo clients produce one authentication. |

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
| `docs/runbooks/*.md` (new) | Failover and failback (ADR-HA-1 procedure with external fencing), backup and restore (native PostgreSQL backups restored independently, ADR-HA-5), incident response (including immediate key revocation), and object-storage recovery. See [ha-slo-and-operations.md](ha-slo-and-operations.md). |
| `docs/architecture/ha-acceptance.md` (new) | The brief section 7 checklist with evidence, and the release-blocker register. |

---

## 3. Decisions and client inputs needed (refreshed 5 December 2026)

**Decisions that can be accepted now** (the owner, as the non-author reviewer for scope):

| Decision | Why now | What accepting it commits to |
|---|---|---|
| ADR-HA-6 health checks | Built for one server (`/live`, `/ready`, draining) | The writer epoch and schema manifest (#112) before a second server |
| ADR-HA-3 jobs and queues | The outbox already follows it | A lease row per background job before a second server (gap row 33), job health stored per instance (row 34) |
| ADR-HA-5 expand/contract | Every change so far fits it | Unique indexes under the start-up lock; a migration ledger before the first contract step |

**Decisions that still wait on an input:**

| Topic | Question | Blocks |
|---|---|---|
| Data residency | South African users, EU hosting planned: the lawful basis for cross-border transfer, and whether the primary or a DR copy must be in South Africa | ADR-HA-1, region choice |
| Recovery point | With billing gone: how much of covers, submissions and the audit trail may be lost in a disaster (minutes, or none acknowledged)? | ADR-HA-1, ADR-HA-5's DR topology, #277 |
| Hosting | Confirm where production runs (Neon for the database and Railway for the backend were planned; #325 assumes Railway's PostgreSQL). Then: pooler mode and whether `DATABASE_URL` is pooled, connection limit, read replicas, point-in-time recovery window, replicas and health checks on the backend host | ADR-HA-1, ADR-HA-4, gap rows 4 and 37 |
| Standby provider and routing | Which provider; DNS or traffic manager; TLS on the shared hostname | ADR-HA-4, ADR-HA-7 |
| Kredo | Token policy (one active token?), webhook retry policy and timestamp window, callback IP ranges, whether order creation is idempotent | Gap rows 1, 10, 11 |
| Monitoring and on-call | An independent provider, alert routing, named people | HA-03 |
| Secrets | Custody and rotation per provider | ADR-HA-7 |
| New tables | Approval of `job_leases`, `vendor_tokens` and `schema_migrations` (the e-mail outbox already exists) | HA-05a, HA-06 |

Removed with billing: the RPO for payments and the wallet, the late-report liability policy, and the readiness
policy for paused invoicing.

## 4. Release gate for more than one backend replica (refreshed 5 December 2026)

Production runs **one** backend replica until **all** of the following are merged, deployed and tested together.
There is no partial gate.

1. **One server does each job** (gap row 33): a database lease per background job, renewed while it runs, so a
   second server waits instead of repeating the work.
2. **Shared state that is per process today is shared or keyed:** the Kredo token (row 1), the vehicle picker cache
   (row 15), job health (row 34).
3. **Start-up is safe behind the pooler** (row 4): the start-up lock and index builds on a direct connection, unique
   indexes under the lock (row 7).
4. **The connection budget fits** (rows 5 and 37): servers × `DB_POOL_SIZE` plus the operations store under the
   provider's limit, written down per plan.
5. **Readiness proves write authority after a failover** (row 6, #112), and logs carry the instance (rows 18, 20).
6. **Two-server tests and drills** (row 25, HA-07): two processes against one database, a job lease taken over after
   a crash, a rolling deploy with both versions running.
7. **Provider features validated on the actual plan** (HA-R19): the pooler mode, connection limit and lock
   behaviour of the real database, not only a local PostgreSQL.

**Enforced, not just written down:** until all of the above, the deploy configuration keeps one replica, and HA-02's
single-instance switch (not built yet) must stop a rollout overlap from running jobs on two servers at once.

The same gate applies to a second region and to the standby provider. Each of those also needs the ADR-HA-1 failover
procedure rehearsed **and the HA-06 portability gate passed** on the exact image digest to be deployed there.
