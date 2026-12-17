# HA architecture decisions (ADRs)

All decisions are **Proposed**. They become Accepted only after review by a non-author and, where marked, a client
decision. They describe target behaviour; nothing here is implemented in HA-01. Evidence is in
[ha-inventory.md](ha-inventory.md) (snapshot at `cad8db6`) and the delta in [ha-gap-matrix.md](ha-gap-matrix.md)
(at `edf391a`, with RR-22 to RR-27 fixed at `9b2ea92` and awaiting re-review).

**Revision 6** (8 December 2026, against `main` at `a8eabe7`): short "Update at `a8eabe7`" notes where the
5 December context is out of date (ADR-HA-1, -3, -6 and -7). Every decision is still **Proposed**; none is accepted
without the owner. The owner's design principle of 8 December (fast, efficient and cost-effective, in balance: speed
first, never eating the profit) applies to each: the running cost of a topology is weighed with its speed and
availability ([ha-plan.md](ha-plan.md)).

**Revision 5** (historical: 5 December 2026, against `main` at `abf2c0d`): the context of each decision is brought up to date
below ("Update at `abf2c0d`"). The decisions themselves are unchanged and still **Proposed**. What has changed most:
billing is gone (3 December), so no decision depends on payments, invoices or the wallet any more; readiness and a
container build exist; e-mail has a leased outbox. [ha-plan.md](ha-plan.md) section 3 lists which decisions can now
be accepted and what each still waits on.

