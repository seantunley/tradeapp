# Performance and capacity architecture

**Living reference — v3.0 | 2026-12-09**  
**Inspected baseline:** [main @ 7f4dd8cc](https://github.com/seantunley/tradeapp/tree/7f4dd8cc5cb00583186e71567c43f6e9a03ce164). Code and repository evidence only; no live configuration or test certification. Proposed controls are explicitly identified. See [maintenance index](technical-reference.md).

## Latency model

```mermaid
flowchart LR
  U[User action] --> S[Shell and JS]
  S --> A[Auth and routing]
  A --> E[Edge network]
  E --> B[Backend execution]
  B --> D[Pool and queries]
  B --> V[Supplier or media IO]
  D --> R[Response and render]
  V --> R
```

Separate cold start, auth bootstrap, warm navigation, API, DB and rendering timings. The docstore uses asyncpg pool and query indexes; list screens should avoid fetching full media. The worker caches eligible static assets, never private API responses. Media manifests reduce hot-record payload. Code inspection cannot establish latency or headroom.

| Measurement | Proposed practice |
| --- | --- |
| Cold and warm boot | Measure on representative mobile networks and devices |
| Navigation | Record visible loading duration and whether old content remains useful |
| API | p50/p95/p99, status, endpoint and upstream timings |
| DB | Pool wait, statement time, rows scanned and plan changes |
| Media | Payload bytes, thumbnail vs original and storage latency |
| Capacity | Concurrent requests, jobs, DB connections, CPU, memory and cost per workload |

Benchmark scripts include [bench_queries](../../backend/scripts/bench_queries.py) and [measure_car_open](../../backend/scripts/measure_car_open.py). Establish measured baselines before targets; protect tenant/session cache boundaries. Scale only against identified bottleneck; budget pool per replica and provider cost. See [HA SLOs](ha-slo-and-operations.md), [database](database-architecture.md) and [PWA](pwa-architecture.md). Open performance PRs are not assumed implemented.


## 2. Concrete latency controls and scale limitations
| Layer | Baseline implementation | Config/constraint |
| --- | --- | --- |
| Client navigation | useScopedLoad retains same-scope data, aborts superseded request, skipUnchanged gate | useLoadOnOpen drops stale responses; not every screen necessarily uses it |
| Live change signal | /api/changes opaque scope digest, in-memory profile | TTL 15 min, max 5000; per process, not multi-replica ready |
| PWA | navigation network-first, cached shell fallback; immutable hashed static | worker v2; API bypass; static cap ~150 |
| API concurrency | request admission | MAX_CONCURRENT_REQUESTS default 200, wait 5 s |
| DB | asyncpg pool; GIN and date B-tree; SQL candidate and exact matching | DB_POOL_SIZE default 10, acquire 10 s, statement 30 s, lock 10 s |
| Economy | idle pool min 0, max inactive lifetime 60 s; shared job wake | APP_ECONOMY_MODE; normal pool min 1 |
| List photos | small thumbnail (480 px) and display WebP | PHOTO_DISPLAY_EDGE 1000, PHOTO_DISPLAY_QUALITY 80 |
| Upload | 2 processing slots, queue 16, wait 10 s | PHOTO_UPLOAD_SLOTS default 2, max 8 MiB |
| PDFs | per-key build lock, bounded concurrent builds | STORED_DOCUMENTS_MAX_BUILDS 4, waiting default 16, 30 s admission, 120 s caller wait |
| R2 | bounded concurrency 8, 5 s connect, 30 s read, 3 attempts | MEDIA_STORE and R2 settings; network actual unverified |

## 3. Measurement plan and capacity model
```mermaid
flowchart LR
 T[Browser trace] --> A[Auth bootstrap timing]
 T --> N[Navigation and render]
 T --> E[Edge and TTFB]
 E --> B[Backend and supplier timing]
 B --> D[Pool wait and query plan]
 D --> M[Rows and media bytes]
```
Measure first dashboard auth/checking state separately from first dashboard data, warm screen revisit, filter changes, cover open and PDF. Browser trace: navigation start, shell received, JS execution, authenticated request start/end, data applied, long tasks. API: p50/p95/p99, timeout/error rate, response size; correlate request ID and deployment SHA, never raw personal data. DB: pool utilization/wait, active connections, lock/statement timeout, row/byte scan, index validity, query plan. Use bench_queries.py and measure_car_open.py on controlled fixtures; EXPLAIN (ANALYZE, BUFFERS) executes query so restrict to safe read queries or isolated clone.

Capacity formula: replicas × worker processes × DB_POOL_SIZE plus scripts and other connections; provider pooled endpoint may multiplex. Railway observed 1 replica 2 CPU/4 GB; no measured headroom. Doubling replicas also doubles in-process cache, locks and concurrency; live changes and threat counters require a shared architecture before scaling. For observed lag distinguish cold Neon compute, auth validation, sequential API waterfall, payload size, supplier IO and rendering. Never disable auth or expose private data through a cache to improve speed. Targets should be owner-approved after measured baseline. Tests: test_database_sleeps, test_db_limits, test_open_car_fast, test_car_reads, test_projection_pushdown, test_query_indexes, test_live_changes, client useScopedLoad/reloadGate coverage. No timings collected by this docs commit.


## Edge performance verification

Cloudflare v12 source implements strict anonymous hashed JS/CSS edge-cache eligibility, versioned cache keys, nonfatal cache read/write errors, HTML/service-worker revalidation and API no-store. Actual cache hit ratios and timing not measured. Use X-Edge-Cache with anonymous synthetic asset requests; distinguish upstream latency from PWA and database latency. See detailed Cloudflare reference.

## Live provider evidence — 2026-12-09

See [Neon catalog and recovery configuration](neon-live-catalog-2026-12-09.md) and [Cloudflare Worker and R2 verification](cloudflare-live-configuration-2026-12-09.md). These dated observations supplement the code baseline; R2 migration verification records corroborate the operator-confirmed EU-jurisdiction bucket in the connected account; direct provider bucket/lifecycle inspection remains blocked by the jurisdiction-header limitation, runtime TLS/roles and actual application variable values remain unverified. No restore test or provider configuration change was performed.

## 4. Consistency-aware fast path

[Live change signal](../../backend/core/live_changes.py) watches submissions, cover_offers and cover_declines. Audience set is computed from before/after dealership ownership, agent dealership, all (admin), and queue when a submission is/was cover-open. Cover routes separately signal car owner. Ordinary successful authentication records scoped audiences, session generation and session-valid-from cutoff. The change poll verifies token and checks cached profile; no DB read. Profile expires after 900 s, maximum 5,000 profiles ordered by recency. Changes to user/tenant/group forget profiles (group/dealer change clears all). A monotonically incremented fence prevents an in-flight pre-invalidation authentication from re-inserting stale authorization. Version is random process epoch and first 16 hex chars of salted digest of audience counters. Null means reload through ordinary authenticated list, not unauthorized access or a promise of no changes.

```mermaid
sequenceDiagram
 participant C as Screen
 participant A as Authenticated API
 participant D as Database
 participant P as Scoped change profile
 C->>A: Load list
 A->>D: Verify current scope and fetch
 A->>P: Remember scope with fence
 A-->>C: List and current data
 C->>A: Poll changes
 A->>P: Verify token generation and profile
 alt Profile valid
   P-->>C: Opaque epoch and digest
 else Invalid or expired
   P-->>C: Null
   C->>A: Reload normal authenticated list
 end
 D->>P: Committed mutation bumps scope or invalidates profile
```

Process epoch prevents mistaking restart for unchanged state; each replica has independent counters and cannot report writes on another replica. Do not increase replica count for commercial traffic without shared invalidation and multi-replica testing. Client scope/epoch changes invalidate UI baselines, aborted responses must not update a different tenant's screen; see [useScopedLoad](../../mobile/src/redesign/useScopedLoad.ts), [reloadGate](../../mobile/src/redesign/reloadGate.ts) and [PWA](pwa-architecture.md).

## 5. Resource accounting and profiling

| Work | Main bounded resource | Measurement / failure check |
| --- | --- | --- |
| Auth | bcrypt CPU slots; DB reservation | admission wait, hash duration, failed auth and refusal counts; never profile with real passwords |
| List/cover | pool and candidate SQL; exact matching | rows scanned vs returned, projection bytes, index plan, response decode/render |
| Media upload | 8 MiB request, processing queue, image transforms and R2 IO | uploaded/original/display byte counts, queue saturation, object write failure |
| PDF | builder locks, worker capacity and document retention | queue wait, render duration, size, reused vs built, stale version retry |
| Jobs | persistent outbox batch/lease, scheduler cadence | age of oldest due work, lease recovery, contention, retry cost |
| Provider | request concurrency, quota, network and cache | per-service success/error latency, cache hit, cost and backoff |

Begin with [bench_queries](../../backend/scripts/bench_queries.py), [measure_car_open](../../backend/scripts/measure_car_open.py), and [backfill_list_until](../../backend/scripts/backfill_list_until.py) source inspection. Benchmark against representative synthetic fixture volume, not production; backfill is a mutation, never a benchmarking prerequisite on live DB. Snapshot before/after query plans and exact commit/config, use warm and cold runs, separate client-visible time from backend duration. Compare percentiles with sample count and errors rather than averaging percentiles; account for excluded requests/timeouts. Verify scoped signals and no-store policy under concurrent users and tabs. Capture baseline on same browser/device/network and exercise first load, first authenticated dashboard, repeat navigation, search/filter, vehicle open, cover, report, media and idle/resume; distinguish network/cold compute from sequential client requests. Report trace timestamps, request IDs, counts and bytes without private payload. [Ops telemetry](operations-control-centre.md) explains aggregation, retention and missing-data semantics; its measures are not equivalent to real browser performance.

Capacity budget: normal DB pool size 10 per process means 1 replica/1 worker at most 10 pooled application connections before separate ops/supplier/admin paths; 4 replicas/2 workers would demand up to 80 plus other clients. The observed PostgreSQL max_connections 901 is not a safe concurrency target. Neon CU scaling and Railway memory/CPU limit can dominate long before connection count. Use measured load curves, pool wait and CPU/memory headroom, not connection-limit arithmetic, to approve scaling. No performance target or baseline asserted measured. Recovery if regression: identify release and endpoint, preserve traces, compare plans and config, roll back only compatible revision, rerun synthetic scenario and record restored percentiles; do not disable security or use shared private response caches.

## Invalidation costs and correctness before scaling

Source-verified at `8d65a2cb55aa2265a755c1530d5de4ee97139d50`:
[`live_changes`](../../backend/core/live_changes.py) watches submissions, cover offers
and cover declines. It increments the affected dealership scopes, queue audience and
admin audience; the caller receives an epoch/digest, not a readable global count.
The profile cache is bounded at 5,000 and 15 minutes, with invalidation fences so an
authentication read started before membership invalidation cannot repopulate stale scope.
This saves database reads for known active scope; unknown/null state forces an ordinary
authorized list fetch. It is not shared between replicas.

[`reloadGate`](../../mobile/src/redesign/reloadGate.ts) limits unchanged automatic reads
to a five-minute freshness window. Measure both the lightweight version call and the
avoided list bytes; counting fewer requests alone misses response-size and database
cost. Explicit retries and change signals intentionally reload. A failure clears the
gate rather than freezing a stale list behind a successful historical version.

Before adding replicas, record per-process epoch changes, write/read routing and missed
invalidation behavior under controlled fixtures. A shared signal design or bounded
fallback must be demonstrated, together with database pool and supplier concurrency
budgets. No synthetic timing or load result is supplied by this documentation change.

## Revision history

| Date | Version | Change |
| --- | --- | --- |
| 2026-12-09 | 1.0 | Initial living reference; refresh with relevant changes |
| 2026-12-09 | 2.0 | Engineering configuration, implementation and operational verification expanded |
| 2026-12-09 | 2.1 | Added dated Neon/Cloudflare verification and remaining gaps |
| 2026-12-09 | 2.2 | Rechecked Cloudflare source and corroborated EU R2 destination; documented remaining permission and runtime gaps |
| 2026-12-09 | 3.0 | Added source-grounded implementation, operational verification and recovery contracts |
| 2026-12-09 | Governance review | Added source-specific execution/failure evidence; independent depth acceptance remains pending (#790) |
