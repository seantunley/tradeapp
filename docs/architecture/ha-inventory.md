# HA-01 inventory: TradeAPP as it is today

> **Historical snapshot (kept deliberately).** This inventory describes the code at `cad8db6`. PR #32 has since fixed
> many of the findings it lists: payments and refunds, the PDF secret, invoice allocation, the wallet guard, the push
> payload, the importer and the catalogue. **The current state is the "Delta at `edf391a`" section of the
> [gap matrix](ha-gap-matrix.md)**; read that before relying on any finding below. The review of PR #39 (issue #40,
> HA-R1) asked for this split.

**Status:** HA-01 (documentation only; no runtime changes).
**Code inspected:** branch `fix/audit-findings` at `cad8db6`, which is the head of PR #32 (under review, stacked on PR #3).
**Brief:** *TradeApp: High Availability and Disaster Recovery Foundations*, section 2 (mandatory preflight).

All `file:line` references are relative to the repository root and are taken at `cad8db6`. The two commits made
on `fix/audit-findings` after `cad8db6` (`5478566` RR-8 and `7c53eb4` RR-9) are noted where they change a finding.

**Owner** is "Engineering" (a code change in this repository) or "Client" (a decision, an account, a contract or a
provider setting that the client must supply).

**HA risk** answers one question: what breaks with two or more backend instances, with two regions, or during a
failover?

Related documents: [gap matrix](ha-gap-matrix.md), [decisions](ha-decisions.md), [target and failure model](ha-target.md),
[plan and PR dependency map](ha-plan.md).

---

## 1. Framework, runtime and start-up

**Current behaviour**
- FastAPI app on Python 3.11 (`.github/workflows/ci.yml:44`, `scripts/dev.mjs:88`). Pinned FastAPI 0.165, Starlette
  1.10, Uvicorn 0.55 and asyncpg 0.31 (`backend/requirements.txt:14,58,148,177`).
- `backend/server.py:32-36` builds the app. Route modules are imported late and mounted on one `/api` router
  (`backend/server.py:169-231`). Billing mounts its own `/api` router (`backend/server.py:234-252`). There are 31 route
  modules in `backend/routes/`.
- Middleware order: the governance request middleware, then CORS (outermost), then an authenticated-response
  `Cache-Control: no-store` stamp (`backend/server.py:261-299`).
- Start-up uses the deprecated `@app.on_event("startup")` hook `seed_data` (`backend/server.py:307-359`). In order, it:
  1. starts the system-log writer and the system-log prune task (`backend/server.py:311`, `backend/governance.py:288-300`);
  2. starts the trash retention loop (`backend/server.py:312`);
  3. starts the Playwright Chromium bootstrap (`backend/server.py:317-321`);
  4. builds the required unique indexes and refuses to start if any fail (`backend/server.py:325-331`);
  5. starts the query-index builder in the background (`backend/server.py:334-341`);
  6. starts the monthly invoice scheduler (`backend/server.py:344-347`);
  7. logs which integrations are off (`backend/server.py:349`);
  8. runs seeding and migrations under the session advisory lock `tradeapp-startup` (`backend/server.py:353-359`).
- Shutdown flushes the system log (5 s), cancels the background tasks and closes the pool (`backend/server.py:362-368`).
- The same process also serves the Expo web export (`mobile/dist`) on non-API paths when it is present
  (`backend/server.py:375-392`). `npm start` runs one Uvicorn process with `--proxy-headers` (`scripts/dev.mjs:114-123`).
- There is no container, Procfile, `railway.json`/`railway.toml` or `vercel.json` in the repository. The only
  deployment-related files are `mobile/eas.json` (native builds) and the CI workflows.

**Gaps against the brief (4.1, 4.8)**
- There is no deployment identity (deployment id, region) beyond the commit hash in `GET /api/`
  (`backend/routes/app_info.py:12-16`).
- There is no documented build or start command for a hosted backend. The number of Uvicorn workers is not set
  anywhere.
- Start-up mixes three kinds of work: once-per-cluster work (indexes, seeding, migrations), per-process work
  (background loops) and readiness gating (unique indexes). There is no separate migration job (4.2, 4.8).

**HA risk**
- With N instances, every instance starts every background loop (see section 8).
- A failure to build a unique index stops every instance from starting. That is fail-closed, which is correct, but
  nothing reports it except the crash.

**Owner:** Engineering. The choice of process model (workers per container, replicas) is Client and Engineering.

## 2. Configuration and environment validation

**Current behaviour**
- `backend/core/config.py` loads `backend/.env` (`:13`) and reads the environment once, at import.
- It requires `DATABASE_URL`, `DB_NAME`, `JWT_SECRET` and `ADMIN_PASSWORD`, and fails fast when one is missing
  (`backend/core/config.py:43-65`).
- `APP_ENV` defaults to `production` (`backend/core/config.py:31-32`). Test bypasses are refused in production
  (`:33-41`).
  - At `cad8db6` an unknown value such as `prod` counted as non-production (RR-8).
  - Commit `5478566` on the same branch now rejects unknown values.
- If `CORS_ALLOWED_ORIGINS` is unset, it falls back to a sidecar file, `backend/.cors-origins`
  (`backend/core/config.py:22-27`). That is local-filesystem configuration.