**Revision 4** (issue #40, HA-R17 to HA-R19): ADR-HA-6, the writer epoch is defence in depth, not fencing;
ADR-HA-1's external fencing is mandatory.

**Revision 3** (re-review of PR #39, issue #40):
- ADR-HA-3: `clock_timestamp()` after the lock, single-statement acquire and renew, a final check before commit,
  crash recovery by the next holder (HA-R10); per-vendor retry budgets and no claimed Kredo create idempotency (HA-R11).
- ADR-HA-5: a DR topology conditional on the provider, logical-replication limits, native backups for restore (HA-R14).
- ADR-HA-6: readiness proves write authority, the writer epoch and the schema (HA-R12).

**Revision 2** (review of PR #39, issue #40):
- ADR-HA-1: failover and replication feasibility (HA-R4).
- ADR-HA-3: fencing and external effects (HA-R3).
- ADR-HA-6: the readiness policy (HA-R5).
- ADR-HA-7 (new): security and portability (HA-R7).

---

## ADR-HA-1: Single-writer topology

**Status:** Proposed

**Update at `abf2c0d`.** Billing (the wallet, invoices, payments) is gone, so the financial driver in the context below
no longer applies. Correctness still rests on one writer: unique indexes, row and advisory locks, multi-collection
transactions, and compare-and-set changes on covers (`core/cover_expiry.py`) and CarTrust. The audit trail's seals
(#303) add one more reason: the chain assumes one writer's commit order. The decision stands; the recovery point
for covers, submissions and the audit trail is the client input it still needs.

**Update at `a8eabe7` (8 December).** Covers no longer expire (#454), so `core/cover_expiry.py` is gone. CarTrust
callbacks are now claimed per delivery under a lease (#459). The audit seals (#303) are still in review, not built.
The decision stands and stays **Proposed**.

**Context**
- TradeAPP stores everything in one PostgreSQL database through `docstore` (`backend/core/db.py:6-7`,
  `backend/docstore/__init__.py:9-13`).
- Correctness depends on PostgreSQL features that only a single authoritative writer gives:
  - unique indexes (`backend/unique_indexes.py`);
  - row locks and advisory locks (`backend/docstore/__init__.py:123-129,609-616`);
  - multi-collection transactions (`:112-155`);
  - compare-and-set state changes, for example on payments (`backend/routes/billing.py:584-589`) and CarTrust
    (`backend/routes/cartrust.py:397-398`).
- The domain is financially consequential: the wallet, invoices, payments and per-submission fees (R50 incl. VAT).
- Hosting is decided but not provisioned: Neon PostgreSQL, Railway backend, Vercel web, all in the EU.

**Decision**
1. One authoritative PostgreSQL writer. Every backend instance, in every region and on every provider, connects to
   that one writer endpoint.
2. No multi-primary, no active-active writes, and no application-level sharding.
3. Replicas (when provisioned) are for disaster recovery and for opt-in, stale-tolerant reads only (ADR-HA-2).
4. Promoting a replica is a manual, fenced operation:
   - stop and fence the old writer;
   - verify the replication position;
   - switch the writer endpoint;
   - validate integrity;
   - reopen writes.

   It is never triggered by a failing health probe (brief 3, 8.6).
5. Backend instances are stateless with respect to correctness. Any state that must be shared moves to the writer:
   the Kredo token, job leases, cache invalidation (see the gap matrix, rows 1, 2 and 15).

6. **What the provider actually offers decides the DR design (HA-R4).** Three different things must not be
   confused, and none of them is assumed until verified against the Neon plan in use **[CLIENT]**:
   - **Managed availability of the writer.** Neon separates compute from replicated storage; a failed compute is
     restarted by Neon. This is provider-run, not a customer-controlled failover, and it protects against compute loss,
     not region or provider loss.
   - **Read replicas.** In Neon these are additional read-only computes on the *same* storage. They add read capacity;
     they are **not** an independent copy, so they are not disaster recovery.
   - **Independent DR copy.** Protection against loss of the region, the storage layer or the provider account needs a
     copy outside it: scheduled `pg_dump` to independent encrypted storage, and/or logical replication to a database on
     another provider. Restores from it are drilled.
   No customer-controlled physical promotion and no synchronous standby are assumed. If the Client requires zero loss
   of acknowledged payments (RPO 0), that requirement is raised with the provider before any design depends on it.
7. **Failover, when there is a standby to fail over to, is an operator procedure with fencing enforced outside the
   app:**
   1. Stop writes on the old writer. Rotate its credentials and remove it from the network or allow-list, so a stale
      instance cannot reconnect. Terminate its sessions.
   2. Confirm the standby has applied everything the old writer acknowledged: compare the replication position (LSN)
      where the mechanism exposes it, and reconcile otherwise.
   3. Switch the single writer endpoint, rotating the credentials the instances use.
   4. Run the integrity checks: required unique rules, the invoice ledger (no charge on two invoices), wallet totals
      against the ledger, payments against invoices.
   5. Reopen writes.
   6. **Failback** is the same procedure in reverse, after resynchronising.

   Financial transactions acknowledged on the old writer and missing from the new one are reconciled from the outbox,
   the provider receipts and the bank, never guessed.
8. **RPO and RTO stay provisional** until measured in drills ([ha-slo-and-operations.md](ha-slo-and-operations.md)).

**Consequences**
- Writes are bounded by one primary's capacity and by its region's latency. A second application region adds
  cross-region round trips to every write. Measure them before enabling it (brief 8.1).
- Database failover time is the provider's failover time plus the time to switch the endpoint. The application must
  rebuild its pool on a new endpoint (HA-04).
- RPO depends on the replication mode. Asynchronous replication can lose acknowledged writes, including payments.
  **Client decision required:** is zero acknowledged loss required for financial records? If so, a synchronous
  standby is needed, at a latency and availability cost (brief 9).

---

## ADR-HA-2: Consistency model

**Status:** Proposed

**Update at `abf2c0d`.** Billing's derived balances are gone. Still writing on read: `docstore`'s first-touch DDL and
the Deal Outcomes sweep (`core/deals.py`). Nothing reads from a replica yet, so the decision stands as written.

**Context**
- Today every query goes to the one `DATABASE_URL`.
- Several "reads" write:
  - `docstore` runs `CREATE TABLE`/`CREATE INDEX IF NOT EXISTS` on first touch, and a TTL `DELETE` purge
    (`backend/docstore/__init__.py:259-289`);
  - the Deal Outcomes GET endpoints run an `update_many` sweep (`backend/core/deals.py:66-135`, called from
    `backend/routes/stats.py:120,209,325`).
- Authorisation re-reads the user on every request (`backend/core/auth.py:66-70`).
- Balances are derived on read and cached on the dealership row (`backend/routes/billing.py:168-229`).

**Decision**
1. **Writer by default.** Every query uses the writer unless the call site explicitly opts in to the reader. This
   covers all writes, all authorisation and permission checks, balances, idempotency look-ups, and any
   read-after-write flow.
2. **Stale-tolerant reads are opt-in only.** There is one explicit API (for example `db.reader`, or
   `docstore.reading(stale_ok=True)`). A call site uses it only when it can tolerate replication lag; candidates are
   admin reports and the public catalogue picker. Arbitrary queries are never routed automatically.
3. **No write ever falls back to a reader.**
   - The reader handle refuses writes in code: it raises before any SQL is sent.
   - It skips `docstore`'s DDL-on-first-touch and the TTL purge.
   - It uses `default_transaction_read_only`.
4. Until a replica is provisioned and its lag is monitored, the reader handle points at the writer. Behaviour is then
   identical to today (brief 4.2).
5. Code paths that write on GET (the deal-expiry sweep) stay on the writer. They are not candidates for the reader.

**Consequences**
- HA-04 adds the contract without changing any query's destination.
- Turning the reader on later is a per-call-site change, each one reviewable.
- A replica cannot serve the app until the DDL and purge side effects are separated from reads (gap matrix, row 8).

---

## ADR-HA-3: Jobs and queue semantics

**Status:** Proposed

**Update at `abf2c0d`.** The billing scheduler and invoice e-mails are gone. E-mail now goes through a durable outbox
with a claim lease (`core/notify_outbox.py`), which is this decision's outbox pattern in practice. Still open: every
loop runs on every server with no job lease (gap row 33), job health is per process (row 34), and push is sent
in-line (row 14). The decision stands; its first adoption should be a lease row per job.

**Update at `a8eabe7` (8 December).** The first lease with fencing is in the code: the CarTrust seal migration (#472,
`services/cartrust_store.py`) claims and renews a lease fenced on its owner and generation. It covers that migration
only. The market listings re-check (#345) is a new loop on every server. Still **Proposed**.

**Context**
- Every instance runs every background loop:
  - the billing scheduler and the invoice e-mail retries (`backend/routes/billing.py:1455-1490,883-893`);
  - trash retention (`backend/trash.py:121-131`);
  - the system-log prune (`backend/governance.py:269-277`).
- Duplicate invoices are prevented only by a unique index, after a reference number has been consumed
  (`backend/routes/billing.py:921,941-943`). Failed invoice e-mails are re-sent by every instance.
- Push and e-mail are sent in-line, with no outbox (`backend/core/notifications.py:10-17`).
- There is no Redis and no queue service. The only durable store is PostgreSQL.
- The code already has a durable lease pattern: a compare-and-set on a row with an expiry
  (`backend/routes/rewards.py:170-183`, `backend/routes/cartrust.py:82-99`).

**Decision**
1. **The queue is PostgreSQL.** There is no new infrastructure: jobs, leases and the outbox are `docstore`
   collections on the writer. Add a managed queue only if throughput needs it.
2. **Delivery is at least once.** There is no claim of exactly-once delivery across external systems (Postmark, FCM and
   APNs, Kredo).
3. **Consumers are idempotent.** Each effect carries a stable operation id, deduplicated by a unique index or a
   compare-and-set at the consumer. Examples:
   - an invoice e-mail id is `invoice_id` + the kind of message;
   - a push event id is `event_id` + the device.
4. **Durable leases with fencing, timed by the database's wall clock (HA-R3, HA-R10).** A scheduled job runs only
   while it holds a lease row `{_id: job_name, owner, token, expires_at}`.
   - **Which clock.** PostgreSQL's `now()` is the time the *transaction* started, so a worker that waited on a lock
     or paused would compare a stale time. Every lease decision uses **`clock_timestamp()`**, evaluated **after** the
     lease row is locked. No instance clock is ever used.
   - **Acquire** is one conditional statement: `UPDATE job_leases SET owner = $me, token = token + 1, expires_at =
     clock_timestamp() + $ttl WHERE _id = $job AND (owner IS NULL OR expires_at < clock_timestamp()) RETURNING
     token` (with an insert for the first acquire). The token only ever increases: it is the fencing token.
   - **Renew** is one conditional statement: `... SET expires_at = clock_timestamp() + $ttl WHERE _id = $job AND
     owner = $me AND token = $my_token AND expires_at > clock_timestamp()`. If it matches nothing, the lease is lost
     and the worker stops at once; it does not "finish the batch".
   - **Short, bounded transactions.** Each unit of work (one dealership, one month, one outbox row) is its own
     transaction with `lock_timeout` and `statement_timeout` well under the TTL (at most a third). The worker renews
     between units and never holds a transaction across a vendor call.
5. **Fencing at the write boundary.** A job's effects are written inside `docstore.transaction()`. As the **last**
   statement before `COMMIT`, the transaction locks the lease row (`SELECT ... FOR UPDATE`) and checks `owner = $me
   AND token = $my_token AND expires_at > clock_timestamp() + $commit_margin`. If not, it aborts. Because the check runs
   after any lock wait and at the end of the work, a worker that stalled, waited on a row lock across expiry, was
   partitioned or belongs to an old deployment cannot commit, whatever its in-memory state. A newer holder's token is
   always higher, so effects can also record the token that wrote them.
5b. **A crashed worker can't mark itself.** Before calling a provider, the worker commits the attempt as `sending`
   (with its token and the operation id). If it dies, the row stays `sending`. The **next lease holder** moves every
   `sending` attempt older than the attempt timeout to `ambiguous` and resolves it by the vendor rule below. The dead
   worker is never relied on to record anything.
5a. **External effects are not fenced by the database, so each vendor gets an explicit rule.** An effect sent to a
   provider can be accepted there while our acknowledgement is lost, for example in a crash between the provider's
   200 and our commit. That attempt is recorded as `ambiguous`, never as `sent` or `failed`, and resolved per vendor:

   | Vendor | Provider-side idempotency | Retry budget | Ambiguous attempt resolved by | Duplicate risk accepted |
   |---|---|---|---|---|
   | Postmark (e-mail) | None: Postmark takes no idempotency key | The notification layer's attempts | A queued message whose outcome is unknown is held `uncertain` for an admin, never re-sent automatically. The older outbox's email retries only a known non-submission; a refusal, an unknown outcome, the worker deadline or an unexpected error after the provider call starts holds the row as failed (`notify_outbox.may_have_sent`). An email sent at once returns false and its caller decides | None from a retry. A worker that dies mid-send can still repeat an older-outbox email when its lease runs out |
   | Owner's mail server (SMTP, notification layer, #866) | None: SMTP has no idempotency key | Transient failures before `DATA`'s `354` reply only; configuration failures suspend the provider instead | After `354` with no final reply: held `uncertain`, an admin settles it from the server's log by `Message-ID` | None automatically: an uncertain email is never resent |
   | FCM / APNs (push) | None usable for dedup | 3 attempts | Re-send within the budget, then dead-letter | Up to 2 duplicate notifications. Harmless: the payload is an opaque event id (RR-7) |
   | Kredo / CarTrust orders | **Not established.** `client_guid` identifies our order on the callback; nothing shows Kredo de-duplicates order *creation* by it | **1: an order create is never retried automatically** | Poll the order status by `client_guid`; if still unknown, manual reconciliation with Kredo (shown on the operations page) | Until Kredo confirms an idempotent create: a second order may be placed **only by a person**, and TradeAPP pays the vendor for it. The dealer is charged once at most: only on the callback for the matched order, and a late one is re-authorised or held (RR-23) |
   | Other report vendors (BimmerVIN, MBTools, Outvin, JLR) | None | 1 (the dealer retries) | Treat as failed and uncharged after the in-flight limit (RR-16); a completion after release is refused (RR-23); log for reconciliation | The vendor may have charged TradeAPP; the dealer is never charged for it |

   "One send, never two" is claimed only where the provider honours an idempotency key, and only within that key's
   lifetime. Elsewhere the claim is bounded by the retry budget: **at most budget − 1 duplicates of a message, and
   never a lost charge or a double charge to the dealer.** Every attempt beyond the budget, every ambiguous attempt
   past its key's lifetime, and every held late report goes to a manual reconciliation queue, shown on the operations
   page and owned by the finance owner **[CLIENT]**.
6. **The job contract:**
   - a stable job id;
   - an attempt counter and bounded retries with back-off;
   - a per-run timeout;
   - a dead-letter state (`failed` plus the last error, shown in the admin system log);
   - the correlation id (`governance` request id, or a job run id);
   - a checkpoint for batch jobs: the last dealership processed.
7. **Outbox.** A business write that has an external side effect also inserts an outbox row in the same
   `docstore.transaction()`. A leased consumer sends it and marks it sent. Provider message ids are stored for
   reconciliation.
8. **Migration of existing schedulers.** The existing loops keep running until the replacement is tested. Both
   schedulers are never enabled without coordinated deduplication (brief 4.4). The interim control is HA-02's
   single-instance guard (`DEPLOYMENT_MODE=single`): the loops run only while one process holds a session lock on a
   direct connection, and the deploy preflight rejects a second replica (HA-R13).

**Consequences**
- New collections (`job_leases`, `outbox`) are schema changes. They are designed and tested in HA-05 and created only
  after explicit approval (brief 4.2, 6).
- The billing job is re-implemented only after #37 RR-1 and RR-2 have settled its logic. HA-05 must wrap their fix,
  not compete with it.
- Lease expiry must exceed the longest batch step, or the job must renew between dealerships.
- Tests (HA-05a, HA-07) run the workers as **separate OS processes** against one database:
  - two holders: one runs;
  - a paused holder: its commit is rejected after expiry;
  - a transaction stalled past the TTL, and a worker waiting on a row lock across expiry: both rejected at the final
    check;
  - a process killed after recording `sending`: the next holder marks the attempt `ambiguous`;
  - a crash between the provider accepting a send and our commit: the attempt is recorded as `ambiguous` and resolved
    by the rule above.

---

## ADR-HA-4: Provider portability

**Status:** Proposed

**Update at `abf2c0d`.** A container image is built and checked in CI (`backend/Dockerfile`, `container.yml`), with
Chromium installed at build time. Cloudinary is gone; files live in PostgreSQL until private R2 (SEC-04). The web
bundle still bakes the API URL. The decision stands.

**Context**
- The backend is a Python ASGI app with:
  - long-lived background tasks (`backend/server.py:307-347`);
  - per-event-loop connection pools (`backend/docstore/__init__.py:54-75`);
  - Playwright Chromium, installed at runtime (`backend/services/playwright_bootstrap.py:110-146`);
  - requests that can take 60 to 90 s (`backend/services/kredo_client.py:83`, `backend/services/landrover_osh.py:291`).
- The web app is a static Expo export with the API URL baked in at build time (`scripts/dev.mjs:92-110`).
- Native apps also use `EXPO_PUBLIC_BACKEND_URL`.
- There are no provider-specific SDKs in business logic. (Cloudinary, once called directly in `cartrust.py`, was
  removed on 2 December 2026. Files are kept in PostgreSQL for development; private Cloudflare R2 comes with SEC-04.)

**Decision**
1. **The backend runs as a container on a long-running platform:** Railway as primary, with a standby provider to be
   chosen by the Client. It does **not** run on Vercel serverless functions: background loops, Chromium and
   long-request limits make that unsuitable. The brief's "Vercel multi-region" layer maps, for this stack, to the
   **static web app** on Vercel. Regional application instances means regional backend containers.
2. **One public API hostname** (for example `api.tradeapp.co.za`), routed by DNS or traffic management to the active
   provider. The bundles and apps never encode a provider-specific URL.
3. **Adapters exist only at boundaries that already exist:**
   - storage: `backend/core/storage.py`;
   - e-mail: `backend/email_direct.py`;
   - push: `backend/push_direct.py`;
   - scheduling: ADR-HA-3, which is PostgreSQL and therefore portable;
   - telemetry: structured logs on stdout.

   There is no new abstraction for a single implementation. `core/storage.py` (store_image, store_photos,
   store_pdf) is the only file seam; R2 replaces its bodies.
4. Every secret is an environment variable, and file-based keys can also be given as contents (`push_direct.py`,
   gap matrix row 19). Every provider gets the same names.
5. One build per commit SHA. Both providers deploy the same approved revision (brief 4.8).

**Consequences**
- HA-06 adds a Dockerfile, with the Python version pinned and Chromium baked in, plus a manual-dispatch CI job that
  builds it. There are no live resources.
- DNS and routing failover is a Client infrastructure phase (brief 8.5).
- Cookies are not used for auth (a bearer token in a header, `backend/core/auth.py:75-78`), so moving between
  providers on the same hostname does not lose sessions.

---

## ADR-HA-5: Migration compatibility (expand/contract)

**Status:** Proposed

**Update at `abf2c0d`.** Unchanged in substance: required unique indexes are still built before the start-up lock, and
the `migrations` collection holds one-off markers, not a ledger. Every change since has stayed additive. The open
audit PRs add columns at table preparation under a short lock timeout (#309: the `txid` column), which fits this
decision's "expand" step.

**Context**
- Schema changes are applied by every application start:
  - `docstore` creates tables on first touch (`backend/docstore/__init__.py:259-273`);
  - required unique indexes are built non-concurrently, outside the start-up lock, together with a data back-fill and
    an index drop (`backend/unique_indexes.py:45-59`, `backend/server.py:325-331`);
  - query indexes are built concurrently under a try-lock (`backend/query_indexes.py:63-103`);
  - data migrations run under the session lock `tradeapp-startup` (`backend/server.py:353-359`,
    `backend/core/startup.py:49-180`).
- There is no migration ledger.
- Every change so far is additive and idempotent, which is why rolling restarts have been safe.
- `seq bigserial` is per-table (`backend/docstore/__init__.py:268`). Logical replication does not carry sequence
  state.

**Decision**
1. **Additive, idempotent DDL may stay at start-up:** new collections, `IF NOT EXISTS` indexes, and concurrent query
   indexes. Each instance must tolerate the DDL racing with itself, so the unique-index build moves under the start-up
   lock (HA-04).
2. **Everything else is a one-off migration job:**
   - back-fills, `drop_index`, renames and type changes;
   - run by an operator command, not on start-up;
   - under `pg_advisory_lock('tradeapp-migrate')` on a direct (unpooled) connection;
   - recorded in a `schema_migrations` ledger (id, checksum, applied_at, applied_by).
3. **Expand/contract, as separate releases:**
   1. Expand: add the new field or index, compatible with the old code.
   2. Deploy code that reads both and writes both.
   3. Back-fill with checkpoints.
   4. Verify.
   5. Contract (remove the old one), after separate approval.

   During a rolling deploy, the old and new application versions must both work against the schema.
4. Existing start-up steps are not moved while #37 is changing `backend/core/startup.py`. The move is planned in
   HA-04/HA-06 and sequenced after #32 merges (see [ha-plan.md](ha-plan.md)).
5. **The DR topology depends on what the provider offers (HA-R14), consistent with ADR-HA-1:**
   - **If the provider offers a cross-region physical replica:** use it; it carries DDL and sequences.
   - **Otherwise, logical replication to another provider or region**, with its limits handled explicitly:
     - DDL is not replicated: every migration is applied to both sides, in the same order, and the migration ledger's
       checksums are compared before promotion;
     - sequences are not replicated: every `seq` sequence is set to at least the source's value (plus a margin) before
       promotion;
     - a replication slot retains WAL on the primary while the subscriber lags or is down: slot lag and disk are
       monitored, and an abandoned slot is dropped;
     - changes apply in commit order, so the copy is consistent per transaction but behind by the lag; promotion waits
       for the last acknowledged position or accepts the measured loss (RPO);
     - failback needs replication set up again in the other direction, from a fresh copy.
   - **In every case, independent native backups:** `pg_dump -Fc` (or the provider's export) to separate encrypted
     storage, restored with `pg_restore` into a fresh database in drills. **The Mongo-export importer is a migration
     tool, not the DR restore path.**

**Consequences**
- The `dealer_invoices` back-fill and `drop_index("uniq_invoice_period")` (`backend/unique_indexes.py:49-50`) become
  the first ledger entries.
- No production schema change is made in HA-01 to HA-07 without owner approval (brief 4.2).

---

## ADR-HA-6: Health-check design

**Status:** Proposed

**Update at `abf2c0d`.** Largely built by the operations foundation: `/api/operations/live`, and `/ready` that checks
start-up finished, not draining, the database writable by a guarded write, and the schema present
(`core/ops_readiness.py`). Not built: the writer epoch and the schema manifest (#112), and #347 (public `/ready`
bursts). The billing pause in this decision's table no longer exists. **Ready to accept** for one server.

**Update at `a8eabe7` (8 December).** #347 is fixed: concurrent `/ready` calls share one database check per process,
reused for 2 s. The writer epoch and the schema manifest (#112) are still not built. Still **Proposed** until the owner
accepts it.

**Context**
- There is no liveness or readiness endpoint today. `GET /api/` is static (`backend/routes/app_info.py:12-16`).
- Start-up refuses to complete without the required unique indexes (`backend/server.py:325-331`).
- RR-9 (commit `7c53eb4`) first added a process-local state. **At `edf391a` it is the shared database marker,
  read by `core.startup.catalogue_status()`** (`16dfc40`). Catalogue-dependent writes are gated while it is unverified
  (`require_verified_catalogue`, `6f8e885`).
- Invoicing can be paused by an unreconciled ledger (`BillingPaused`, `68e9ecb`).

**Decision**

| Endpoint | Auth | Checks | Response |
|---|---|---|---|
| `GET /api/health/live` | none | none (no I/O) | `200 {"status":"ok"}` |
| `GET /api/health/ready` | none | 1. start-up finished in this process; 2. **write authority**, not just a writer endpoint (HA-R12): `pg_is_in_recovery()`, `transaction_read_only` and `default_transaction_read_only` all false, **and** a write probe inside a transaction that is rolled back (an `UPDATE` of this instance's heartbeat row), which fails on a read-only role or session and on a logical standby's read-only tables; 3. **the writer epoch** in the database equals the one this process started with (the failover runbook increments it, so instances still pointed at an old writer go unready); 4. **schema**: the migration ledger's version and checksum match the build's, and every required unique index is valid (`pg_index.indisvalid`), not merely the start-up flag; 5. not draining. Bounded: pool-acquire timeout, ~1 s statement timeout, 2 s overall; the database checks are cached for at most 5 s so probes add little load | `200 {"status":"ready"}`, or `503 {"status":"unavailable"}`. A `degraded` list of names only (no hosts, versions or errors) for non-gating issues |
| `GET /api/admin/health` | `require_admin` | the above, plus pool usage, background-job leases, catalogue state (read from the `catalogue_versions` marker, not the process dict), integration on/off, deployment id and region | full detail, operator only |

1. Readiness gates only on what makes **this instance** unable to serve safely: still starting, or the writer is
   unreachable or the pool is exhausted.
2. Shared-state findings such as an unverified catalogue are reported as `degraded` and alerted. They do not fail
   readiness, because failing readiness on shared state takes every instance out at once, which is a cascading
   failure (brief 4.5). This is acceptable **only because** the affected writes fail safely on their own: picked-vehicle
   submissions are refused while the catalogue is unverified (RR-20), **and in production also when the marker is
   missing or unknown (RR-26)**; invoicing refuses while the ledger is unreconciled (RR-18), **and the pause lifts only
   after every finding is resolved and re-verified against the records (RR-24)**. RR-24 and RR-26 await re-review; until
   the reviewer accepts them this policy stays proposed. Both states are read from the shared database marker, not a
   process flag. A new shared-state condition joins `degraded` only with the same property.
2b. **The writer epoch is defence in depth, not fencing (HA-R17).** An isolated old writer reads its *own* epoch,
   which still matches, so a database-local check can never prove it has lost authority. Fencing is external and
   mandatory (ADR-HA-1): revoke its credentials, cut its network path, terminate its sessions, before promotion.
   A writable logical standby must not pass readiness just because its local epoch matches: until it is promoted,
   its application role is read-only (or not granted at all), so the write probe fails; and instances reach a writer
   only through the single routing setting the failover runbook changes. Writer authority is enforced by those
   controls, independently of anything the application checks.
2a. **Draining.** On shutdown (SIGTERM), readiness turns 503 at once. The process keeps serving in-flight requests
   for a grace period at least as long as the router's probe interval plus its timeout, then stops. Background jobs
   stop taking new work and release their leases. The traffic manager must treat 503 on `ready` as "send no new
   requests", not "the server is dead": liveness stays 200 while draining.
3. Optional integrations (OpenAI, Gemini, Postmark, Kredo, push) are never readiness dependencies.
4. Probes are bounded: no fan-out and a fixed timeout. Public responses contain no hostnames, connection strings,
   versions or error text.
5. The platform liveness probe uses `/api/health/live`; the load balancer and deploy gate use `/api/health/ready`.
   Never promote a database because a probe fails (ADR-HA-1).
6. **Stale metrics are shown as stale.** The admin and operations views (PR #38) show each value with its age, and
   "unknown" when it is older than its freshness limit. An old "healthy" is never displayed as current.

**Consequences**
- HA-03 adds one route module and one start-up flag, which avoids the #37 files.
- The catalogue state must be read from the database so that every instance agrees.

---

## ADR-HA-7: Security and portability across providers

**Status:** Proposed (review of PR #39, HA-R7)

**Update at `abf2c0d`.** Sessions can now be ended (a password fingerprint and a session generation in each token,
`sessions_valid_from`). Still one HS256 secret with no `kid`, and the push keys are file paths. A container image
exists. The decision stands.

**Update at `a8eabe7` (8 December).** Key rotation is built (SEC-05, `core/jwt_keys.py`): every token names its key
(`kid`), and `JWT_PREVIOUS_SECRETS` keeps old keys valid until their tokens expire. The push keys are still file paths.
The backend trusts a forwarded visitor address only when it comes with a valid origin credential
(`core/origin_guard.py`); the edge's dated 4 December configuration is in #278 (in review). Still **Proposed**.

**Context**
- The caller's IP feeds rate limits, the partner allow-list and the audit trail. It is taken from our nearest trusted
  proxy's `X-Forwarded-For` entry (`TRUSTED_PROXY_HOPS`, `backend/governance.py: client_ip`).
- Sessions are HS256 JWTs with one secret and no `kid`.
- Secrets are environment variables, and two push keys are file paths.
- There is no container image yet. CI builds and tests from source.

**Decision**
1. **Trusted proxy boundaries.**
   - Each provider documents its proxy chain, and `TRUSTED_PROXY_HOPS` is set to match it.
   - Uvicorn's `--proxy-headers` is used only together with `--forwarded-allow-ips` set to the provider's proxy
     addresses. The flag alone trusts any caller.
   - A test sends forged `X-Forwarded-For` and `Forwarded` headers through each provider's chain and checks that the
     recorded IP is the proxy's view (HA-06 portability job; the unit test exists in `test_lifecycle.py`).
2. **Key rotation and revocation.**
   - Tokens carry a `kid`. A new key signs at once, and the previous key only verifies, until a set deadline (the
     session lifetime, 7 days today), after which it is removed.
   - **A suspected compromise is not handled by rotation with a grace period.** The compromised key is removed
     immediately, which signs everyone out. Targeted revocation (one user or device) uses a server-side deny list
     keyed by token id.
3. **Secret parity.** A check (HA-06) compares the *names*, never the values, of the secrets set on each provider
   against `backend/.env.example`. The same names exist everywhere. Push keys are accepted as contents, not only as
   file paths.
4. **One API hostname and CORS.** Both providers serve the same API hostname, so the apps and the web bundle never
   change. `CORS_ALLOWED_ORIGINS` is identical on both.
5. **No personal data in logs or metrics.** The existing redaction applies to structured logs (HA-03). Metric labels
   are bounded and never carry user ids, e-mails, phone numbers, VINs or references.
6. **Build once, promote the digest.**
   - The image is built once per commit and identified by its immutable digest (not a tag).
   - An SBOM is produced and the image is scanned, failing on high or critical findings with the same dated-exception
     rule as the dependency gates.
   - The same digest is promoted to every provider.
   - The portability job (build, start against PostgreSQL, wait for `ready`) is a **required gate before any standby
     release**, not only a manual workflow.

**Consequences**
- HA-02 adds `kid` and the previous-key window. HA-06 adds the image, SBOM, scan, digest promotion and parity check.
- Immediate revocation on compromise is an operator runbook step (`incident-response.md`, HA-07).
