# HA gap matrix

Each row is one requirement of the brief (section number), set against the code at `cad8db6`. Evidence and detail are
in [ha-inventory.md](ha-inventory.md); the PRs are described in [ha-plan.md](ha-plan.md).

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

## Already in place (reuse, do not rebuild)

- Atomic multi-collection writes with audit: `docstore.transaction` (`backend/docstore/__init__.py:112-155`).
- Row locks and per-key serialisation: `find_locked` and `docstore.lock` (`backend/docstore/__init__.py:123-129,609-616`).
- Compare-and-set leases with expiry: `backend/routes/rewards.py:170-183`, `backend/routes/cartrust.py:82-99`.
- Uniqueness enforced by the database: `backend/unique_indexes.py`.
- Rate limits and login lockout in the database, shared across instances: `backend/routes/partner_api.py:164-177`,
  `backend/routes/public_valuation.py:245-262`, `backend/routes/auth.py:303-312`.
- Request ids, audit trail and system log: `backend/governance.py`.
- Fail-closed production checks: `backend/core/config.py:33-41`, `backend/routes/public_valuation.py:193-196`.