- Many settings are read directly with `os.environ` outside `config.py`:
  - `DB_POOL_SIZE` (`backend/docstore/__init__.py:73`);
  - `TRUSTED_PROXY_HOPS` and `SYSTEM_LOG_RETENTION_DAYS` (`backend/governance.py:38-40`);
  - `TRASH_RETENTION_DAYS` (`backend/trash.py:34`);
  - the Kredo credentials (`backend/services/kredo_client.py:630-636`);
  - the push credentials (`backend/push_direct.py:45,62-63`);
  - `PUBLIC_PDF_SECRET` (`backend/routes/public_valuation.py:70-74`).
- `backend/.env.example` lists every variable. A CI test keeps it in step with the code
  (`backend/.env.example:2-3`, `backend/tests_docstore/test_env_example.py`).
- `_report_configuration()` logs the integrations that are switched off (`backend/core/startup.py:18-36`).

**Gaps (4.1)**
- `PUBLIC_PDF_SECRET` falls back to `SECRET_KEY` and then to the literal `"dev-only-secret-change-me"`, even in
  production (`backend/routes/public_valuation.py:70-74`). Public valuation PDF links would then be forgeable.
  Production should refuse to start without it.
- There are no HA settings: writer URL versus reader URL, region, deployment id, a "run background jobs" switch, or
  feature flags.
- Validation is spread across modules and happens at import time, so there is no single validated settings object to
  extend.
- Secrets that are file paths (`FCM_SERVICE_ACCOUNT_FILE`, `APNS_KEY_FILE`; `backend/push_direct.py:45,62`) must exist
  on every instance's disk.

**HA risk**
- A second provider needs an identical set of environment variables plus the two key files, and the CORS sidecar if
  it is relied on.
- An instance missing `PUBLIC_PDF_SECRET` would sign links with a different key from its peers. Links issued by one
  instance would fail on another, and links signed with the default key could be forged.

**Owner:** Engineering for validation. Client for secret custody and rotation, and for the per-provider secret stores.

## 3. Database access

**Current behaviour**
- There is one global client, `AsyncIOMotorClient(DATABASE_URL)`, and one database handle (`backend/core/db.py:6-7`).
  `docstore` implements the Motor API over PostgreSQL. Each collection is a table
  `(seq bigserial, _id text PK, raw text, doc jsonb)` (`backend/docstore/__init__.py:9-13,266-272`).
- Pool: one asyncpg pool per event loop, `min_size=1`, `max_size=DB_POOL_SIZE` (default 10)
  (`backend/docstore/__init__.py:64-75`).
- Timeouts:
  - No `command_timeout`, `statement_timeout` or `idle_in_transaction_session_timeout` is set.
  - `pool.acquire()` is called without a timeout (`backend/docstore/__init__.py:119,149`).
  - asyncpg's own defaults therefore apply: a connect timeout, but no query deadline.
- Retries: none for database errors. `_lock_targets` re-reads up to five times when a row changes between the read and
  the lock (`backend/docstore/__init__.py:509-532`). That is optimistic re-checking, not retrying.
- Transactions:
  - Every write is its own transaction, together with its audit entry (`backend/docstore/__init__.py:457-465,534-566,587-595`).
  - `docstore.transaction(db)` groups writes. Nested use becomes a savepoint (`backend/docstore/__init__.py:112-155`).
  - Inside a transaction, `find_locked()` does `SELECT ... FOR UPDATE` (`:609-616`) and `docstore.lock(key)` takes
    `pg_advisory_xact_lock` (`:123-129`).
  - Concurrent upserts are serialised per table by an advisory transaction lock (`:540-543`).
- Reads: counts and sorted reads run in `REPEATABLE READ READ ONLY` transactions (`backend/docstore/__init__.py:363-364,403-404`).
  Other reads use a plain pooled connection.
- **Reads that write:**
  - `Collection._conn_pool()` runs `CREATE SCHEMA`, `CREATE TABLE` and `CREATE INDEX IF NOT EXISTS` on the first touch
    of each collection in each process (`backend/docstore/__init__.py:259-273,680-686`).
  - It also runs a TTL purge `DELETE` at most once a minute on any access to a collection with a TTL index (`:278-288`).
  - The Deal Outcomes GET endpoints run an `update_many` sweep (`backend/core/deals.py:66-135`, called from
    `backend/routes/stats.py:120,209,325`).
- Session-level advisory locks held on a pooled connection:
  - the start-up lock (`backend/server.py:353-359`);
  - the wallet recompute lock (`backend/routes/billing.py:159-165`);
  - the query-index build lock (`backend/query_indexes.py:74-100`).
- There is no reader/writer split. Every query goes to `DATABASE_URL`.

**Gaps (4.2)**
- There are no query deadlines, no pool-acquire timeout, no bounded retries for transient errors, and no handling of
  ambiguous commits.
- There is no writer/reader contract.
- Reads are not side-effect free: the DDL on first touch, the TTL purge and the GET sweeps all write. Pointing those
  reads at a hot-standby replica would fail ("cannot execute ... in a read-only transaction").
- Session advisory locks need a dedicated server connection. They are unsafe behind a transaction-mode pooler, which
  is how Neon's pooled endpoint works (verify on the chosen Neon plan).
- `_recompute_wallet` holds one pooled connection for the lock and then needs others for its queries. With
  `DB_POOL_SIZE` concurrent recomputes for different dealerships, the pool can starve itself, and because acquire has
  no timeout it would wait forever (`backend/routes/billing.py:159-165`).
- Connection budget: each instance can open up to `DB_POOL_SIZE` connections per event loop. The total is
  instances × `DB_POOL_SIZE`, and nothing records or enforces a budget.

