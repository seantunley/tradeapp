# HA gap matrix

Each row is one requirement of the brief (section number), set against the code at `cad8db6` (the snapshot the
inventory describes). **The current status is the [Delta at `abf2c0d`](#delta-at-abf2c0d-5-december-2026) read with
the [Delta at `a8eabe7`](#delta-at-a8eabe7-8-december-2026), which lists only the rows that changed since (8 December
2026) and adds two.** Where the two disagree, the 8 December delta wins. The older [Delta at `edf391a`](#delta-at-edf391a)
is kept for history. Evidence and detail are in [ha-inventory.md](ha-inventory.md);
the PRs are described in [ha-plan.md](ha-plan.md).

**Priority**
- **P0:** blocks running two or more backend instances safely. It is a release blocker for any HA topology.
- **P1:** needed before failover or a second region.
- **P2:** hardening.

**Overlap** names an open finding of #36 or #37 (both are on PR #32 `fix/audit-findings`) that touches the same code
or the same behaviour. "Files" means the PR must touch a file that #37 is editing now.

| # | Brief | Current state | Gap | PR | Overlap with #32/#37 | Priority |
|---|---|---|---|---|---|---|
| 1 | 4.1, 4.6 | Kredo token cached in process; single-active-token vendor (`backend/services/kredo_client.py:14-26,99-100,168-181`) | Two or more instances invalidate each other's tokens: 401 storms, double auth calls | HA-05 (shared token with a DB lease), or pin Kredo calls to one instance via the HA-02 switch | none | **P0** |
| 2 | 4.4 | Billing scheduler runs on every instance every 15 min (`backend/routes/billing.py:1455-1490`, `backend/server.py:344-347`) | No lease or fencing; tax-invoice number gaps (`backend/routes/billing.py:921,941-943`); blind marker upsert (`:1471-1475`) | HA-02 (`RUN_BACKGROUND_JOBS` switch, interim); HA-05 (lease and fencing) | **RR-1, RR-2** (files: `backend/routes/billing.py`) | **P0** |
| 3 | 4.3, 4.4 | Failed invoice e-mails retried by every instance (`backend/routes/billing.py:883-893`) | Duplicate e-mails to dealers; no claim before sending | HA-05 (outbox and claim) | R32-13 (done), RR-1 loop (files: `backend/routes/billing.py`) | **P0** |
| 4 | 4.2 | Session advisory locks on pooled connections (`backend/server.py:353-359`, `backend/routes/billing.py:159-165`, `backend/query_indexes.py:74-100`) | Unsafe behind a transaction-mode pooler; wallet recompute can starve the pool (two connections each, acquire without timeout) | HA-04 (`docstore` lock helper); billing call site after #37 | **RR-4** wallet (files: `backend/routes/billing.py`) | **P0** |
| 5 | 4.2 | No query deadline or acquire timeout (`backend/docstore/__init__.py:73,119,149`) | A slow DB or an exhausted pool hangs requests indefinitely; no explicit error | HA-04 | none | **P0** |
| 6 | 4.5 | No liveness or readiness (`backend/routes/app_info.py:12-16`; empty header `backend/server.py:113`) | A platform cannot tell "up" from "able to serve"; no 503 when the DB is down | HA-03 | **RR-9** (`CATALOGUE_STATE` for readiness, commit `7c53eb4` in `backend/core/startup.py`) | **P0** |
| 7 | 4.2 | Unique indexes built on every start, outside the start-up lock, non-concurrently (`backend/server.py:325-331`, `backend/unique_indexes.py:45-59`, `backend/docstore/__init__.py:645-648`) | Concurrent starts can race; the build blocks writes; destructive `drop_index` runs on first start (`backend/unique_indexes.py:50`) | HA-04 (move under a lock and test); separate migration job deferred (HA-06 design) | R32-7 (done) | P1 |
| 8 | 4.2 | DDL on first touch per process; TTL purge and GET sweeps write (`backend/docstore/__init__.py:259-289`, `backend/core/deals.py:66-135`) | Reads are not side-effect free, so they cannot go to a replica | HA-04 (reader path skips DDL and purge; the sweep stays on the writer) | none | P1 |
| 9 | 4.2 | Single `DATABASE_URL`; no reader contract (`backend/core/db.py:6-7`) | No writer/reader API; no endpoint switch on failover | HA-02 (settings), HA-04 (contract; reader = writer until verified) | none | P1 |
| 10 | 4.4 | CarTrust webhook: timestamp not checked, legacy schemes without a timestamp (`backend/routes/cartrust.py:241-264`) | Replay of captured callbacks | HA-05 (webhook receipt design); signature change after #37 | **RR-5** (files: `backend/routes/cartrust.py`) | P1 |
| 11 | 4.4 | Webhook processed in-line with a 60 s fetch before the 200 (`backend/routes/cartrust.py:285,428-433`) | No receipt persisted before work; an event is lost on a crash; no event-id dedup; no reconciliation poll | HA-05 | **RR-5** (files: `backend/routes/cartrust.py`) | P1 |
| 12 | 4.3 | Payment key optional, global, not bound to the payload (`backend/routes/billing.py:498,523-526`); admin client sends none (`mobile/src/components/AdminBillingCockpit.tsx:625`) | A retry after a lost response can double-record; a conflicting payload is not detected | #37 RR-3 owns the fix; HA-05 generalises it | **RR-3** (files: `backend/routes/billing.py`) | **P0** (financial) |
| 13 | 4.3 | Deposit refund has no idempotency (`backend/routes/billing.py:624-651`) | A double click records two refunds | HA-05 (after #37; same file) | RR-3 pattern (files: `backend/routes/billing.py`) | P1 |
| 14 | 4.3 | Push and e-mail sent in-line after the commit (`backend/core/notifications.py:10-17`, `backend/core/util.py:14-33`) | A crash between commit and send loses the notification; no outbox | HA-05 (outbox design and tests; schema deferred) | **RR-7** (files: `backend/push_direct.py`, `mobile/src/context/AuthContext.tsx`) | P1 |
| 15 | 4.1, 4.7 | `_VEHICLE_OPTIONS_CACHE` cleared only on the instance that handled the change (`backend/routes/vehicles.py:60,96,338`) | Other instances serve stale picker data until they restart | HA-05 (version key from `catalogue_versions`) or a TTL | RR-9 touches `backend/routes/vehicles.py` (commit `7c53eb4`) | P1 |
| 16 | 4.1 | Admin catalogue upload writes the bundled file on local disk (`backend/routes/vehicles.py:44-55,409`) | Instances disagree on the "bundled" file used by the RR-9 repair; ephemeral disk | HA-05 (stop writing the file; the DB is authoritative) | RR-9 (`backend/core/startup.py`, `backend/routes/vehicles.py`) | P2 |
| 17 | 4.1 | `PUBLIC_PDF_SECRET` falls back to a literal (`backend/routes/public_valuation.py:70-74`) | Forgeable public PDF links; links signed by one instance can fail on another | HA-02 (require it in production) | RR-8 area (files: `backend/core/config.py`) | P1 |
| 18 | 4.1 | No deployment id, region or HA flags (`backend/core/config.py`, whole file) | Logs and health cannot say which instance or region served a request | HA-02 | RR-8 (files: `backend/core/config.py`, `backend/.env.example`) | P1 |
| 19 | 4.1 | Push keys are file paths (`backend/push_direct.py:45,62-69`); CORS sidecar file (`backend/core/config.py:22-27`) | Every instance and provider needs the files on disk | HA-02 (also accept the key contents from env) | **RR-7** (files: `backend/push_direct.py`) | P2 |
| 20 | 4.5 | Plain-text logs, no deployment or region tags (`backend/core/config.py:88`); request id exists (`backend/governance.py:329-343`) | No structured logs; no metrics | HA-03 | none (formatter installed from `backend/governance.py`, not `backend/core/config.py`) | P1 |
| 21 | 4.5 | Per-call timeouts exist for most vendors; none for OpenAI, Gemini or Cloudinary (`backend/llm_compat.py:75,98`, `backend/core/storage.py:59,116`) | No circuit breakers; no cluster-wide limits; the JLR limit is per instance (`backend/services/landrover_osh.py:290`) | HA-03 (timeouts, degraded signal); breakers deferred | none | P2 |
| 22 | 4.6 | HS256 with one secret, 7-day tokens, no `kid`; a reset does not revoke sessions (`backend/core/auth.py:30-37`, `backend/routes/auth.py:418-428`) | No rotation without signing everyone out; no revocation | HA-02 (`kid` and previous-key verification); revocation deferred | R32-6 (done) | P2 |
| 23 | 4.2 | No migration ledger; DDL in start-up and in `docstore` (`backend/server.py:325-359`) | Expand/contract not enforced; no one-off migration job | HA-04 (design and test); job runner HA-06 | none | P1 |
| 24 | 4.8 | No Dockerfile, Procfile, platform config or SHA-pinned artefact; web bundle bakes the API URL (`scripts/dev.mjs:92-110`) | No portable build; standby needs the same API hostname | HA-06 | none | P1 |
| 25 | 4.8, 7 | CI tests one process against Postgres 18 (`.github/workflows/ci.yml:22-60`) | No portability job and no two-instance test | HA-06 (manual-dispatch job), HA-07 (tests) | R32-14 (CI file; done) | P2 |
| 26 | 4.4 | Kredo market-values tasks are fire-and-forget and not drained on shutdown (`backend/routes/kredo.py:331-339`, `backend/server.py:362-368`) | Lost on a deploy; redone after 90 s | HA-05 (job contract) | none | P2 |
| 27 | 4.6, 9 | Data residency and RPO for financial data undecided | Region choice and replication mode cannot be chosen | **Client** decision before infrastructure phases | — | P1 |
| 28 | 8 | Importer can replace live data (`backend/scripts/import_mongo_export.py`) | Restore and cut-over tooling is not safe yet | HA-07 runbooks after #37 RR-6 | **RR-6** (files: `backend/scripts/import_mongo_export.py`) | P1 |

## Delta at a8eabe7 (8 December 2026)

Only the rows that changed since `abf2c0d`, checked against `main` at `a8eabe7`. Open pull requests are "in review",
never built. The 8 December speed and cost audit and its PRs are listed in [ha-plan.md](ha-plan.md) section 5.

| Row | Status at `a8eabe7` | Remaining gap | Priority now |
|---|---|---|---|
| 6 | **Burst fixed** (#347 closed): concurrent `/ready` calls share one database check per process, reused for 2 s (`core/ops_readiness.py`). | The writer epoch and schema manifest (#112). | P1 |
| 10 | **Resolved for production** (#184 closed): Kredo's signature is checked over canonical JSON (#459); the body-only legacy schemes are accepted only in development with `KREDO_CARTRUST_LEGACY_SIGNATURES=true`, never in production. | None in production. | — |
| 11 | **Partly** (#459): each delivery is claimed in `cartrust_callback_deliveries` under a lease, keyed by the signed timestamp and body. A duplicate has one effect, a concurrent one gets a 503 to retry, a dead claim is taken over and fenced. The report link is limited to Kredo's storage (`_pdf_host_allowed`, #186 closed). | Still applied in-line, and no reconciliation poll for a callback that never arrives. | P1 |
| 22 | **Resolved** (SEC-05): tokens carry a key id; `JWT_PREVIOUS_SECRETS` keeps old keys valid while their tokens expire (`core/jwt_keys.py`). | None for rotation. | — |
| 33 | Cover expiry is no longer a job: covers never expire (#454), and `core/cover_expiry.py` is gone. New: the market listings re-check (`services/market_listings.py`, #345; on only with `MARKET_LISTINGS_STORE`) runs on every server, so N servers re-run the saved site searches N times. The CarTrust seal migration (#472) runs under a fenced lease in `db.migrations` (`services/cartrust_store.py`), the first fenced lease in the code, for that migration only. | A lease per job (HA-05a); the seal migration's lease is the pattern to reuse. | P1 (P0 for any job that is not idempotent) |
| 38 | Unchanged in code; the dated 4 December edge record (Cloudflare Worker, origin gate in `enforce`) is in #278 (in review). | #361 (outage policy, shared-IP fairness, quotas); #360 (hashed static assets `no-store`). | P1 |
| 39 | The audit PRs #301, #302, #303, #306, #309 and #310 are still open (in review); nothing of them is built. | As before. | P2 |
| **40** (new) | The change signal behind `GET /api/changes` (#332, `core/live_changes.py`) is in memory: each server's version covers only its own writes (a random epoch per process; the app keeps a baseline per epoch). | With two servers, a write on one is not signalled to lists polling the other until their next full reload. #574 (in review) bounds a skipped reload to 5 minutes. Shared counts or a database signal before a second replica (#110). | P1 |
| **41** (new) | Car photos load apart from the car (`/submissions/{id}/media`, #514), still base64 in JSON from PostgreSQL. Files stay in PostgreSQL (`core/storage.py`). | Their own store (#552, in review), then private R2 (SEC-04, not built). Large rows cost every server's pool and transfer. | P2 |

## Delta at abf2c0d (5 December 2026)

Historical where the 8 December delta above lists a row; current for every other row.

Every row checked against `main` at `abf2c0d`. Since `edf391a`: #32 (#37's findings) merged on 30 November; **billing
was removed on 3 December** (owner's decision; it returns on a third-party platform), which closes every billing row;
Cloudinary was removed (2 December); the operations foundation (#38) added `/api/operations/live` and `/ready`, an
instance identity and a container build; e-mail moved to a leased outbox; economy mode (#314) lets the development
database sleep. Functions and files are named instead of line numbers.

| Row | Status at `abf2c0d` | Remaining gap | Priority now |
|---|---|---|---|
| 1 | Unchanged: the Kredo token is cached per process (`services/kredo_client.py`, `KredoClient._token`). | Two servers invalidate each other's token. Shared token with a database lease (HA-05a), or Kredo calls on one server only. | **P0** |
| 2, 3 | **Closed by removal.** Billing, its scheduler and the invoice e-mail retries are gone (`core/billing_removal.py` deletes the records once). | None while billing is off the platform. | — |
| 4 | The billing wallet lock went with billing. The only session advisory lock left is start-up's (`server.py`: `pg_advisory_lock('tradeapp-startup')` on a dedicated connection). | Unsafe behind a transaction-mode pooler: run start-up on a direct (unpooled) connection, or use a lease row. Depends on which Neon endpoint `DATABASE_URL` is. | **P0** if `DATABASE_URL` is a transaction-mode pooler, else P1 |
| 5 | **Resolved.** Pool acquire timeout (`DB_ACQUIRE_TIMEOUT_S`, 10 s) and a statement timeout (`DB_STATEMENT_TIMEOUT_MS`, 30 s) in `docstore`. | Pool size is per process (`DB_POOL_SIZE`, 10): N servers × 10 must fit the provider's limit (row 37). | — |
| 6 | **Mostly resolved.** `/api/operations/live` and `/ready` (`core/ops_readiness.py`): started, not draining, database writable (a guarded write), schema present, within 2 s. Shutdown sets draining first. | Proof that this server is the current writer after a failover (a fencing epoch, #112) and the schema manifest. #347: a burst of public `/ready` calls becomes a burst of database checks. | P1 |
| 7 | Unchanged: required unique indexes are built at start, before the start-up lock (`server.py`, `ensure_unique_indexes`). | Move under the lock, or into a migration step. | P1 |
| 8 | Unchanged: `docstore` creates tables and indexes on first touch; the Deal Outcomes sweep writes on read (`core/deals.py`, `update_many`). | Reads can't go to a replica until these move to the writer path. | P1 |
| 9 | One `DATABASE_URL` for the app. Operations have their own store (`OPS_DATABASE_URL`). | No reader contract. | P1 |
| 10 | Partly: a callback's timestamp is now checked for age when it can be read (#162). | The legacy schemes that don't sign the timestamp are still accepted (#184). | P1 |
| 11 | Unchanged: the CarTrust callback is processed in-line; no receipt stored first, no event dedup, no reconciliation poll. #186: the report download link is not restricted to Kredo's storage. | As before, plus #186. | P1 |
| 12, 13 | **Closed by removal** (billing). | — | — |
| 14 | E-mail is durable: `core/notify_outbox.py` claims a due row with a lease (compare-and-set), sends at least once, retries, and reports a row it gives up on. Push is still sent in-line after the commit (`core/notifications.send_push`). | A push outbox (the e-mail one is the pattern). | P1 |
| 15 | Unchanged: `_VEHICLE_OPTIONS_CACHE` in `routes/vehicles.py` is cleared only on the server that reloaded the catalogue. | Key the cache on `catalogue_versions`, or a TTL. | P1 |
| 16 | Unchanged: a catalogue reload writes the bundled file on local disk (`KREDO_SPECS_PATH`). | Stop writing it; the database is authoritative. | P2 |
| 17 | Resolved (at `edf391a`). | — | — |
| 18 | Partly: each server has an identity in the operations store (instance id, host, pid, start time, Railway region, commit; `core/operations_store.IDENTITY`). | Logs and the audit trail don't carry it; no deployment mode or HA flags. | P1 |
| 19 | Unchanged: the FCM and APNs keys are file paths (`push_direct.py`). | Accept the key contents from the environment. | P2 |
| 20 | Unchanged: plain-text logs. | Structured logs with the instance identity. | P1 |
| 21 | The AI providers have guards and timeouts (`services/ai_guard.py`); Cloudinary is gone. | Other vendors unchanged; no cluster-wide limits. | P2 |
| 22 | Partly: sessions can be ended (`sessions_valid_from`, a password fingerprint and a session generation in each token). | One HS256 secret, no `kid`: rotating it signs everyone out. | P2 |
| 23 | A `migrations` collection holds one-off markers (billing removal). | Not a ledger; expand/contract not enforced. | P1 |
| 24 | Partly: `backend/Dockerfile` and a container workflow (build, non-root Chromium, verified TLS to a throwaway PostgreSQL). | The web bundle still bakes the API URL at export (`scripts/dev.mjs`), so a standby needs the same hostname. | P1 |
| 25 | Partly: the container job above. | No two-server test. | P2 |
| 26 | Unchanged: Kredo market-values fetches are fire-and-forget (`routes/kredo.py`, `create_task`). | Lost on a deploy. | P2 |
| 27 | Unchanged: data residency and the recovery point are client decisions. Billing's removal takes payments and the wallet out of the RPO question. | Decide residency and the RPO for covers, submissions and the audit trail. | P1 |
| 28 | The importer is unchanged. Backups and a restore drill are #277. | As before. | P1 |
| 29–32 | **Closed by removal** (billing: purchase snapshot, ledger backfill, in-flight purchases, reconciliation). | — | — |
| **33** (new) | Every background job runs on every server. Most are safe to repeat: cover expiry is a compare-and-set per cover; the purges delete by expiry; the weekly summary queues one keyed outbox row per person; the outbox is leased. Access-request retention deletes on every server at once (harmless: the second finds nothing; with #303 each run is also an audit maintenance transaction). | No job lease: N servers do N times the work, and any future job that is not idempotent would act twice. A lease row per job (HA-05a). | P1 (P0 for any job that is not idempotent) |
| **34** (new) | Job health is per process (`core/ops_jobs.py`: "process-local scheduler outcomes"). The cockpit shows the readings of whichever server answers. | A job failing on another server is not seen. Store readings per instance in the operations store. | P1 |
| **35** (new) | The operations collector runs on every server every 5 s and confirms incidents from its own readings (`routes/operations.py`, `core/ops_alerts.Evidence`). | By design per server; check that N servers don't raise N copies of one incident. | P2 |
| **36** (new) | Economy mode (#314, development only): wake-ups are per process. A write wakes only its own server's jobs; the outbox kick is local. | Acceptable (the server that wrote does the work); with two servers in development both wake the database at the shared wake-up. | P2 |
| **37** (new) | Limits are per process: the request admission semaphore (`server.py`, `MAX_CONCURRENT_REQUESTS`) and the pool (`DB_POOL_SIZE`). | N servers × pool must stay under the provider's connection limit; document the budget per plan (HA-04). | P1 |
| **38** (new) | Edge rate limiting moved to a Cloudflare Worker (#361 open: outage policy, shared-IP fairness, quotas). | As #361. | P1 |
| **39** (new, open PRs #301–#310 and their two follow-ups) | The audit work keeps some state per process by design: recording-failure counters and events waiting to be retried live in memory (a crash loses those waiting: #326 for named events). Coordination across servers is in the database: log scans take a try-lock per pass, sealing takes `docstore.lock`, the view de-duplication reads the trail. | No new P0. The retry queue should become durable with #326. | P2 |

## Delta at edf391a

The status of every row in the current code (`fix/audit-findings` at `edf391a`, after #37 RR-1 to RR-21). Functions
and commits are named instead of line numbers, because line numbers drift with every change.

| Row | Status at `edf391a` | Changed by | Remaining gap | Priority now |
|---|---|---|---|---|
| 1 | Unchanged: the Kredo token is still per process. | — | As before. | **P0** |
| 2 | INV numbers are taken inside the generation transaction, so a losing run no longer leaves a gap. Generation is serialised per dealership and period, and the invoice ledger (`core/invoice_ledger.py`) bills each charge once. The scheduler loop now also runs the daily reconciliation and `release_stale_in_flight()`. | `7b40616`, `7c24e40`, `2955c60` | Every loop still runs on every instance with no lease. Duplicate *invoices* are now impossible (ledger), but duplicate e-mails (row 3) and wasted work remain. The per-day marker is not a lease. | **P0** |
| 3 | Unchanged: failed invoice e-mails are retried by every instance. | — | As before. | **P0** |
| 4 | `_recompute_wallet` still takes a session advisory lock. Every lock added by #37 is transaction-scoped (`docstore.lock`): `spend_guard`, payments, refunds, invoice generation. These are safe behind a transaction-mode pooler. | `62fd02e`, `0d4677b`, `ed28901`, `7b40616` | Convert `_recompute_wallet` to a transaction-scoped lock (HA-04). | **P0** |
| 5 | Unchanged: no acquire timeout or query deadline. | — | As before. | **P0** |
| 6 | The catalogue status is the shared database marker (`core.startup.catalogue_status()`); there is no per-process state. Catalogue-dependent writes are gated while it is unverified (`require_verified_catalogue`). | `16dfc40`, `6f8e885` | Still no liveness or readiness endpoint. | **P0** |
| 7 | The importer builds the required unique rules inside its cut-over. Start-up is unchanged. | `33b90e7` | The start-up build is still outside the start-up lock. | P1 |
| 8–9 | Unchanged. | — | As before. | P1 |
| 10–11 | RR-5 changed only the content refresh after a completion (verified fetch only; ownership never removed). | `6588832` | Replay window, receipt before processing, event dedup and reconciliation poll. | P1 |
| 12 | **Resolved.** Payments require an `Idempotency-Key` bound to a payload fingerprint, under a per-key lock. The admin app keeps unconfirmed attempts on the device. | `0e72145`, `0d4677b` | HA-05a generalises `_prior_by_key` rather than writing a second scheme. | — |
| 13 | **Resolved.** Refunds use the same scheme. | `ed28901` | — | — |
| 14 | Push payloads are opaque: only an `event_id`, with details fetched by the signed-in recipient. Devices release themselves with a secret. One binding per device is enforced. | `c939545`, `8d5e108` | No outbox: a crash between commit and send still loses the notification. | P1 |
| 15–16 | Unchanged. | — | As before. | P1 / P2 |
| 17 | **Resolved.** Production refuses to start without a real `PUBLIC_PDF_SECRET`. CI sets a CI-only value. | `cff44f2`, `44f990e` | HA-02 no longer needs this item. | — |
| 18 | `APP_ENV` is validated (an unknown value stops start-up). | `5478566` | Deployment identity, region and HA flags are still absent. | P1 |
| 19–27 | Unchanged. | — | As before. | as before |
| 28 | Staged import, a locked cut-over that replaces only the exported collections, unique rules inside the cut-over, a run lock, and a rollback that refuses to lose later writes. **RR-25 (open, fix `fcf83d9`):** the cut-over's data migrations had changed rows outside the export. | `433896f`, `c5733a7`, `33b90e7`, `edf391a`, `fcf83d9` | A migration tool only. The DR restore path is native PostgreSQL backups (ADR-HA-5). A rehearsal on a production copy is still required before the cut-over. | P1 |
| **29** (new) | **RR-22 (open, fix `7b2e3d0`):** the purchase check took a second pooled connection for its snapshot while holding the spend lock, which could deadlock the pool. It now reads in one statement on its own connection. | `2955c60`, `7b2e3d0` | **Accepted** (review 6115601156). The recompute's nested connection followed as RR-28 (`4e66578`, awaiting re-review). Connection budget: one per purchase. | P1 until RR-28 is accepted |
| **30** (new) | The invoice-ledger backfill pauses invoicing on findings. **RR-24 (open, fix `03f20d7`):** the pause had lifted on a note; now every finding needs a verified resolution, re-verified at sign-off. | `68e9ecb`, `03f20d7` | The admin health view and PR #38 show "invoicing paused" and the findings. | P1 |
| **31** (new) | In-flight purchases expire (sync 60 minutes, CarTrust 7 days), released uncharged. **RR-23 (open, fix `eba1fbf`):** a late completion could still charge; it is now re-authorised under the wallet lock or held. | `2955c60`, `eba1fbf` | Runs on every instance (harmless, compare-and-set); moves under the job lease with row 2. Held reports appear on the operations page. | P1 |
| **32** (new) | **RR-26 (open, fix `8ffdc47`):** a missing catalogue marker failed open in production. **RR-27 (open, fix `9b2ea92`):** reconciliation loaded all history; now bounded pages and a cursor. | `8ffdc47`, `9b2ea92` | Open until accepted. HA-05b's leased job renews between reconciliation months. | P1 |

## Per-server state added on 5 December 2026 (main `351295f`)

Each of these is correct on one server, which is how TradeAPP runs, and each says so in its code. They join the
release gate's list of things to settle before a second replica.

| State | Where | What it holds | With two or more servers |
|---|---|---|---|
| Change versions and the profile cache | `backend/core/live_changes.py` (PR #339) | a counter per audience (a dealership, the cover queue, admins), bumped by writes to cars and covers, and each signed-in user's audiences (15-minute TTL, at most 5,000) | Each server's signal covers only its own writes (the app keeps a baseline per server), so a list reloads late for a write made on another server. Needs a shared change signal (#110). |
| Readiness answer | `backend/core/ops_readiness.py` (PR #348) | one database check per burst, reused for 2 seconds | Harmless: each server checks its own readiness. |
| TransUnion lookup lock and hourly cap | `backend/services/tu_valuation.py` `lookup_lock`, `charge_lookup` (PR #340) | one lock per person, dealership and car while a paid lookup runs; each person's fresh lookups in the last hour (`TU_LOOKUPS_PER_HOUR`, default 40) | Two servers can each pay for the same lookup when the requests arrive together, though a later repeat still reuses the stored quote (`recent_quotes`). The cap is counted per server, so N servers allow N times the cap. |

## Already in place (reuse, do not rebuild)

- Atomic multi-collection writes with audit: `docstore.transaction` (`backend/docstore/__init__.py:112-155`).
- Row locks and per-key serialisation: `find_locked` and `docstore.lock` (`backend/docstore/__init__.py:123-129,609-616`).
- Compare-and-set leases with expiry: `backend/routes/rewards.py:170-183`, `backend/routes/cartrust.py:82-99`.
- Uniqueness enforced by the database: `backend/unique_indexes.py`.
- Rate limits and login lockout in the database, shared across instances: `backend/routes/partner_api.py:164-177`,
  `backend/routes/public_valuation.py:245-262`, `backend/routes/auth.py:303-312`.
- Request ids, audit trail and system log: `backend/governance.py`.
- Fail-closed production checks: `backend/core/config.py:33-41`, `backend/routes/public_valuation.py:193-196`.
- Added by #37 (at `edf391a`):
  - `docstore.read_together()`, a consistent read across collections in one statement on the caller's connection
    (replaced `docstore.snapshot()`, RR-22);
  - `_prior_by_key` in `routes/billing.py`, idempotency keys bound to a payload fingerprint (the reference for HA-05a);
  - `spend_guard`, per-tenant serialisation of a check and its charge;
  - `core/invoice_ledger.py`, a unique charge allocation (the consumer dedup key for the invoice job);
  - `push_direct` events with a device secret;
  - the importer's locked cut-over and its rollback.
