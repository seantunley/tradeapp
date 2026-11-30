# HA architecture decisions (ADRs)

All decisions are **Proposed**. They become Accepted only after review by a non-author and, where marked, a client
decision. They describe target behaviour; nothing here is implemented in HA-01. Evidence is in
[ha-inventory.md](ha-inventory.md).

---

## ADR-HA-1: Single-writer topology

**Status:** Proposed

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
2. **Delivery is at least once.** There is no claim of exactly-once delivery across external systems (Resend, FCM and
   APNs, Kredo).
3. **Consumers are idempotent.** Each effect carries a stable operation id, deduplicated by a unique index or a
   compare-and-set at the consumer. Examples:
   - an invoice e-mail id is `invoice_id` + the kind of message;
   - a push event id is `event_id` + the device.
4. **Durable leases with fencing.** A scheduled job runs only while it holds a lease row
   `{_id: job_name, owner, token, expires_at}`.
   - The lease is acquired and renewed with `find_one_and_update`: on expiry, or when the owner is itself.
   - Every acquire increments `token`, which is the fencing token.
5. **Fencing at the write boundary.** A job's effects are written inside `docstore.transaction()`. That transaction
   first calls `find_locked({"_id": job_name, "token": my_token})` on the lease. If the row is no longer ours, the
   transaction aborts. A stale owner (paused, partitioned, or from an old deployment) therefore cannot commit, whatever
   its in-memory state.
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
   schedulers are never enabled without coordinated deduplication (brief 4.4). The interim control is an HA-02 switch
   (`RUN_BACKGROUND_JOBS`, default on) that lets operators run the loops on exactly one instance.

**Consequences**
- New collections (`job_leases`, `outbox`) are schema changes. They are designed and tested in HA-05 and created only
  after explicit approval (brief 4.2, 6).
- The billing job is re-implemented only after #37 RR-1 and RR-2 have settled its logic. HA-05 must wrap their fix,
  not compete with it.
- Lease expiry must exceed the longest batch step, or the job must renew between dealerships.

---

## ADR-HA-4: Provider portability

**Status:** Proposed

**Context**
- The backend is a Python ASGI app with:
  - long-lived background tasks (`backend/server.py:307-347`);
  - per-event-loop connection pools (`backend/docstore/__init__.py:54-75`);
  - Playwright Chromium, installed at runtime (`backend/services/playwright_bootstrap.py:110-146`);
  - requests that can take 60 to 90 s (`backend/services/kredo_client.py:83`, `backend/services/landrover_osh.py:291`).
- The web app is a static Expo export with the API URL baked in at build time (`scripts/dev.mjs:92-110`).
- Native apps also use `EXPO_PUBLIC_BACKEND_URL`.
- There are no provider-specific SDKs in business logic except Cloudinary, called directly in
  `backend/routes/cartrust.py:299`.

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

   There is no new abstraction for a single implementation. The direct Cloudinary call in `cartrust.py` moves behind
   `core/storage.py` when that file is next touched after #37.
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
5. The DR replica must be **physical** replication. If it is logical, every `seq` sequence must be re-synchronised
   before promotion. **Verify against the Neon offering** (brief 8.3).

**Consequences**
- The `dealer_invoices` back-fill and `drop_index("uniq_invoice_period")` (`backend/unique_indexes.py:49-50`) become
  the first ledger entries.
- No production schema change is made in HA-01 to HA-07 without owner approval (brief 4.2).

---

## ADR-HA-6: Health-check design

**Status:** Proposed

**Context**
- There is no liveness or readiness endpoint today. `GET /api/` is static (`backend/routes/app_info.py:12-16`).
- Start-up refuses to complete without the required unique indexes (`backend/server.py:325-331`).
- RR-9 (commit `7c53eb4`) adds a process-local `CATALOGUE_STATE` "for the readiness check (HA-03)".

**Decision**

| Endpoint | Auth | Checks | Response |
|---|---|---|---|
| `GET /api/health/live` | none | none (no I/O) | `200 {"status":"ok"}` |
| `GET /api/health/ready` | none | 1. start-up finished in this process (flag set at the end of `seed_data`); 2. writer reachable: `SELECT 1`, with a pool-acquire timeout and a ~2 s statement timeout | `200 {"status":"ready"}`, or `503 {"status":"unavailable"}`. A `degraded` list of names only (no hosts, versions or errors) for non-gating issues |
| `GET /api/admin/health` | `require_admin` | the above, plus pool usage, background-job leases, catalogue state (read from the `catalogue_versions` marker, not the process dict), integration on/off, deployment id and region | full detail, operator only |

1. Readiness gates only on what makes **this instance** unable to serve safely: still starting, or the writer is
   unreachable or the pool is exhausted.
2. Shared-state findings such as an unverified catalogue are reported as `degraded` and alerted. They do not fail
   readiness: failing readiness on shared state takes every instance out at once, which is a cascading failure (brief
   4.5). **Decision for review:** RR-9 asks to "gate readiness or remediate". This ADR proposes "remediate plus
   degrade". The reviewer of #37 should confirm.
3. Optional integrations (OpenAI, Gemini, Resend, Cloudinary, Kredo, push) are never readiness dependencies.
4. Probes are bounded: no fan-out and a fixed timeout. Public responses contain no hostnames, connection strings,
   versions or error text.
5. The platform liveness probe uses `/api/health/live`; the load balancer and deploy gate use `/api/health/ready`.
   Never promote a database because a probe fails (ADR-HA-1).

**Consequences**
- HA-03 adds one route module and one start-up flag, which avoids the #37 files.
- The catalogue state must be read from the database so that every instance agrees.