**HA risk:** high. Pool exhaustion or a slow database becomes hung requests instead of fast 503s. A reader cannot be
introduced without first making reads side-effect free. Failover to a new writer endpoint needs the pool to be
rebuilt, which today happens only when it is closed.

**Owner:** Engineering. The Neon plan, pooler mode and connection limits are Client.

## 4. Schema and index jobs at start-up versus "migrations once under a lock"

| Job | Where | Lock | Runs on |
|---|---|---|---|
| Schema and table creation, GIN and `seq` indexes | `backend/docstore/__init__.py:259-273,680-686` | `pg_advisory_xact_lock` per table and schema | first touch per collection, per process |
| Required unique indexes, plus an `update_many` back-fill and `drop_index` on `dealer_invoices` | `backend/unique_indexes.py:45-59`, called at `backend/server.py:325-331` | **none** (runs before the start-up lock) | every start, every instance |
| Unique index build (non-concurrent `CREATE UNIQUE INDEX IF NOT EXISTS`) | `backend/docstore/__init__.py:618-651` | none | as above |
| Query indexes (`CREATE INDEX CONCURRENTLY`, statistics, `ANALYZE`) | `backend/query_indexes.py:63-103` | `pg_try_advisory_lock` (session); skipped if held | every start, in the background |
| Admin seed, password-hash merge, dealership back-fill, catalogue bootstrap | `backend/core/startup.py:49-180` | session advisory lock `tradeapp-startup` (`backend/server.py:353-359`) | every start, serialised |
| Public valuation TTL and unique indexes | `backend/routes/public_valuation.py:826-845` | none; process flag `_INDEX_READY` | every start |
| Catalogue verification (RR-9, commit `7c53eb4`) | `core/startup.py` `verify_catalogue()` | inside the start-up lock | every start; reads the whole catalogue |

**Gaps (4.2):** schema changes are applied by every application start, not by one approved migration job. They are
not versioned (no migration ledger), and they are not expand/contract by construction. A non-concurrent unique-index
build blocks writes on the table while it runs. It runs outside the start-up lock, so two instances starting together
can race on the same index name. That race is reasoned from the code, not reproduced; HA-07 should test it.

**HA risk:** in a rolling deploy, the new version's DDL runs while the old version is still serving. That is safe
today only because every change so far has been additive (`IF NOT EXISTS`). A destructive change (the
`drop_index("uniq_invoice_period")` at `backend/unique_indexes.py:50` is one) would run as soon as any new instance
starts.

**Owner:** Engineering. Client to approve the migration sequence (brief 4.2).

## 5. Authentication and sessions

**Current behaviour**
- Sessions are HS256 JWTs signed with `JWT_SECRET`: `sub`, `email`, `role`, `exp`, a random `sid` and a `fid` (the
  sign-in's session family). A token lasts the idle window: `SESSION_IDLE_SECONDS` (default 3600, dealers) or
  `ADMIN_SESSION_SECONDS` (default 1800, admins and managers), and on a phone `PHONE_SESSION_SECONDS` (default 43200,
  dealers and their managers, #1553; `backend/core/mfa.py` `session_seconds`). The app renews it
  with `POST /api/auth/renew` while the person is working and asks "Stay signed in?" `SESSION_WARN_SECONDS` (default 300)
  before the end, so a busy person is never signed out and an idle one is. The family lives in the `session_families`
  table (`backend/core/session_family.py`). Every request is checked against it (one primary-key read): a revoked family,
  or one past its idle deadline, authorizes nothing, not even an unexpired token or a download or photo grant. A request that
  WRITES always asks the database; a read trusts a "live" answer for 5 s per server (so a sign-out on another instance can
  let a read through for up to 5 s, never a change), and a revoke also drops the person's live-changes profile. A renewal
  must present the family's current token; the previous one within 120 s (a second tab) gets the current token again,
  signed again from the family's own record of how it signed in (an older step-up can never overwrite a newer one; a step-up
  itself with the previous token is refused 409); anything older is a replay and revokes the family; rotating is limited to
  once per 2 s. A sign-out revokes the family on the server for the web and the phone alike, from an expired token too (the
  signature is checked, and only that person's own family is touched); if the server cannot write it, it answers 500 and the
  app keeps the token on a short list of pending sign-outs and sends each again at its next successful request. A session
  token with no family is never renewed and is refused wherever `APP_ENV` is production (the commercial service and the hosted development server), whatever day it was signed: everyone signs in once more
  (owner's decision). Roll-out: nothing to migrate (the table is created on first use). An old `ADMIN_SESSION_SECONDS` left
  set (it used to be 12 hours, fixed) now means that long IDLE: unset it
  (`backend/core/auth.py`, `backend/core/config.py`, `backend/routes/auth.py`).
- Several windows of one browser share the stored token. A change names its sign-in (`X-Session-Family`): if the shared
  token is another sign-in's, the server answers 409 and the page reloads; a renewal is stored only if the stored token is
  still the one it was made from; sign-in changes are sent one at a time and aborted at 20 s, checked against the session
  when sent. The tabs' shared clock is keyed on the sign-in.
- Optional cookie transport uses the same family rotation and keeper. A selected reference and per-rotation cookie names
  isolate late answers. The server keeps no additional per-browser session state. Proxies must forward the reference and
  independent Set-Cookie headers. See the [release checks](../deployment/web-session-cookie.md).
- Every request re-reads the user from the database and refuses deleted accounts (`backend/core/auth.py:51-72`). Role
  and permission checks therefore use authoritative data (`backend/core/auth.py:102-115`).
- Download grants are five-minute JWTs bound to one path. Session tokens are refused in URLs
  (`backend/core/auth.py:40-48,61-65,86-97`, `mobile/src/api.ts:53-58`).
- Password reset tokens are single use: the `jti` is consumed by compare-and-set in `password_resets`
  (`backend/routes/auth.py:323-343,408-415`).
- Login lockout and reset rate limits are kept in the database (`backend/routes/auth.py:303-312,422-425`).
- Partner API keys are SHA-256 hashed, revocable, with an optional IP allowlist (`backend/routes/partner_api.py:54-93`).

**Gaps (4.6)**
- There is no key id (`kid`) and no rotation path: rotating `JWT_SECRET` signs every user out.
- There is no session revocation. A password reset does not invalidate existing sessions
  (`backend/routes/auth.py:418-428`), and nothing compares `password_updated_at` with the token's issue time.
- `role` is carried in the token but not trusted. It is re-read from the user record, which is good.

**HA risk:** low for multiple instances. Sessions are stateless and shared through the secret. The risk is secret
distribution: every instance and provider needs the same `JWT_SECRET`, and rotation is all or nothing.

**Owner:** Engineering for rotation and revocation. Client for secret custody.

## 6. Tenant authorisation

**Current behaviour**
- The tenant is `dealership_id` on users and on data. Scoping is enforced **per handler**: there is no central query
  filter and no row-level security.
  - The helpers are `_get_user_dealership_id` and `_can_access_submission` (`backend/core/dealerships.py:73-104`).
    They appear 50 times (calls and imports) across 14 route modules.
  - Owner checks exist elsewhere, for example VIN report orders by `user_id` (`backend/routes/vin_reports.py:549-553,570-574`).
- Cover agents can read other dealerships' submissions; the response is sanitised downstream
  (`backend/core/dealerships.py:99-103`).
- Client-supplied tenant ids: every `dealership_id` taken from a request parameter or body that I found is on an
  admin-only route (`backend/routes/ads.py:124-128,166`,
  `backend/routes/governance.py:67-73`, the billing `/admin/dealerships/{dealership_id}/...` routes). I found no
  dealer-facing endpoint that trusts a client-supplied `dealership_id`.
- The CarTrust callback matches only by its own `client_guid` and quarantines anything unmatched (R32-1;
  `backend/routes/cartrust.py:366-387`).

**Gaps (4.6)**
- Not every endpoint was audited; this was a pattern search over about 157 endpoints.
- Job, event and cache keys are not tenant-scoped by design. The one cache, `_VEHICLE_OPTIONS_CACHE`, is keyed by the
  query filters and the admin flag, and holds global reference data (`backend/routes/vehicles.py:141-143`). That is
  acceptable.
- Storage paths are keyed by submission id, not dealership (`backend/core/storage.py:82`).

**HA risk:** none specific to HA. Tenant isolation does not depend on instance-local state.

**Owner:** Engineering.

## 7. Process-local state (exhaustive grep)

Searched for: module-level dicts, sets and lists; `lru_cache` and `cache`; `asyncio.Lock`, `Semaphore` and
`threading.Lock`; `global`; file writes; `create_task`. There is no `lru_cache` anywhere in `backend/`.

| State | Where | What it holds | HA effect | Owner |
|---|---|---|---|---|
| Kredo token cache and refresh lock | `backend/services/kredo_client.py:99-100,168-181`, singleton at `:619-637` | the Kredo `authorizationToken` | **Breaks with two or more instances.** Kredo has single-active-token semantics (`:14-26`). Each instance's auth invalidates the others' tokens, so they keep getting 401s and re-authenticating. The file itself says: "If you ever run more than one backend process, promote the cache". | Engineering; Client to confirm with Kredo whether multiple tokens per account are allowed |
| BimmerVIN token cache and lock | `backend/services/bimmervin_client.py:92-130` | an OAuth access token | Each instance fetches its own token. Harmless unless the vendor is single-token too (unverified). | Engineering |
| FCM OAuth token and APNs provider JWT | `backend/push_direct.py:30-31,44-72` | cached credentials | Harmless (multiple tokens are allowed). The key files must exist on every instance. | Engineering, Client (key files) |
| `_IN_FLIGHT_MARKET_VALUES` | `backend/routes/kredo.py:61,331-339` | in-flight Kredo fetch tasks per submission | Dedup works within one process. Across instances it falls back to a 90 s DB placeholder (`:303-307`). A crashed instance's fetch is lost and redone after 90 s. These tasks are not in `_BACKGROUND_TASKS`, so shutdown does not cancel or drain them. | Engineering |
| `_VEHICLE_OPTIONS_CACHE` | `backend/routes/vehicles.py:60,141-143,192-194` | picker answers | **Stale across instances.** A reload or visibility change clears only the instance that handled it (`:96,338`). Others serve stale options with no TTL until they restart. | Engineering |
| `CATALOGUE_STATE` (commit `7c53eb4`, RR-9) | `backend/core/startup.py` (new) | whether the catalogue is verified | Set at start and per instance only. A reload on one instance does not update the others. Readiness must read the DB marker `catalogue_versions`, not this dict. | Engineering (HA-03) |
| `_INDEX_READY` | `backend/routes/public_valuation.py:826-845` | "indexes ensured" flag | Harmless (idempotent). | — |
| Docstore `_ready`, `_schema_ready`, `_ttl`, `_last_purge` | `backend/docstore/__init__.py:246-248,677-678` | per-process DDL-done flags, TTL registry and purge throttle | Every instance re-runs DDL on first touch and purges TTL rows independently. TTL is registered only in processes that called `create_index(..., expireAfterSeconds=...)`. | Engineering |
| Pool map | `backend/docstore/__init__.py:61-62` | the asyncpg pools | Fixed to one URL. There is no endpoint switch on failover. | Engineering |
| Governance queue and actor contextvars | `backend/governance.py:224-266` | system-log entries waiting to be written | Lost on a crash. A 5 s flush on shutdown (`:303-310`). Acceptable for logs. | — |
| `_BACKGROUND_TASKS` | `backend/server.py:304` | task handles | per process | — |
| JLR scrape semaphore (2) | `backend/services/landrover_osh.py:290` | concurrency bound | The bound is per instance, so the cluster total is 2 × N. | Engineering |
| Playwright `_install_lock` and `_last_ok` | `backend/services/playwright_bootstrap.py:44-52,149-201` | install state | per instance; see section 8 | — |
| PDF HTTP client | `backend/core/pdf_support.py:116-122` | shared `httpx.AsyncClient` | harmless | — |
| Billing module globals | `backend/routes/billing.py:61-86` | dependency wiring | harmless | — |
| **Local filesystem: Kredo catalogue file** | `backend/routes/vehicles.py:44-55`, written at `:409` | an admin upload overwrites `vehicle_specs_kredo.json.gz` and a `.bak-<ts>` copy | The write goes to one instance's ephemeral disk only. The database is the live copy (`:45-46`), but RR-9's start-up repair compares against the **bundled** file, so instances can disagree about what "bundled" means. | Engineering |
| Local filesystem: Playwright browsers | `backend/services/playwright_bootstrap.py:40,110-146` | `playwright install chromium` into `/pw-browsers` at runtime | Each new instance may download Chromium after it starts. The first JLR report on a fresh instance can wait for it (bounded at 90 s, `backend/services/landrover_osh.py:291-306`). | Engineering |
| Local filesystem: web export | `backend/server.py:375-392` | `mobile/dist` | Static assets, rebuilt per deploy. Not durable state. | — |
| Local filesystem: CORS sidecar | `backend/core/config.py:22-27` | origins | configuration on disk | Engineering |

**Durable state on local disk:** none, apart from the catalogue upload copy. Uploads go to Cloudinary or base64 in
Postgres. There is no `backend/uploads/` writer (that path appears only in `.gitignore`). PDFs are rendered in memory.

## 8. Background tasks, schedulers and retry loops

| Task | What and how often | With two or more instances | Lease, lock or idempotency | Owner |
|---|---|---|---|---|
| **Monthly invoice scheduler** (`backend/routes/billing.py:1455-1490`, started at `backend/server.py:344-347`) | Every 15 min: if the prior month's marker in `billing_scheduler` is not `completed`, runs `run_monthly_invoice_batch`, which invoices every dealership for the month and the month before (`:961-989`). Then retries failed invoice e-mails. | Every instance runs the batch. The unique index `(dealership_id, period_start, supplement)` (`backend/unique_indexes.py:35`) stops duplicate invoices; the loser gets `DuplicateKeyError` and returns `None` (`backend/routes/billing.py:941-943`). Each loser has already consumed an `INV-` number (`:921`, `:137-145`), leaving **gaps in the tax-invoice sequence**. The marker update is a blind upsert (`:1471-1475`). | Unique index only. No lease, no fencing. RR-1 (late charges never re-swept) and RR-2 (no per-dealership-and-period serialisation, no unique charge allocation) are open. | Engineering (#37) |
| **Invoice e-mail retry** (`backend/routes/billing.py:883-893`, inside the scheduler loop at `:1476`) | Every 15 min: re-sends invoices with `email_status: failed` and fewer than 5 attempts. | **Duplicate e-mails.** Every instance reads the same failed rows and sends them. There is no claim before sending. | none | Engineering |
| **Trash retention** (`backend/trash.py:121-131`, `backend/server.py:312`) | Daily, and only if `TRASH_RETENTION_DAYS` > 0. The default is 0, so off. Purges old trash entries. | Each purge is a transaction with `find_locked` (`backend/trash.py:107-118`). A second instance finds the entry gone. Safe, with duplicate work. | Row lock | — |
| **System-log writer** (`backend/governance.py:256-266`) | Continuous: drains the in-memory queue to `system_logs`. | Per process, by design. | n/a | — |
| **System-log prune** (`backend/governance.py:269-277`) | Daily: deletes `system_logs` older than the retention period. | Idempotent `delete_many`. Duplicate work only. | none | — |
| **Query-index builder** (`backend/server.py:334-341`, `backend/query_indexes.py:63-103`) | Once per start, in the background. | `pg_try_advisory_lock` makes the others skip. | Session advisory lock (pooler caveat, section 3) | Engineering |
| **Start-up seed and migrations** (`backend/server.py:353-359`) | Once per start. | Serialised by the session advisory lock. Each later instance repeats the idempotent checks, including RR-9's full catalogue read. | Session advisory lock | Engineering |
| **Playwright bootstrap** (`backend/server.py:317-321`, `backend/services/playwright_bootstrap.py:149-201`) | Once per start: launches Chromium and installs it if missing (5-minute cap, `:137`). | Per instance, by design. Each instance downloads separately. | Process lock | Engineering |
| **Kredo market-values fetch** (`backend/routes/kredo.py:262-343`) | Per request: a fire-and-forget task started when a submission needs values. Not a loop. | Dedup across instances only through the 90 s placeholder. | DB placeholder (heuristic) | Engineering |
| **Docstore TTL purge** (`backend/docstore/__init__.py:278-288`) | On access, at most once a minute per collection per process. | Idempotent `DELETE`. Runs on read paths. | none | Engineering |
| **Deal outcome auto-expiry** (`backend/core/deals.py:66-135`) | On every Deal Outcomes GET (`backend/routes/stats.py:120,209,325`). | Idempotent conditional `update_many`. A write on a read path. | Conditional update | Engineering |
| **Push and e-mail side effects** (`backend/core/notifications.py:10-17`, `backend/core/util.py:14-33`) | Inline in request handlers, after the business write. | A crash after commit and before the send loses the push or e-mail. There is no outbox. Invoice e-mails are recorded and retried (above); pushes are not. | none | Engineering |

No other `create_task`, `while True` or `asyncio.sleep` loops exist in `backend/` outside `backend/scripts/`
(grep of `create_task|ensure_future|while True|asyncio.sleep`).

## 9. Inbound webhooks and callbacks

There is one vendor webhook: **Kredo CarTrust**, `POST /api/kredo/cartrust/callback` (`backend/routes/cartrust.py:315-560`).

| Property | Current | Gap |
|---|---|---|
| Signature | HMAC-SHA256 with the Kredo API key over `"<timestamp>.<body>"`, base64 (`backend/routes/cartrust.py:246-252`). Two legacy schemes are also accepted, signing the body only, with no timestamp (`:254-264`). The skip-HMAC bypass is refused in production (`:234`; `backend/core/config.py:33-41`). | The timestamp is not checked for freshness, and the legacy schemes have none, so a captured callback can be replayed indefinitely. The shared secret is the API key itself. |
| Persist before acknowledging | Only unmatched callbacks are persisted, to `cartrust_unmatched_callbacks` (`:380-387`). Matched ones are processed in-line: the PDF fetch (60 s timeout, `:285`), the Cloudinary upload (`:296-310`), a PDF parse, then a transaction (`:498-556`). Only then does it return 200. | No receipt is stored before processing. A crash or timeout mid-fetch loses the event unless Kredo retries; Kredo's retry policy is unverified. |
| Duplicates | Status changes are compare-and-set on "not completed" (`:397-398,500-502,527-530`). The billing row is an idempotent upsert keyed by `vin_report_order_id` (`:533-555`). | There is no provider event id. A duplicate success re-fetches and overwrites the content. |
| Ordering | A failure never downgrades a completed report (`:400-424`). A later "update" without a fetched PDF is ignored (`:435-439`). | **RR-5**: a failed fetch can still overwrite content just completed by another callback (#37). |
| Reconciliation | An order stuck "pending" more than 24 h can be ordered again (`:82-99`). Unmatched callbacks wait for an admin. | There is no automatic poll against Kredo for orders that never received a callback. |

Other inbound surfaces, which are not webhooks:
- The partner API (`backend/routes/partner_api.py`): bearer API key, rate limit in the database (`:164-177`).
- The public valuation form: Turnstile (`backend/core/turnstile.py`) and a rate limit in the database (`backend/routes/public_valuation.py`).

Both rate limits are shared across instances because they live in the database.

## 10. External integrations

| Integration | Where | Timeout | Retries | Circuit breaker | When it is down | Owner |
|---|---|---|---|---|---|---|
| OpenAI (text AI) | `backend/llm_compat.py:56-76` | none in our code; a new SDK client per call, so the SDK defaults apply (unverified) | SDK defaults (unverified) | no | The AI feature errors | Engineering |
| Google Gemini (licence-disc OCR) | `backend/llm_compat.py:78-99` | none in our code; SDK defaults (unverified) | SDK defaults | no | OCR fails; manual entry | Engineering |
| Email sent at once (Postmark or SMTP) | `backend/notifications/dispatch.py` (`send_email_now`) | the adapter's timeout | none (invoice e-mails are retried by the scheduler, `backend/routes/billing.py:883-893`) | no | Returns `False`. Password reset and other mails are not retried. | Engineering |
| Owner's mail server (SMTP, notification layer, #866; switched off) | `backend/notifications/channels/email/smtp.py` | 8 s per SMTP step; 30 s per message (outbox) | Outbox backoff, only before `354`; configuration errors suspend | Provider suspension (health `needs_attention`) | Messages wait; uncertain ones are held | Engineering |
| BulkSMS (notification layer, #866; switched off) | `backend/notifications/channels/sms/bulksms.py` | 10 s (connect 5 s) | Outbox backoff only when the request never left | Provider suspension | Messages wait; uncertain ones are held | Engineering |
| FCM and APNs (push) | `backend/push_direct.py:75-149` | 10 s (`:135`), sequential per device | none | no | Logged and dropped | Engineering |
| Kredo (values, CarTrust, VIN history, TransUnion values) | `backend/services/kredo_client.py:83-108,185-205`; TransUnion values go through Kredo (`backend/routes/market_values.py:144-232`) | 60 s read, 5 s connect | one forced re-auth on 401 | no | Request errors, or the market values show `error` (60 s back-off, `backend/routes/kredo.py:312-314`) | Engineering; Client (Kredo contract and token policy) |
| CarTrust PDF download (S3 presigned) | `backend/routes/cartrust.py:285-288` | 60 s | none (relies on the webhook being retried) | no | Report marked failed or ignored | Engineering |
| Cloudinary | `backend/core/storage.py:33-123`, `backend/routes/cartrust.py:296-310` | none passed to the SDK (synchronous, run in a thread) | none | no | Falls back to keeping the base64 image in Postgres (`backend/core/storage.py:66-67`); a PDF upload returns `None` | Engineering; Client (account) |
| Cloudflare Turnstile | `backend/core/turnstile.py` | 10 s | none | no | 502 to the user (fails closed) | Engineering |
| BimmerVIN | `backend/services/bimmervin_client.py:113,253` | 20 s auth, 45 s call | none | no | Error to the user | Engineering |
| MBTools | `backend/services/mbtools_client.py:103` | 30 s | none (the docstring at `:90` says "retries"; the code has none) | no | Error to the user | Engineering |
| Outvin | `backend/services/outvin_client.py:143-146` | 25 s | 1 retry on 502, 504 and timeout | no | `not_found` or error | Engineering |
| JLR OSH (Playwright scrape) | `backend/services/landrover_osh.py:290-306` | 90 s total | none | Bounded concurrency of 2 per instance | Error; not charged | Engineering |
| Plate OCR photo fetch | `backend/services/kredo_support.py:100` | 20 s | none | no | Returns `None` | — |
| Porsche and Ferrari VIN | `backend/services/porsche_vin.py`, `backend/services/ferrari_vin.py` | local decoders, no network | — | — | — | — |

**Gaps (4.5):** there are no circuit breakers or cluster-wide concurrency limits. The Kredo call cost (60 s ×
retries) is not bounded by a request deadline. Optional integrations are already "off" when unconfigured
(`backend/core/startup.py:18-36`), but there is no runtime "degraded" signal.

## 11. Storage

- **Cloudinary:**
  - Photos are uploaded as public `upload` resources under `fourbuy/submissions/{sub_id}` (`backend/core/storage.py:51-60,82`).
  - Invoice PDFs are not stored. They are re-rendered on demand because Cloudinary blocks raw PDFs
    (`backend/routes/billing.py:714-735`).
  - Valuation PDFs are cached by ETag in Cloudinary (`backend/routes/submission_pdfs.py:107-132`).
- **Base64 in Postgres:**
  - photos when Cloudinary is off or fails (`backend/core/storage.py:45-48,66-67`);
  - the CarTrust PDF inline as `pdf_b64` (`backend/routes/cartrust.py:290-293,452`);
  - ad images as data URLs (`backend/routes/ads.py:164`).
- **Signed URLs:**
  - None from Cloudinary. Public photo URLs are unguessable, but they are not signed and do not expire.
  - Public valuation PDFs use an HMAC token over `reference|priced_at` (`backend/routes/public_valuation.py:297-303`).
  - Signed-in downloads use five-minute download grants (section 5).

**Gaps (4.7):** no checksums, no storage abstraction beyond `core/storage.py`, and public (unsigned) photo URLs. A
secondary host needs only the same Cloudinary credentials, so storage is already provider-independent of compute.
The base64-in-database data replicates with Postgres.

**Owner:** Engineering. Client: Cloudinary plan, region, backups and retention.

## 12. Health, logging, correlation ids and metrics

- **Health:**
  - `GET /api/` returns a static `{"status": "ok", version, commit}` and checks no dependency (`backend/routes/app_info.py:12-16`).
  - `GET /api/partner/v1/health` is static (`backend/routes/partner_api.py:126-128`).
  - `server.py` has an empty `# ============ Health ============` header (`backend/server.py:113`).
  - There is no readiness check.
- **Correlation:** every request gets an `X-Request-ID`, taken from the client if sent, otherwise 16 hex characters.
  It is returned in the response and stored on audit and system-log entries (`backend/governance.py:329-343,238-245`).
- **Logging:** plain-text `logging.basicConfig` (`backend/core/config.py:88`). WARNING and above are copied to
  `system_logs` with e-mails, phone numbers and tokens masked (`backend/governance.py:135-144,224-248`). Every
  non-GET, export and refused request is audited (`backend/governance.py:356-362`). There are no deployment or region
  tags, and the logs are not structured JSON.
- **Metrics:** none (no Prometheus, OpenTelemetry or StatsD).

**Owner:** Engineering. Client: the monitoring provider, independent of the hosting (brief 3).

## 13. Idempotency

| Mutation | Key | Scope | Payload bound | Client sends it |
|---|---|---|---|---|
| Create submission | `Idempotency-Key` header (`backend/routes/submissions.py:28-41`); unique index (`backend/unique_indexes.py:25`) | Lookup by key and `dealer_id`. The unique index is global. | No | Yes (`mobile/src/features/submit/hooks/useSubmitAction.tsx:92`) |
| Record payment | optional `Idempotency-Key` (`backend/routes/billing.py:498,523-526,580-593`); unique index (`backend/unique_indexes.py:26`) | Global, not bound to the dealership | No (RR-3) | **No** (`mobile/src/components/AdminBillingCockpit.tsx:625`) |
| Deposit refund | none (`backend/routes/billing.py:624-651`) | — | — | — |
| Invoice generation | Unique `(dealership, period, supplement)` | per dealership and period | n/a | n/a |
| Cover offer | Unique `(submission_id, agent_user_id)` (`backend/unique_indexes.py:36`) | per agent and car | n/a | n/a |
| Submission report orders | Unique per type and submission (`backend/unique_indexes.py:37-38`) | per car | n/a | n/a |
| CarTrust order | DB claim with a 5-minute lease (`backend/routes/cartrust.py:82-99`) | per submission | n/a | n/a |
| Re-submit | DB claim on `retracted` (`backend/routes/submissions.py:203-210`) | per original | n/a | n/a |
| Reward redemption | User-row lease (`backend/routes/rewards.py:170-183`) | per user | n/a | n/a |
| Reward earn | Unique `sub_id` (`backend/unique_indexes.py:39-40`) | per submission | n/a | n/a |

Clients retry only the bootstrap `GET /api/auth/me` (`mobile/src/context/AuthContext.tsx:100-113`). `apiFetch` has no
automatic retry and no timeout (`mobile/src/api.ts:16-40`), so the ambiguous-outcome cases are user re-taps and
proxy retries.

**Reusable patterns already in the code:**
- compare-and-set leases on a document with an expiry (`backend/routes/rewards.py:170-183`, `backend/routes/cartrust.py:82-99`);
- unique indexes as the deduplication point (`backend/unique_indexes.py`);
- `docstore.transaction` and `docstore.lock` (`backend/docstore/__init__.py:112-155`).

HA-05 should generalise these rather than add a new mechanism.

## 14. Deployment configuration and versions

- **Node:** `>=22` (`package.json:6-8`); CI uses Node 22 (`.github/workflows/ci.yml:69-71`).
- **Python:** 3.11 (`.github/workflows/ci.yml:44`).
- **PostgreSQL:** 18 in CI (`.github/workflows/ci.yml:26`); embedded PostgreSQL 18 locally (`scripts/dev.mjs:10`,
  `package.json:17-18`).
- **Local run:** `scripts/dev.mjs` starts embedded Postgres on 5433 (`:54-67`), Uvicorn on 8001 and Expo web on 3000
  (`:141-142`). `npm start` is the "production layout": one process for the API and the web app (`:114-123`).
- **Web build:** `EXPO_PUBLIC_BACKEND_URL` is baked into the web bundle at build time and checked (`scripts/dev.mjs:92-110`).
  A standby provider therefore needs the **same public API hostname**, switched in DNS or routing, not a different
  URL per provider.
- **Native:** EAS profiles with update channels (`mobile/eas.json:6-35`). The apps use `EXPO_PUBLIC_BACKEND_URL` too.
- **CI:** `.github/workflows/ci.yml` has these jobs: backend (compile, pyflakes, import, pytest against Postgres 18),
  mobile (tsc and eslint ratchets, jest), gitleaks, pip-audit and yarn audit. `release-please.yml` handles versioning.
- **Missing:** a Dockerfile, Procfile, Railway or Vercel config, IaC, a health route for the platform, and pinning of
  the build to a SHA. Only `GIT_COMMIT` and `RAILWAY_GIT_COMMIT_SHA` are read (`backend/routes/app_info.py:15`).

**Owner:** Engineering for portable build files. Client for provider accounts, plans and regions.

---

## Not verified (needs a test, a provider document or the client)

1. Neon's pooled endpoint (PgBouncer transaction mode): its behaviour with session advisory locks and with asyncpg's
   prepared-statement cache. No `statement_cache_size` is set (`backend/docstore/__init__.py:73`).
2. The concurrent `CREATE UNIQUE INDEX IF NOT EXISTS` race failing start-up, and whether `CREATE INDEX IF NOT EXISTS`
   on an existing index briefly takes a table lock. Reasoned from PostgreSQL behaviour; not reproduced.
3. The timeout and retry defaults of the OpenAI, Gemini and Cloudinary SDKs at the pinned versions.
4. Kredo's webhook retry policy, and whether Kredo allows more than one active token per account.
5. The production process model: the number of Uvicorn workers and replicas. Nothing in the repository sets it.
6. Platform-provided identity variables (Railway replica and region, Vercel region), for HA-02.
7. Tenant scoping on every endpoint. A pattern search was done, not a per-endpoint audit.


#### Session-family security hardening (PR #717)

- The common authenticated dependency forwards the expected family header, including through the ordinary user dependency; CORS permits the header.
- A predecessor may recover a quiet renewal only with identical authentication assurance. A step-up never grants its newer authentication time or methods to an earlier credential. The immediate predecessor of a step-up is refused with 409, without revoking the confirmed session.
- Only signed session tokens (not download grants) may prove a logout. Expired session proofs may revoke their own family.
- 14 December 2026, #71 and #320. Cookie renewal uses the existing family record. Verify activation and two-tab
  behavior on a test site before rollout. The code review does not establish a live setting.

- Bearer-mode tabs pin their own sign-in before any authenticated fetch. Shared storage may supply a quiet renewal of the same signed family, not another account or a new sign-in. Stale tabs cannot remove or revoke the replacement token on logout. Credential and pending-revocation storage changes use Web Locks where available; pending revocations are not silently dropped on overflow. Actual concurrent-browser and native acceptance tests remain required.

- Authentication responses now carry an in-memory, single-use credential-commit receipt bound to the exact credential and auth generation at dispatch. The final save checks that receipt inside the credential-storage lock; stale results cannot overwrite a newer credential. Auth network and credential-storage Web Locks use separate names to prevent lock inversion. Storage return values are checked. A pending logout proof is kept until server revocation and local credential deletion are confirmed; failed writes are disclosed, and an uncleared logged-out credential is blocked locally and on restart if the pending proof was durable. If both device storage operations fail and the device is offline, durable logout cannot be guaranteed until storage/network recover. Browser acceptance must exercise Web Locks and actual shared storage; cookie renewal remains unsupported.
