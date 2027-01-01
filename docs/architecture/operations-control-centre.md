# Operations Control Centre — engineering architecture

## Development hosting on 31 December 2026

The Cape Town topology labels the tunnel, API, workers, RDS, Valkey and isolated Lago. Gateway, tunnel, application, worker and billing container checks come from a read-only observer. Validate job heartbeats separately. The independent operations database retains incidents. Old Worker analytics and original provider estimates cannot demonstrate current health. The [outside check](../../.github/workflows/uptime.yml) reads only the aggregate signal. After three failed attempts it opens one issue assigned to the owner. It compares the complete list of failures against the last automation report. Changes trigger a comment on the same issue, including a new outage while a drill is overdue. Unchanged results produce no duplicate. Full recovery closes the issue. Check the private panels for details. The alert does not rely on the application's paused mail or copied push devices.

[Current architecture, verification and recovery](../modules/aws-development.md) · [#1653](https://github.com/seantunley/tradeapp/issues/1653)

## Earlier reference and implementation details

> **Historical baseline — 9 December 2026; not yet re-verified against current main (12 December 2026).** Do not treat this reference as a current deployment or business-rule certification. Reconciliation is tracked in [#909](https://github.com/seantunley/tradeapp/issues/909).

**Living reference v3.0 | 2026-12-09 | code [7f4dd8cc](https://github.com/seantunley/tradeapp/tree/7f4dd8cc5cb00583186e71567c43f6e9a03ce164).** Replaces early stages 1–5 WIP description (historical Git history retained). Source inspected, live provider settings separately dated; no actual ops DB provisioning or incident mutation. [HA](ha-plan.md), [audit](audit-and-logging.md), [background](background-processing.md), [API](api-architecture.md).

## Recon research review (#1414)

Administrators open `?view=recon-review` to compare a candidate with its dated sources, then approve or reject the displayed revision. A provisional market average may already be visible. Rejection excludes it from subsequent lookups. Refresh after a conflict. A decision records a governance event. **Recently decided** lists the newest 20 decisions of the last 30 days that still apply; Withdraw puts one back in the queue, stops an approved price at once for every dealership and buys no search (#1614). The separate owner-only running costs view groups research and photo usage independently. See [recon estimates](../modules/recon-estimates.md).

## 1. Runtime and failure domains

```mermaid
flowchart TD
 U[Admin operations cockpit / NOC] --> A[FastAPI operations routes]
 A --> C[Local collector and evidence tracker]
 C --> M[Per-process API and provider meters]
 C --> D[(Business database probe)]
 C --> J[Background job registry]
 C --> T[Certificates and health probes]
 C --> S[(Optional separate ops PostgreSQL)]
 S --> L[Incident lifecycle and history]
 L --> O[Durable alert outbox]
 O --> W[Trusted alert receiver]
 X[External watchdog / uptime] --> H[Live and ready]
 Y[On-call status token] --> Q[Limited status route]
 Q --> S
 A --> G[Business DB admin and operator recheck]
 A -->|Operator opt in| B[Local database timings]
 J -->|Tracked workload| B
 D -->|Existing probe waits| B
```

Operations is not separate deployed monitoring service by default. Local snapshot always available when authenticated app and collector work; optional shared store provides durable history/incidents/actions/alerts, independent status route. Normal admin authentication depends on business DB; outage can make cockpit unreachable. /status uses dedicated token and ops store, but still shares API host/network/origin gate. External watcher remains needed. Do not enable HA based solely on dashboard. Shared-store deployment is not independently verified. No separate ops DB or receiver claimed.

| Component | Source and responsibility |
| --- | --- |
| Collector | [operations.py](../../backend/routes/operations.py): local snapshots, jobs, probes, history, publish |
| Store | [operations_store.py](../../backend/core/operations_store.py): pool, schema/privilege and independence gates, transactional incidents, retention |
| Lifecycle | [ops_lifecycle.py](../../backend/core/ops_lifecycle.py): open, escalation, clear, handover, reopen and retire |
| Evidence | [ops_alerts.py](../../backend/core/ops_alerts.py): threshold evaluation, distinct observations and confirmation |
| Telemetry | [ops_telemetry.py](../../backend/core/ops_telemetry.py): bounded route/provider meters, histogram |
| Catalogue | [operations_catalogue.py](../../backend/core/operations_catalogue.py): dependency nodes, switches, status source |
| Probe configuration | [operations_registry.py](../../backend/core/operations_registry.py): trusted health endpoints |
| Insights | [operations_insights.py](../../backend/routes/operations_insights.py): endpoints, flows, topology, database, encryption |
| Thresholds | [operations_thresholds.py](../../backend/routes/operations_thresholds.py): persisted values, revision, fallback |
| Readiness/status | [operations_status.py](../../backend/routes/operations_status.py), [ops_readiness.py](../../backend/core/ops_readiness.py) |
| Operator | [ops_operator.py](../../backend/core/ops_operator.py): role/session and recent strong auth |
| Alert delivery | [ops_outbox.py](../../backend/core/ops_outbox.py): claims, ordering, retry, replay |
| UI | [operations feature](../../mobile/src/features/operations/): snapshot, NOC, insights, incidents, security |
| Menu timing | [navigationPerformance.ts](../../mobile/src/utils/navigationPerformance.ts): one attempt per menu press; a web click with a key held is not counted (#952) |

## 2. Shared database schema v5

[operations_schema.sql](../../backend/operations_schema.sql) explicit migration against dedicated ops database with migration role. BEGIN, advisory xact lock tradeapp-ops-schema, create/upgrade tables/indexes, namespace UUID if absent, schema_version=5, COMMIT. No automatic schema application at server startup. Do not run against business DB. Back up ops separately and verify migration privilege before executing. No FK constraints in inspected SQL; incident linkage is logical.

| Relation | Primary key and fields | Lifecycle |
| --- | --- | --- |
| ops.snapshots | instance text PK, observed_at timestamptz, payload jsonb | latest snapshot upsert per instance |
| ops.incidents | id text PK, instance/service/severity/message, opened_at/last_seen, acknowledged_at/resolved_at/notified_at/last_attempt, handed_over_at/unconfirmed_since, host/successor | active unique (instance,service) partial where unresolved; last_seen index; resolved retained90d |
| ops.actions | id identity PK, incident_id, actor_id, action, at default now, reason, actor_email | operator/history trail; no collector retention stated |
| ops.history | composite PK instance,observed_at, payload jsonb | minute summaries; time index; 7d retention, read cap20,000 |
| ops.alert_events | id identity PK, incident_id/kind/severity/service/instance/message, created_at, attempts default0, next_attempt default now, claim_token, sent_at/dead_at/replayed_at | due partial index, incident/id index; sent30d, dead90d retention |
| ops.operator_actions | action_id text PK, kind, actor_id, reason, result jsonb, at | stable id outcome reconciliation for cross-DB actions |
| ops.meta | key text PK, value text | schema_version and persistent namespace |

```mermaid
erDiagram
 OPS_INCIDENTS ||--o{ OPS_ACTIONS : records
 OPS_INCIDENTS ||--o{ OPS_ALERT_EVENTS : emits
 OPS_SNAPSHOTS ||--o{ OPS_HISTORY : samples
 OPS_SNAPSHOTS ||--o{ OPS_INCIDENTS : reports
 OPS_META ||--o{ OPS_ALERT_EVENTS : namespaces
 OPS_OPERATOR_ACTIONS }o--o{ OPS_INCIDENTS : changes
```

Diagram logical links only; not SQL FK declaration. Store INSTANCE UUID per process, STARTED UTC, host/pid/region/version identity; clock offset estimated using DB now at connect to interpret handover. asyncpg pool min1/max2, connection/command timeout3s, acquisition2s. Production verify TLS required. URL comparison first, then actual server start/address/port/database comparison to detect alias/pooler. independence separate/same_server/same_database/unknown; same database refused. Same server different DB allowed normally but not independent failure domain; economy requires verified separate compute, rejects other state until deliberate restart. Schema gate verifies USAGE, meta version>=5, expected columns, namespace and SELECT/INSERT/UPDATE/DELETE on six WRITES tables (including actions/operator_actions); old document's INSERT/SELECT-only actions grant conflicts with actual current gate. Recheck every600s or failure; older/incomplete/unreadable refuses writes/sends. Use least privileges consistent with actual gate; stronger append-only role policy requires code change. Pool close3s then terminate. Publish transaction lifecycle advisory lock ops.lifecycle; upsert snapshot, history, incident changes and alert events. Prunes at most once/minute; resolved history/alerts as above. No all-or-nothing transaction between business and ops DB.

## 3. Collection and telemetry

The administration overview shows VIN reports for the monthly count and VIN reports by type for its breakdown. The dealer menu uses the shorter Reports label. Both read the same monthly report data as before. They do not count visits to the renamed menu or Trust Report previews.

Collector normal ~5s plus work, 20s stale heartbeat when another collector active. Economy mode avoids waking business DB for routine background probes, cached settings or explicit on-demand reads; missing/last-known source not measured healthy. Snapshot includes instance/deployment, DB metrics, API request rate/errors/latency, jobs, probes, disk, TLS, services, local incident candidates, shared state and controls. API read snapshot calls collect(), shared read available/not_configured/schema_outdated/failed; shared controls read_only unless available. One slow minute can be note on API card while collector still confirms incidents. History minutes for trends, per-process observed metrics, not global SLA. Database size current PostgreSQL DB not tenant; latency includes acquire; cumulative DB counters not per-second unless derived; missing is unknown.

[ops_telemetry.py](../../backend/core/ops_telemetry.py): minute buckets rolling WINDOW=15, MAX_KEYS=400, RATIO=1.04 logarithmic histogram, percentiles approximate within2%, counts exact within retained instrumented samples. Server middleware records registered template only and method (unmatched marker), excludes /api/operations from module/endpoint meter; never labels arbitrary user path/ID. Outbound instrumentation wraps httpx.AsyncClient calls by classified provider hostname, timed to response headers; not proof of every SDK/S3/network call or full body download. Provider latency and failure need sample volume, do not equate absence of calls with healthy. Topology catalogue includes web/mobile, edge, API/jobs, DB/replication/secondary/backups/storage, authentication/webhooks, vehicle providers, email/push/AI, external monitor/deployments. Node depends_on edges; planned if switch absent, unknown if not monitored. OutVIN credentials setup distinction. Register new service in catalogue and switch env list/example; configure only approved nonbillable probes. Edge catalogue uses CLOUDFLARE_ZONE_ID switch; current Worker without verified zone may show planned even though edge exists. Do not infer managed WAF from node.

### Thresholds (code defaults, not observed overrides)

| Metric | Warning | Critical | Worse direction / permitted range |
| --- | ---: | ---: | --- |
| api_p95_ms | 500 | 800 | higher; 1–60000 |
| api_error_rate | 0.01 | 0.05 | higher; 0–1 |
| provider_error_rate | 0.02 | 0.10 | higher; 0–1 |
| provider_p95_ms | 2000 | 5000 | higher; 1–120000 |
| db_latency_ms | 200 | 500 | higher; 1–60000 |
| db_connections_pct | 70 | 90 | higher; 1–100 |
| db_size_pct | 70 | 85 | higher; 1–100 |
| db_cache_hit | 0.95 | 0.90 | lower; 0–1 |
| disk_pct | 80 | 90 | higher; 1–100 |
| waiting_locks | 5 | 20 | higher; 1–10000 |
| query_seconds | 30 | 120 | higher; 1–86400 |
| cert_days | 21 | 7 | lower; 1–365 |

Not every warning/critical threshold pages; ALERTING set and evaluate function decide. Store business collection operations_settings id=thresholds, values map, revision, updated_at/by. Read cache 30s, query timeout1s, fallback last_known/defaults with age/revision. Economy allow_db=false does not refresh cache. PATCH requires operator with recent strong auth, finite levels, known names, ranges and correct warning/critical direction; reason >=5 max300, revision>=0; null resets one metric. Advisory operations.thresholds + locked operator confirm, compare revision 409 stale, update and governance event transaction. Return new revision and effective thresholds; other process cache refresh within30s. Do not assert live configured values.

### Database timings (14 December 2026, #112, #129 and #926)

For an authenticated security operator, request
`GET /api/operations/snapshot?database_timings=true`. The route reads local memory
after collection. The optional object stays out of ordinary polling and the shared
store. The request itself still uses the existing admin and database checks.

| Output | Meaning |
| --- | --- |
| `started_at`, `observed_at`, `last_at`, event `at` | Epoch seconds. A restart resets the meter. |
| `rows` | One row per fixed workload and call over the current partial minute and previous 14 minutes. No row means no observed completion in that window. |
| `attempts`, `timeouts`, `errors`, `cancelled` | All completions, client deadlines, other failures and task cancellations. Separate `query_cancelled` and `lock_unavailable` counters identify PostgreSQL states 57014 and 55P03. |
| `p50_ms`, `p95_ms`, `p99_ms`, `total_ms`, `max_ms` | Log-bucket percentiles and elapsed client time across successful and unsuccessful calls. Sub-millisecond percentiles round to one decimal place. |
| `returned_rows` | Audit candidates returned by the lookback or reconciliation query. The count excludes rows that PostgreSQL examined and discarded. |
| `recent_connections`, `recent_acquire_failures` | Last 16 physical connection attempts and 16 unsuccessful pool or table checkouts since process start, potentially older than the histogram window. |
| `dropped_since_start` | Observations lost to meter errors or invalid labels. An error in measurement leaves driver results and cleanup intact. |

`connect` can overlap `acquire` or `table_acquire`. The `lookback` and `reconcile`
fetches are also counted as `query`. Compare these with the [pool contract](database-architecture.md)
and the [job schedule](background-processing.md). A connection attempt alone does
not prove a provider cold start. No query logs, request identifiers or new database
polls are needed.

## 4. Incident evidence and lifecycle

MIN_CALLS=20 or MIN_FAILURES=5 for rate, MIN_FOR_LATENCY=5, MIN_TO_CLEAR=5 successful observations context; CONFIRM=2 distinct failing/good observations; freshness900s, cert7200s. Same observation never counts twice; stale resets confirmation. DB failure P1, DB latency P2, TLS policy fail P1, API/provider/job/probe failures evaluated by scope; unknown cannot resolve incident. Evidence state process-local. Collector produces candidate and clear maps, shared store persists confirmed transitions. A replacement can take over a shared service. Disk, database pool and API incidents stay with the reporting instance or a successor on the same host, with one exception after a release (below). Scheduled jobs have the narrow handover rule below. Do not treat lack of traffic as recovery. A supplier with few calls rarely has five in one reading, so its good calls are added up until there are five with none failed in between, over at least two readings (#1499).

```mermaid
stateDiagram-v2
 [*] --> Candidate
 Candidate --> Open: Two distinct failing observations
 Open --> Open: Seen again or escalated
 Open --> Acknowledged: Operator note
 Acknowledged --> Acknowledged: Still failing
 Open --> Unconfirmed: No fresh evidence
 Acknowledged --> Unconfirmed: No fresh evidence
 Unconfirmed --> Open: Confirmed failing
 Open --> HandedOver: Instance replaced
 HandedOver --> Open: Eligible successor adopts
 HandedOver --> Resolved: Eligible successor confirms recovery
 HandedOver --> Resolved: Sole replacement confirms a newer job success
 Open --> Resolved: Two good observations
 Acknowledged --> Resolved: Two good observations
 Unconfirmed --> Resolved: Confirmed recovery
 HandedOver --> Retired: Operator confirms stopped
 Resolved --> Open: Reopen within 15 min
```

**After a release (#1499).** A release moves the server to another machine, so a slow API, disk or connections incident used to stay open for good. The only server still reporting now takes over what a clean shutdown handed over. If the fault is still there, it continues the same incident with no new page. If not, it closes the incident on its own two good readings, once five minutes have passed since the hand-over. A server that crashed never handed over, and with a second server still reporting nobody takes over: both wait for an operator as before. A fault left by one server and the same fault seen by a running one count as two, so the second is told.

Acknowledgement is metadata on unresolved row, not silencing; unconfirmed/handed-over also flags not independent physical enum. Repeated fail updates last_seen/severity/message, escalated on P1 worse than P2; adopt earliest eligible handed-over row without new page unless worse; reopen within15min by shared service or local same instance/host; else new UUID row and opened event. clear updates eligible unresolved rows, resolved event. hand_over flags and actions; heartbeat resolved separately. retire closes unresolved incidents for confirmed stopped instance(s), records actions and retired events; never restarts server. Every notify-worthy transition appends ops.alert_events in same lifecycle transaction. No new alert just because an operator acknowledges.

### Durable alert dispatcher

Batch10, lease60s, attempts counted at claim, max12, deadline15s, per HTTP timeout3s, no redirects. Earliest unsent/nondead event per incident, severity/id order across incidents, FOR UPDATE SKIP LOCKED; claims token and next_attempt. POST receiver Bearer + Idempotency-Key=ops-namespace-id-created_at_microseconds. Payload id,event,incident,service,severity,message,instance,sequence,occurred_at,replayed. Mark sent only 2xx under same token; fail exponential30s to3600s, dead letter; untried deadline rows refund attempts. At least once, receiver must dedupe and order by sequence. Replay oldest dead resets attempts, marks replayed_at, history not new current status. Health pending/dead count and oldest age. No configured webhook proof. While no webhook is set, events older than two days are removed with the rest of the retention, so the first run after setting one does not send the whole history as new (#1499). See [background](background-processing.md).

## 5. API access and operator action contract

All below under /api/operations. Admin reads require current app session, except dedicated live/ready/status.

| Route | Contract |
| --- | --- |
| GET /live | {status:alive}; process only, no DB |
| GET /ready | 200 ready or 503 not_ready; startup, draining, writable DB, required users/dealerships/submissions tables, guarded no-row UPDATE rolled back; cache and deadline2s (economy diagnostic budget can extend; economy mode on the development stage reuses a good answer for six hours, #1577, but the Operations diagnostics never reuse a finished answer, only a check already running) |
| GET /status | OPS_STATUS_TOKEN >=24 chars, constant-time comparison; missing/short404, bad401, separate ops store only; 503 unavailable; no topology/settings |
| GET /snapshot | Local snapshot plus shared status/controls |
| GET /history?hours= | 1–168h, minute points |
| GET /incidents | open/resolved, 100/page, paired before_seen/before_id, 422 if one absent |
| GET /incidents/{id}/actions | Action history |
| GET /endpoints, /flows | minutes1–15, bounded metrics |
| GET /topology | Catalogue and measured/planned/unknown source |
| GET /database | Database diagnostics and fingerprinted queries, no raw SQL/value disclosure intended |
| GET /encryption | Database TLS, certificates, application security/visitor-IP evidence |
| GET /thresholds | Effective levels, revision and change permissions. Desktop requests `workflows=true` for ten additional level pairs. |
| GET /thresholds/history | Admin with security operator grant. Last ten threshold changes, private and uncached. |
| PATCH /thresholds | Recent strong operator, reason and optimistic revision |
| POST /incidents/acknowledge | Operator, note3–500, current session locked recheck; no recent-step-up requirement stated for this route; 409 already ack/resolved/missing |
| POST /incidents/close-retired | Recent strong operator, reason, incident/instance/action ID |
| POST /incidents/retire-stopped | Recent strong operator, reason and deduplicated instance list; all still stopped or refuse |
| POST /alerts/replay-failed | Recent strong operator, bounded replay with reason/action ID |
| GET /operator-actions/{action_id} | Admin reconciliation of known result |
| GET /remediation | Admin. Kill switches with who pulled them and why, operators an incident can go to, Railway links, and whether this session may act (#96) |
| POST /switches/{name} | Recent strong operator and reason. Pull or release `live_listings` or `threat_enforce`; 409 when already in that state (#96) |
| POST /queries/{pid}/stop | Recent strong operator and reason. `cancel` or `terminate`, only while that pid still runs the exact execution the console showed (`execution_id`: connection start, statement start and statement id, keyed), checked again in the signalling statement itself; 409 otherwise or when the database refuses (#96) |
| POST /incidents/assign | Recent strong operator and note. Assignee must be a usable operator; recorded as an `assign` action on the incident (#96) |

ops_operator uses admin + security_operator and strong authentication within600s for destructive controls; confirm current locked account/session at operation. Two databases cannot commit together: actor lock in business transaction while ops action occurs, ops.operator_actions records result same action transaction, business audit separately. 10s overall retire/replay deadline, timeout504 unknown result; lookup action id before retry, 409 if server reports again/no open incident. No provider rollback/failover/maintenance execution authorized by these controls. Acknowledgement in ops actions retains actor email/note. Do not equate an admin UI affordance with server authorization. Dedicated status token does not bypass origin gate; use intended edge or approved on-call channel.

### Dealer timing dimensions (#990)

The sampled client performance report now accepts desk_access, desk_receiving, desk_giving and market_search. The API timer includes response consumption. Search terms, submission IDs and pagination cursors never become dimensions. The existing server and client switches are still required, and samples remain local to the instance for the existing fifteen-minute window.

### Market timing access (#982)

A security operator can add `?market_timings=1` to GET /api/operations/endpoints. The additional rows cover authorization, search bookkeeping, catalogue reads and waits, the overall search and actual source reads. Each key is fixed. Rows contain counts, status groups and latency percentiles for the selected one to fifteen minutes on this instance. Ordinary polling and other roles receive no additional payload.

## 6. UI and operational workflow

OperationsScreen orchestrates admin web cockpit; NocWall, OverviewView, DatabaseView, EndpointsView, PerformanceView, IncidentsView, TopologyView, TrendsView, SystemView, ProtectionView, SecurityView, ScanView, ThresholdsView, ControlsView, RunbooksView and ConfirmAction. [useOperationsData.ts](../../mobile/src/features/operations/useOperationsData.ts) snapshot poll5s after request; history/deployment60s; normal request timeout8s (economy adjusted); hidden snapshot tab checks2s until visible; cancellation on cleanup; failure preserves last data marked stale, not healthy; manualMonitoring stops repeat in economy. useSecurityData and noc/useInsight handle separate data channels. UI action IDs and refresh/reconcile known outcomes; backend remains authority. Runbooks are guidance, not automatically executed. Database/insight responses distinguish unknown/failure and measurements. No shared ops store -> controls read-only. Source UI inventory not screenshot verification.

### Operations module delivery (#989)

On web the operations route can load the view separately from the initial dealer application. It continues to check the role and runs the existing operator data hook only with admin access enabled. The first view renders with current props. A failed code load offers a retry. The module cache contains no polling result or access decision.

## 7. Configuration and provisioning

| Setting | Purpose / evidence |
| --- | --- |
| OPS_DATABASE_URL | Separate PG store; deployment unverified |
| OPS_STATUS_TOKEN | Dedicated secret >=24; not verified |
| OPS_EXPECTED_INSTANCES | Expected count; deployment values private |
| OPS_HA_ENABLED | Catalogue switch, name present; not proof HA |
| OPS_HEALTH_ENDPOINTS | JSON trusted service IDs to safe nonbillable HTTPS |
| OPS_ALERT_WEBHOOK_URL/TOKEN | Trusted receiver, never arbitrary URLs |
| OPS_API_HOST / OPS_TLS_HOSTS | Certificate/probe hosts; source variable names |
| CLOUDFLARE_ZONE_ID | Topology switch; provider configuration private |
| OPS_BACKUP_STATUS_URL / OPS_EXTERNAL_MONITOR_URL | Catalogue planned/enabled switches, not proof health |
| APP_ECONOMY_MODE | Cost-aware schedule; deployment values private |
| OPS_WATCHDOG_TARGET | External script target, not deployed by app |

Use [configuration register](configuration-register.md) for complete names and defaults. Create dedicated database in approved failure domain, separate migration/runtime roles, apply SQL explicitly, verify expected schema/grants/namespace/TLS/independence, set env via hosting, deploy and verify shared_status. Use separate credentials across environments. Configure receiver dedupe and external monitor. Do not point ops URL at business DB; don't make actual changes to existing infrastructure without reviewed request. Existing [watchdog script](../../backend/scripts/operations_watchdog.py) has bounded process-local queue; verify external deployment independently. GitHub uptime is independent scheduled backstop, not SLA. Provider zone/WAF, R2 and independent backup status unknown; no new live probe or mutation.

## 8. Runbook and acceptance

| Symptom | Verify and safe next step |
| --- | --- |
| Snapshot unavailable | Check external live/ready, the `readiness` lines in the system log (they name the failed check, #1576), API host, business DB auth; use dedicated status path if configured |
| Shared schema_outdated | Inspect schema/grants and independence read-only; apply reviewed migration to correct DB, never primary. The notice on Incidents gives the server's own reason (#1499); it used to say that `OPS_DATABASE_URL` was off |
| Unknown or stale | Check sample age and source; lack of traffic not recovery; obtain fresh safe observation |
| DB pool/latency | Distinguish cold start, pool wait, query time, locks, max connections; no raw credential/SQL values in logs |
| Certificate/TLS failure | Verify approved host, expiry, trust chain, app client verification separately |
| Stopped server incidents | Confirm instance replaced and successor eligibility; operator retire with reason only when actually stopped |
| Action timeout504 | Lookup action_id, reload state, reconcile; do not blindly repeat |
| Alert backlog/dead | Receiver availability/auth, oldest pending, sequence/idempotency; fix receiver before reviewed replay |
| Threshold conflict409 | Reload latest revision and re-evaluate intended change |
| Audit/scan failure | Use governance health and finding coverage, preserve anchor, don't clear evidence |

Tests: schema version/grants, same DB alias and economy independence refusal, stale heartbeat/handover local vs shared, distinct confirmation and unknown, lifecycle transaction alert enqueue, receiver replay/idempotency, duplicate and expired operator actions, revoked operator in flight, threshold revision/validation, dedicated status without primary, readiness during draining/read-only/schema failure, UI stale preservation, safe diagnostics, external recovery. [Test inventory](testing-and-quality.md). No new CI, restore or live alert test performed. Do not certify production/HA until measured external monitor, separate store and receiver, failure/recovery drill and deployed values verified.

### Sign-in timing evidence (#962)

A security operator can request GET /api/operations/flows?sign_in_timings=1 with a window of one to fifteen minutes. Fixed stage names distinguish admission, reading the account, checking the password, account status, issuing the credential, clearing limits and auditing, and assembling the profile. These stage counts describe work attempted. A completed password comparison alone says nothing about authentication success. No input or account identifier is included.

## Dedicated module contracts

[Scan telemetry](licence-disc-scanning-architecture.md); [AI report jobs](ai-processing-architecture.md). See these source-depth references for module-specific configuration, state, APIs, concurrency and acceptance conditions.

## Dealer impact and topology (#1043)

Source review on 14 December 2026 against base `0f57c88` and the changes in #1043. The following replaces earlier descriptions of dashboard polling, data flows and acknowledgement. It describes code. It does not certify the deployment, provider settings, recovery readiness or notification delivery.

```mermaid
flowchart TD
  A["Admin console"] --> B["Snapshot"]
  A --> C["Worker panel"]
  A --> D["Incident pages"]
  B --> E["Existing health checks"]
  B --> F["Local counters"]
  B --> G["Incident store"]
  D --> G
  C --> H["Server cache"]
  H --> I["Cloudflare analytics"]
  F --> J["Workflow windows"]
  F --> K["Topology and traffic"]
  L["Storage SDK"] --> F
  M["API and HTTP clients"] --> F
```

### What the operator can conclude

| Signal | Source and window | Interpretation |
|---|---|---|
| Sign-in | Login, passkey options and verification, MFA verification and enrolment POSTs | One attempt can make several calls. The route shortcut opens login only. Authentication refusals appear under 4xx. |
| Home | First screen commits on web, iOS and Android with a successful or failed outcome | Optional sampling, visible only to a security operator. Excludes warm visits and cancelled loads. No server latency threshold applies to a device. |
| Get Cover and Give Cover | Submission creation and cover placement POSTs | A request count cannot establish how many vehicles or dealers were affected. Confirm whether the write completed before any retry. |
| Photos and Trust Report | Photo upload POSTs and PDF requests | Compare with file storage. Shared storage traffic has no per-report attribution. |
| Service map | Declared `depends_on` edges and measured provider families in `core/operations_catalogue.py` | Dashed links are relationships. Solid links have observed calls in this process. The probe measures database connectivity. Client channels remain unattributed. Services lists the whole catalogue including planned components. |
| Traffic | One clock for the process, 5 or 15 minutes including the current minute | Provider failures include no response, 5xx and HTTP 401, 403 and 429. Other HTTP 4xx responses are answers. File storage measures a complete SDK call. The API health label uses its last completed minute. |
| Worker | One configured script over the last 15 completed minutes in its own provider clock | Requests, Worker errors, subrequests and p99 CPU in milliseconds. Provider analytics can lag. Worker errors exclude application failures returned as normal HTTP responses. No assertion of global origin coverage, cache hit rate or end-to-end latency. |

`core/ops_workflows.py` selects six fixed groups. The API meter and opt-in client meter keep per-minute group counts and merged logarithmic histograms for two 15-minute periods plus the running minute. Route-level retention stays at 15 minutes. p95 needs 20 observations at the displayed granularity, so a window can have a value while individual points show gaps. A restart makes the first partial minute unknown. The previous value requires both windows to be complete. API thresholds apply to server failures and p95. These colours are diagnostic. They never open incidents or change the two-reading confirmation policy.

The Authentication node and Sign-in row both use `ops_workflows.assess`. Below 20 requests, suppress p95. A slow success alone leaves health unknown, one to four server failures prompt a check and five failures allow a rate assessment. The worse result wins when an independent HTTPS probe is configured. The map includes the running minute, while Overview uses completed minutes. Compare the same traffic before interpreting a difference.

Home counts failed client samples even at low volume. It prompts a check only with at least five failures and a failure rate at or above the configured API warning rate. It never grades device latency against backend targets. Provider cards use inclusive warning and critical thresholds for both failure rate and p95. For example, at the default 5,000 ms critical limit the card reads Critical even with zero failures. The provider paging rule still depends on failures and confirmation.

### Desktop inspection and workflow overrides (#1166)

The web console at 1,000 px and wider opens on Overview. The header retains all three wall launchers, subject to the existing security feature flag. Selecting a dealer row opens Inspect with its original workflow key. Traffic and release links preserve the server and SAST interval for comparison. The inspector shows the completed window, previous p95, chart gaps, failure counts and the limits used for that measurement. The service ring counts measured services separately from unknowns. In economy mode Refresh requests a new reading. Review setup explains the missing store or webhook without treating a configured destination as confirmed receipt.

`views/ResponseHistory.tsx` separates servers and aligns the previous 15 or 30 minutes to the same horizontal scale. The one-hour view uses the whole available hour. `views/DesktopPlot.tsx` splits lines at missing values or gaps over 90 seconds. Only measured values appear in the traces. `useOperationsData.ts` requests workflow rows while Thresholds is visible on desktop, with the same reuse boundary as Overview. A view change, server switch, sampling grant change or explicit refresh invalidates local reuse. The live wall keeps the existing aggregate API rules. The map also continues to use those aggregate thresholds.

```mermaid
flowchart LR
    A[Shared API threshold pair] --> B{Workflow override stored?}
    B -->|No| C[Inherit current API pair]
    B -->|Yes| D[Use stored pair]
    C --> E[Grade completed workflow window]
    D --> E
    E --> F[Desktop overview and inspector]
    A --> G[Existing collector and wall rules]
```

For each of `sign_in`, `get_cover`, `photos`, `trust_report` and `give_cover`, the settings keys are `workflow_<name>_p95_ms` and `workflow_<name>_error_rate`. Each inherits the corresponding API pair independently. A PATCH value containing warn and crit pins that pair. A null value removes the override, including when the same transaction changes its API parent. The response names the parent in `inherits`, reports `overridden` and returns the effective parent as `default`. Error rates are fractions. The alert flag remains false for every workflow pair. The underlying global rules, optional Home sampling and the three wall surfaces are unchanged.

On the desktop Thresholds page, the last completed minute supplies API readings and the highest observed provider values. These are context for tuning. Provider incident evaluation uses independent five-minute blocks. Workflow rows with incomplete windows have no comparison reading. An explicit diagnostics request reads the existing database and encryption endpoints for plan capacity, disk, locks, query duration and certificate expiry. They are timestamped, and a failed read leaves missing values blank. Opening change history reads only threshold audit events for the operator, newest first, with actor, reason, revision and before/after pairs. A missing stored pair means default inheritance. No new collection, index, polling loop or supplier request is required. A changed revision blocks editing until the draft is discarded. After a timeout verify the stored revision before retrying.

Verification on isolated PostgreSQL 18 covers inheritance, override removal, audit projection, role checks and unchanged wall grading in `backend/tests_docstore/test_operations_insights.py`. The UI tests in `mobile/__tests__/operationsNoc.test.tsx` exercise resets, on-demand history and missing data. In a local five-workflow fixture with 20 requests per workflow per minute, the JSON workflow result grew from 4,318 to 4,733 bytes. Five batches of 100 reads including serialisation took a median 0.62 and 0.59 ms per read respectively. These are local costs. See [overview](../design/operations-1166/overview-1440.jpg) and [inspector](../design/operations-1166/inspect-1440.jpg) for desktop comparisons with synthetic data.

### Investigation and incident lifecycle

Start with the named workflow and open its endpoint, topology, releases or the relevant runbook. The investigation banner retains sample count, failures, p95, server and SAST interval. Subsequent panels are live and may come from a different process. Use the server labels to check comparability. A nearby release is evidence to investigate, not proof of cause.

The highest severity wins across workflow warnings. During investigation, a service-only snapshot leaves workflow health unassessed. Return to Overview for a fresh workflow reading. An omitted measurement cannot confirm recovery.

Open counts use `shared.open_total` even when the snapshot contains only the newest 100 records. The green "No open incidents" needs a live reading with its history answering; until then the register says that it is loading or could not be read (#1499). "Opened" has its date. The list requests keyset pages when open rows exceed that cap, and always for resolved history. `core/ops_reads.py` limits the page first, then reads each row's latest delivery and acknowledgement using `ops_alert_events_incident` and `ops_actions_ack`. [Install the second index on existing stores](deployment-and-release.md#operations-console-rollout-1043) to avoid repeated scans. New activity can move a row during paging. Return to page one and refresh to reconcile. Live observations outside the snapshot are labelled separately. A webhook acceptance, a human acknowledgement and a resolution are distinct.

The acknowledgement form posts `note` (3–500 trimmed characters), retains the draft on refusal and displays the outcome on both entry screens. Include the owner, action and next update in the note. This is a human handover, with no scheduled reminder. Only a security operator with the operations store available sees the active control on the new server. The server still checks the session and role transactionally. Retirement continues to require a reason, recent strong authentication and a valid target.

### Traffic, failure and recovery

The overview keeps a five-second snapshot cadence in automatic mode. Reuse the completed workflow window until the minute changes, and discard it on a server or sampling-grant change. The topology view asks for a single enriched snapshot every ten seconds. A legacy server uses separate five-minute topology and flow reads. History runs only for Overview and Performance. Web releases run only for Infrastructure. The wall reads a five-minute map and a 15-minute API series in one ten-second snapshot cycle. It reuses completed workflows like Overview. Hidden views suspend recurring reads. Manual mode reads on opening a view or on request. A failed poll preserves the last observation with an unknown-current-health warning. A reading also expires after 30 seconds in automatic mode or five minutes in manual mode.

In Topology, open the Worker panel explicitly. The wall includes Worker analytics on entry. `core/ops_edge.py` uses a fixed HTTPS endpoint, a four-second deadline and a process-local, single-flight 60-second cache keyed by a digest of the configuration. An empty integration, invalid settings, a rejected response and an empty result have separate states. The console receives no raw provider error, account identifier, token or event log. Worker analytics never participate in readiness, paging or the collector. See the [configuration register](configuration-register.md) for setup and the [release procedure](deployment-and-release.md) for removal.

Infrastructure shows configuration checks for operators. Verify actual alert receipt, backup restoration and external reachability independently. Optional Console traffic measures completed dashboard reads locally by view. It records counts, failures, elapsed time and an estimate of decoded JSON bytes where supported. It never retains response bodies or sends measurements elsewhere. Leave Operations to discard them.

## NOC wall (#1050)

The [Operations screen](../../mobile/src/features/operations/OperationsScreen.tsx) groups Operations NOC, Security NOC and Billing NOC in the header. Selecting Operations NOC opens the board with persistent panels. Closing any wall returns to the previous tab unless the operator chooses a specific destination. [NocWall](../../mobile/src/features/operations/NocWall.tsx) owns authenticated calls. It passes selected readings and bounded actions to the [display](../../mobile/src/features/operations/wall/WallSurface.tsx). The display runs as part of the web app or as a bundled local view on native platforms. It holds no session credentials.

```mermaid
flowchart TD
  A["Operations admin"] --> B["Wall host"]
  B --> C["Admin snapshot"]
  C --> D["Topology and API traffic"]
  D --> N["Process-local source counters"]
  N --> O["Web and native API calls"]
  O --> Q["Five peak web routes"]
  D --> R["Product calls and last success"]
  S["HTTP attempts"] --> R
  S --> T["Host totals per complete block"]
  T --> U["Provider incident evaluation"]
  N --> P["Registered callback attempts"]
  C --> E["Completed workflows"]
  C --> F["Shared incidents if available"]
  B --> G["Database summary"]
  G --> H["Cached diagnostics"]
  B --> I["Worker analytics"]
  I --> J["Optional provider cache"]
  B --> K["Explicit acknowledgement"]
  K --> L["Check freshness and permissions"]
  L --> M["Server checks and audit write"]
```

### Investigate and hand over

The header **X** returns to the previous Operations view and clears any wall pause (#1142). It uses the same exit action as **Monitoring → Exit NOC wall**. The X inside a detail panel closes only that panel. The header keeps the wall controls and server identity on narrow screens, hiding the wordmark at 350 px and below.

Open a panel to inspect evidence without losing the rest of the board. Use Monitoring to review all services, inspect sources, refresh or exit. On a keyboard, F requests full screen where supported, P pauses or resumes automatic reads and refreshes in manual mode, and Esc closes the current overlay or leaves the wall. Acknowledgement requires an eligible, open, unacknowledged shared incident, a fresh reading, an available store and permission. Enter a trimmed note of 3–500 characters. The host rejects overlapping submissions and waits for a fresh reading after success. The API remains responsible for authorisation. An acknowledgement records a handover and leaves the incident open.

### Scope and polling

[Snapshot polling](../../mobile/src/features/operations/useOperationsData.ts) requests the [compact wall shape](api-architecture.md#operations-wall-read-contracts-1050) every ten seconds in automatic mode. Workflow comparisons are requested on entry and at the change of completed minute. Reuse is scoped to the server and sampling permission. A missing interval stays a gap. Distinguish local observations from the shared open count. An absent store, disabled measurement or stale feed must remain visible. [Reading rules](../../mobile/src/features/operations/wall/readings.ts) apply the 30-second automatic or five-minute manual freshness limit.

Worker analytics, thresholds and eligible database summaries have separate one-minute refreshes. The Worker read uses the existing optional integration. Database summaries share the full diagnostic cache. Manual mode and server economy mode defer detailed database reads until explicitly requested. The ordinary database round trip remains part of the snapshot. Hiding or pausing stops recurring reads. Manual monitoring only reads on entry or explicit request.

### Evidence and cost

The same display rendered with synthetic readings at [1440 × 900](../design/operations-1050/wall-1440.jpg), [1280 × 720](../design/operations-1050/wall-1280.jpg) and [390 × 844](../design/operations-1050/wall-390.jpg). See also the [open inspector](../design/operations-1050/detail-1440.jpg), [wall tests](../../mobile/__tests__/operationsNoc.test.tsx) and [manual monitoring tests](../../mobile/__tests__/economyMonitoring.test.tsx).

Before adding the source breakdown, a three-minute local comparison used 106 populated API route groups and two outbound providers at ideal cadence. The previous schedule used 36 basic snapshots, 18 endpoint reads, four maps and four flow reads. The wall used 18 snapshots, three including workflows. Serialised traffic for those calls fell from 693,292 to 142,500 bytes, or 45,670 to 31,917 bytes with independent gzip compression. This excludes database summaries, Worker analytics, thresholds, collector work, network latency and authentication. It measures a synthetic workload. Verify hosted cost and timing independently.

### Incoming requests on the wall (#1050)

[Request middleware](../../backend/server.py) records the same completion time and duration in the endpoint and [source meters](../../backend/core/ops_inbound.py). Each API process keeps 15 one-minute buckets in memory. The three inputs share the existing snapshot cadence. No extra query, vendor request or telemetry switch is needed. The last activity time survives quiet windows and resets at process restart.

Web app includes PWAs. Mobile separates iOS and Android using the updated native client label, with a limited fallback for bearer requests using known native HTTP stacks. Webhooks covers registered CarTrust and Lago POST attempts. Lago requires billing. The API inspector accounts for all remaining traffic separately. See the [response contract](api-architecture.md#inbound-traffic-contract-1050).

A solid path indicates requests in the last five minute buckets, including the current minute. Dashed paths have no measured traffic in that window. After a restart, counts appear immediately and rates wait for a full window. Blue indicates observed traffic with insufficient evidence for a health grade. The workflow sample rules suppress p95 below 20 requests. Callback health includes 5xx failures and 4xx responses after signature verification. The inspector retains unverified 4xx responses in request counts and history. It excludes them from the failure rate, latency and sample size. If all attempts are unverified refusals the health grade stays unknown. Check those counts when investigating a possible signing-key mismatch. The worst failing platform or provider remains visible even when a busy peer succeeds. These visual grades do not create pages.

Before the route peak change, in a local synthetic run with eight source keys, 25 samples per key per minute and 15 minutes of data, the source object used 1,462 JSON bytes and 289 bytes compressed independently with gzip. Recording an additional source averaged about 3.2 microseconds across 100,000 calls. Reading the source groups averaged about 0.23 ms across 1,000 snapshots. This isolates the in-memory meter and excludes HTTP, optional Home samples and rendering.

### Background job incidents and recovery (#1192)

Jobs lists **Automatic closing of cars** since #1499. It runs once a day and shows as failed when a car whose time is over couldn't be closed.

The job failure time comes from the collector sample converted to the Operations database clock. A job that succeeds while its failing report waits for the lifecycle lock can therefore recover without waiting a whole extra interval. The wall shows acknowledgement alongside the previous-server or unconfirmed status.

The service map summarises coverage of all enabled tasks under `background_jobs`. Incidents use `job:<scheduler id>` so the failure reason, acknowledgement and recovery belong to one job. [Evaluation](../../backend/core/ops_alerts.py) needs two distinct consecutive collector readings for that job. Missing, disabled or unknown breaks its streak. A different task cannot delay its recovery. These are scheduler observations, not two paid calls or two executions. A successful run must be newer than the recorded failure.

[Lifecycle rules](../../backend/core/ops_lifecycle.py) keep a running replica's failure local. On shutdown the server removes its report and hands over its open records. A named replacement on the same host keeps its existing authority. Across hosts, a job can close only after an unassigned handover, with the replacement as the sole remaining reporter in the store. The named job must have succeeded after handover and have confirmed healthy readings. An old grouped incident must match the complete earlier message format and every named job must pass. Ambiguous records stay open for operator review.

In **Operations → Incidents**, distinguish a live failure, unconfirmed recovery and a previous server. Check the job name, previous failure, last success and next scheduled check. Acknowledging records the investigation. Automatic resolution preserves the original message and acknowledgement and queues one resolution event. For a confirmed decommission with no successor, verify every open incident on that server before using the audited retirement action. Never retire a reporting server to clear a job.

Verification covers independent jobs and missing readings in [scheduler tests](../../backend/tests_docstore/test_deployment_audit.py), handovers and grouped records in [PostgreSQL tests](../../backend/tests_docstore/test_operations_store.py), and [incident explanations](../../mobile/__tests__/operationsExplain.test.tsx).

### Investigating alerts (#1148, 15 December 2026)

Open an incident to compare its age at the snapshot, last observation and latest alert. Age is unknown for missing or reversed timestamps. The incident store projects the most recent alert event’s scheduled retry as `last_attempt`. A send timestamp records transmission only. Check the outbox when a retry is due and reach the on-call operator separately if retries stopped. Handover and unconfirmed recovery stay visible on the timeline until the collector updates the incident.

For the reporting server, compare one-minute API p95 with its limit and five-minute server errors with request volume. Database incidents show probe status, latency and the server threshold when present. Job incidents show up to five failed or stopped jobs with backlog, last success and next run. These are current snapshot readings. Other servers’ incidents exclude local measurements. No extra polling, provider calls or raw job errors are needed.

### Verifying recovery (#1154)

For email incidents, use **Postmark sends** to check unconfirmed submissions, message refusals and retries. The separate connection check verifies access only. Confirm receipt independently before retrying an uncertain send. Where the mail service has no Postmark provider, the drawer keeps its existing email activity link.

Use the recorded message and time to establish what triggered the alert. The investigation panel adds the latest evidence for the reporting server, the next check and how to confirm recovery. The runbook opens the relevant console view. Connection pool saturation, database encryption, background jobs, heartbeat, storage and delivery each have their own guidance. An unknown check opens service investigation. Local measurements and shortcuts are withheld on another server’s incident.

* For API incidents, inspect failures, request count, time, the slowest route and its sample size in the last complete minute. Compare five-minute endpoint activity and 15-minute dealer workflows separately. The server checks the failure rate above its critical limit from 20 calls or five failures, and latency above its limit from five calls. Check two distinct complete minutes with sufficient activity before relying on recovery.
* For providers, compare the rolling five-minute view with the collector’s completed five-minute blocks. Look for two distinct blocks, each with five or more successes and a failure rate below the limit. No traffic leaves the outcome unknown.
* For a full pool, compare the busy connections with the limit on that API server and check waiting locks. For a failed job check the last success, the next run and whether processing is still active before intervening. Check the delivery queue and receiver separately. Older stopped retries remain visible for seven days.
* Refresh uses the existing server read. A closed incident needs a fresh stored resolution for the exact record. A disappearing observation, acknowledgement or a send timestamp cannot establish that the dealer workflow recovered. Verify the workflow after the recorded closure.

The guidance reads the existing snapshot. It adds no polling or provider calls and performs no restarts, resends or configuration changes.

## Web and supplier diagnostics (#1060)

Open **Web app** to see the active latency limit on a slow reading and the longest response for each of the five slowest routes. The [source meter](../../backend/core/ops_inbound.py) retains five distinct template peaks per minute for up to 15 minute buckets. Merging by route before ranking prevents a single repeated request type from filling the list. The [inspector](../../mobile/src/features/operations/wall/InboundDetails.tsx) displays the response code and time of the peak in SAST.

The [HTTP meter](../../backend/core/ops_telemetry.py) records each attempt once. On the wall, Kredo's `/public/tu_values` appears under TransUnion and `/public/cartrust_pdf` under CarTrust. Kredo keeps the manual `/public/vehicle_value/valuation/*` cascade, authentication and any HTTP 401 from its gateway. If the client refreshes a token and retries successfully, the failed attempt stays with Kredo and the successful retry appears under the product. Incoming CarTrust reports remain in Webhooks.

The [collector](../../backend/routes/operations.py) groups the same counters by host provider before calculating rates and percentiles. Both the one-minute collector rows and complete five-minute alert blocks retain all Kredo attempts under Kredo. For example, two value failures, two report failures and one authentication failure in the same block reach the five-failure gate together. Direct TransUnion and CarTrust hosts stay independent for alerts and recovery. The [collector regression test](../../backend/tests_docstore/test_ops_flow_readings.py) exercises two failed blocks and two healthy blocks.

**Last OK** tracks the latest HTTP 2xx or successful storage SDK operation for a recognised provider since this process started. It does not guarantee a usable valuation or completed report. An inactive provider remains grey and contributes no new calls.

With ten synthetic web templates per minute added to the earlier eight-key workload, the source object occupied 1,931 JSON bytes (386 bytes compressed separately). Local recording averaged 3.6 microseconds over 100,000 calls and reading the sources took about 0.2 ms over 1,000 snapshots. These figures cover in-memory work only. Existing refreshes carry the extra fields without new polling, database writes or supplier requests.

### Email and Postmark (#1141)

Source review on 15 December 2026 against `4490e8f` and this change. The checks below used simulated responses on a local server. Hosted settings and live deliveries were not verified.

```mermaid
flowchart LR
  S[Send attempt] --> A[Validate acknowledgement]
  A -->|Valid acceptance| M[Postmark counters]
  A -->|Known message refusal| R[Answered call and message refusal]
  R --> M
  A -->|Provider failure or uncertain reply| F[Failure]
  F --> M
  C[Check connection] --> H[Postmark check counters]
  M --> E[Email service]
  H -->|Failed checks| E
  L[Existing email calls] --> E
  E --> N[Operations NOC]
```

Open **Email** in the wall footer, then **Postmark sends** for the current server's five-minute history and p95. When the window is idle, the link shows the last acceptance in SAST or “None since startup”. Each submission counts once, including a test send or retry. Accepted requires a valid acknowledgement. Known recipient or message refusals count separately. Unconfirmed includes configuration errors, throttling, timeouts and invalid replies. Check the notification log before taking action.

Postmark sends include emails sent at once ([#1297](https://github.com/seantunley/tradeapp/issues/1297): resets, invitations, the older outbox's email). Those have no delivery-log row; the outbox row or the caller's log line is their record.

A successful **Postmark connection check** measures access only. If there are no sends, a successful check alone leaves Email unmeasured. Failed checks, earlier email providers and configured probe failures still contribute to service health. The wall uses the worst measured status and the existing sample rules for incident escalation.

The [send adapter](../../backend/notifications/channels/email/postmark.py) records the attempt after validation and marks its request to skip duplicate HTTP measurement. The [meter](../../backend/core/ops_telemetry.py) keeps aggregate timings and counts, never addresses, message identifiers, credentials or content. A restart clears local counters. The existing admin snapshot, data flows and collector consume these readings with no extra polling or provider traffic. Reverting both changes restores the previous grouping. Tests cover ambiguous replies, refusals, throttling, transport failures, duplicate counts, inactive periods and server-specific readings in `test_notifications_postmark.py` and `operationsNoc.test.tsx`.

## Security wall workflow (#1053)

Open Operations → Security NOC to examine sign-in sequences, priority findings, application detections, firewall signals, automation and verification posture together. Select a reading to inspect its evidence. Protect → Security retains the investigation and response tools. If the server disables Security, both the shortcut and tab disappear. The host pauses the general snapshot, reads the security wall once per minute when visible and maintains on-demand operation in economy mode. Replay changes to a single 24-hour read. Its event log and outcomes advance only as far as the selected timestamp. Compare the separate provider and application times before relating signals.

During development a [separate reader](../../backend/core/security_worker.py) can compare two 15-minute windows for the test Worker and show the latest screening decisions. It shares the Worker account configuration, uses a separate bounded cache and never alters readiness or paging. The wall distinguishes Worker execution errors, rate limits, early refusals, missing proxy credentials, missing visitor addresses and limiter failures. The last three conditions return 503. The two setup categories require the updated development Worker. It keeps application and firewall evidence separate. Production has no Worker fallback.

See the [Security NOC implementation and activation guide](../modules/security-noc.md). Hosted verification remains open under #1057.

Select an individual footer control to inspect detector actions, MFA scope, rule results, queued notices, application coverage or zone configuration. The [investigation reference](../modules/security-noc.md#investigating-an-alert-1145) describes when to follow an account alias into the restricted findings register. The general coverage screen remains available from the wall summary.

Open **Audit integrity** on the live Security NOC for the most recent signed comparison, scheduler timing, lock evidence and recent verified uploads. Only the scheduled job contacts independent storage. A local manual check does not clear an incomplete comparison. An upload time is different from the last check time because unchanged fingerprints need no upload.

## Billing NOC investigation (#1066)

Open Operations → Billing NOC to inspect invoice cycles, collections, overdue and held payers, usage, files, reminders and worker health. Select an exception to open its register, then follow a payer to the hold trigger or another invoice. The time picker affects the invoice and receipt month. Live exposure covers all cycles. Closing the register restores the summary. The off path never opens billing storage. Conflicting clients and missing groups are counted in Needs attention. The register identifies the affected payers and excluded fees. An unpaid credit bundle is owed but never puts a payer on hold, so it raises no hold warning here or on the NOC overview, and charges paid with credits are left out of the share Lago accepted (#1499). A 503 logs only the exception class. See the [Billing NOC reference](../modules/billing-noc.md) for the detailed contract.

## Recovery on the wall and in Protection (#1158)

The private recovery reader replaces the generic backups probe when configured. The wall uses the resulting state and short reason. Encryption & backups distinguishes copy completion from the last verified snapshot and restore time, shows row and file totals, and provides the next action. A failed restore retains the earlier verified time. A partial or malformed response cannot clear an incident. Fallback counters cover the current API process. Confirm delivery independently if the external operations store is paused.

Under Encryption & backups, the last verified transfer shows source downloads, database blocks reused and bytes uploaded for new content and the manifest. The separate storage scan covers retained format 2 points. Logical size counts every reference. Unique size counts each address once before compression. Stored size counts encrypted blocks reachable from current points and their manifests. The standby pool is separate. Deduplication savings equal logical minus unique size. They exclude compression, retained versions, old archives and request charges.

A delayed scan leaves recovery health intact. A missing reading after 90 minutes calls for checking the collector's exit status, versioning and listing rights. Preserve both pools if any manifest is missing or unreadable. The readout distinguishes a preview from objects marked for expiry. It cannot start a cleanup. See [backup deduplication](../modules/backup-deduplication.md) and [development recovery](../modules/development-recovery.md) for verification and rollback.

## Dedicated Backup NOC boundary · #1168

The existing recovery probe remains in Operations for continuity. The separate backup console owns the provider breakdown, history, thresholds and journal. The independent status endpoint adds only aggregate status, issue count and check time. Backup findings reuse the existing outbox without exposing bucket names or changing the readiness gate. Acknowledging the backup finding records responsibility and does not clear recovery evidence.

[Backup NOC implementation and activation](../modules/backup-noc.md) covers this change against the #1164 base. This is source evidence for the development PR only.

## Frontend archive incidents (#1176)

The [backup collector](../../backend/core/backup_monitor.py) reports archive health under the existing `backup_web` key and restore evidence under `backup_web_verify` (#1294). Both use a 30-minute window for the 15-minute collector. Two distinct failures open an incident and two distinct successes clear it. Repeated snapshots do not advance the count. An unknown result breaks the relevant streak. A replacement server can resolve a handed-over archive incident through the normal shared incident lifecycle, including one resolution event.

The Operations wall dates an earlier report awaiting confirmation and directs operators to the shared Backup diagnostics. The archive check can pass while restore proof is outstanding. The restore incident requires a passing test for the same commit and digest within eight days. A test still running after 20 minutes without a final receipt is a failure. The isolated drill stays in the Backup NOC. None of these signals measures live site availability.

## Desktop investigation views · #1180

On web at 1,000 px and wider, [OperationsScreen](../../mobile/src/features/operations/OperationsScreen.tsx) supplies desktop styles and section navigation. The wall hosts leave this context before rendering. The 13 desktop sections use the same permissions and existing routes as the compact console.

[DesktopWorkflows](../../mobile/src/features/operations/views/DesktopWorkflows.tsx) renders each workflow supplied in the snapshot. Home stays absent when the server omits it. A missing per-minute p95 breaks the trend line. A missing aggregate p95 with fewer than 20 samples shows collection progress unless failures require attention. A complete slow workflow compares its measured p95 to the server-supplied warning level on a common scale. Stale advice asks for a refresh. Investigation keeps the selected route, server and window as evidence.

Desktop Performance now requests workflow counters on the existing snapshot, using the same minute cache as Overview. That increases the payload when the cache needs refreshing. The request frequency is unchanged. The other section registers use their existing data sources. [DesktopRegister](../../mobile/src/features/operations/views/DesktopRegister.tsx) keeps selection by record identity and falls back to the first visible record when it disappears. Endpoint selection still loads route details on demand. Trends suppresses changes across missing or incomplete intervals.

Overview uses the server's workflow status for the attention panel. Individual failures remain visible even when they fall below the effective error rate limit. A window can have enough samples for a measured p95 while still missing minutes. Overview and Performance label that interval as partial, and Performance identifies the affected rows. The desktop headline includes the reason for a warning or failure.

The endpoint table and route chart share the selected key. If a filter, refresh or list collapse hides the route, the chart closes and its polling stops. The first visible row supplies a local preview until the operator chooses another route. Reordering the same rows keeps the selected key.

Threshold selection previews the draft pair and its direction alongside the inputs. The save path still requires operator access, validation, a reason and a matching revision. Database and certificate diagnostics and revision history remain on demand. See the [desktop comparisons](../design/operations-1180/README.md) for the reference, rendered screens and limits of the checks.

## Progressive security readings (#1204)

[useInsight](../../mobile/src/features/operations/noc/useInsight.ts) publishes local evidence and then makes one metered follow-up read on supported servers. Both requests share cancellation and one polling cycle. Each gets its own timeout (8 seconds normally, 45 seconds in manual mode). The follow-up preserves the local receipt time. During refresh, the previous Cloudflare sample stays visible with its original timestamps. A provider failure replaces that sample with unavailable coverage and leaves local incidents visible. All views using this hook clear their reading on 401, 403 or a session conflict (409). A pause, unmount or replay change prevents an old result from overwriting the next screen.

## Database migration readiness (#1103)

Operations > Database shows the latest recorded preparation, last passing restricted check and any newer recorded refusal. Evidence comes from one bounded lookup on the existing database diagnostics connection. A missing record or failed read has its own display state. The panel cannot see a refusal if the deployment never reached a writable migration record. Use the deployment log for the failed prerequisite, and do not treat the last successful rollout as evidence that a later rollout passed.

## Investigating a slow API minute (#1255)

Open **API p95** for the last complete minute, its request count and slowest route. For fewer than 20 calls, one or two slow calls show in amber and cannot open or clear a latency incident on their own. The original p95 stays visible. Server errors still qualify independently. The wall gives live observations priority over handed-over API evidence. A previous server’s timestamp describes the old observation.

Security operators see five-minute sign-in phase counts and p95 from `backend/routes/auth.py`. Compare verification, password, session and audit timing separately. Samples can belong to different attempts. For a slow Balances read, compare the initial open and a repeat within five minutes, and check whether estimates finished loading. `test_ops_alerts.py` and `operationsNoc.test.tsx` cover the quiet minute and the handover.

## Fixing from the console (#96)

Operate > Controls gathers the fixes. Each one needs a security operator signed in with a passkey or authenticator code in the last 10 minutes and a reason. [operations_remediation.py](../../backend/routes/operations_remediation.py) re-checks the operator on their locked row inside the action's transaction and writes the audit record in the same transaction.

- **Kill switches** ([kill_switches.py](../../backend/core/kill_switches.py)). A switch only moves a feature towards safe. `live_listings` stops reading the listing sites whatever `LIVE_LISTINGS_ENABLED` says. `threat_enforce` makes threat detection record only whatever `THREAT_DETECTION_MODE` says; restrictions already in force stay until they lapse or are released. Releasing a switch hands control back to the setting. The state is one `operations_settings` row ("kill-switches"), read at start-up and applied to this process on change: one worker, one replica.
- **Stop a long query** (Database, Running now). Cancel stops the statement and rolls back its transaction; End connection closes the connection. The request names the execution the console showed (an opaque id over the connection start, the statement start and the statement id), and the signal is sent only if that same run is still there when it is sent, so a pid reused by other work, or the same statement run again on a pooled connection, is refused (#96 review). The console pins the run chosen with Stop: if a later reading shows the same pid running something else, the open form closes with a note and nothing is sent until the operator presses Stop again on the new run. The database refuses to signal another login's sessions (for example the owner job), and the console reports that.
- **Block an address** (Security, Blocked addresses). Refuses signed-out requests from one public address for 1, 4 or 24 hours. Private, loopback and reserved addresses are refused, because a misconfigured proxy makes every visitor arrive from one of them, and so is the operator's own address. Signed-in people are never refused by address. A block, a release and an unlock hold on every server and through a restart, and the list shows what the shared list refuses (#1499).
- **Passkey or code in place** (#1499). When the last passkey or authenticator code is over 10 minutes old, the Security actions and blocking an address ask for it in the same window and then send the action once more. Cancelling the check sends nothing and keeps the reason that was typed. Controls, Database, Thresholds, Ownership History, and Assign and Retire on Incidents work the same way, on a phone and on a desktop, so their buttons show without a recent check. So do Running costs and the backup console, which open on a tablet or a desktop only. An administrator who isn't a security operator still sees no button and reads why. What the server requires is unchanged.
- **Assign an incident** (Incidents, Assign). Hands an open incident to an operator who can act now. It is an `assign` row in the incident's history (`ops.actions`, no schema change), naming who it went to and why, and an `operations.incident_assigned` audit record. It doesn't acknowledge or close the incident, and nobody is notified yet.
- **Restart, roll back or scale.** Done on Railway. Controls links to the service, its deployments and its settings from `RAILWAY_PROJECT_ID`, `RAILWAY_SERVICE_ID` and `RAILWAY_ENVIRONMENT_ID`, which Railway sets. The API holds no Railway token that could redeploy it (owner's choice, 16 December 2026).

Speed and cost: the remediation read is one small query when Controls, Database or an Assign form opens, never polled. Kill-switch checks are in-memory. No paid call, no new table or index.

## Silent telemetry, said so (#323)

The read meter's optional byte size and the client performance sender stay best effort, and now say why in the code (`silent-ok`), so the app's check for hidden errors passes without reporting telemetry about telemetry.

## Vercel removed (#1265)

The Vercel release list (`core/operations_deployments.py`, `GET /operations/deployments`, the Infrastructure view's "Recent releases" card) and the catalogue's "Web deployment inventory" service are removed. Releases are checked on Railway (Controls) and in the static web Worker's release records. Running costs no longer have a Vercel row, build chart or build-savings pane.

## Investigate from a desktop wall (#1286)

**Check now** runs a bounded diagnostic on the serving instance. The Operations report covers readiness, database mode, required schema, enabled job health and errors during the last complete minute. Missing samples remain unknown. Use **Jobs**, **Incidents** or **Runbooks** to reach the existing evidence and response actions. Backup incidents link directly to the desktop Backup NOC. Refresh the wall to compare subsequent observations.

The [shared diagnostic panel](../../mobile/src/features/operations/Diagnostics.tsx) shows SAST timestamps and follow-up steps. Security uses live audit checks and recent scan evidence. Billing uses the current cycle and local job state. Both retain their existing action permissions. The [server](../../backend/core/noc_diagnostics.py) bounds each check to eight seconds, coalesces concurrent requests and suppresses internal exception details. A failing check cannot trigger an automatic operational change.

## Desktop NOC response standard (#1289)

Apply this standard to Backup, Billing, Operations, Security and future consoles. Keep the affected service and next decision visible. Expand the evidence inline. Preserve the dashboard and identify the observation time and scope. A manual diagnostic and a wall snapshot may come from different instances or windows. Neither supersedes the other.

| Evidence | Operator response | Proof |
|---|---|---|
| Measured failures or a confirmed hold | Identify affected workflows or dealerships and inspect the original event | Successful requests or restored intended access in a newer observation |
| Performance pressure or recovery risk | Compare measured latency, queue age or recovery margin with its target. Inspect dependencies first | Newer readings within limits, cleared work or an isolated restore of the intended point |
| Monitoring gap | Identify the missing series, stale read or permission failure. Consult independent evidence | A new successful sample for the affected source |
| Check due | Name the check, its scope and the safe action that runs it | Matching verification evidence for the current release or point |
| Security signal | Review attribution and coverage before containment | Review the original finding and confirm legitimate access after intervention |

The [shared strip](../../mobile/src/features/operations/Diagnostics.tsx) uses existing wall snapshots. Opening details does no I/O. Explicit checks can wake a database. Keep only four distinct recent results and the last passing timestamp in component memory. Repeated cached samples add no confirmation. The timeline is context for this visit, not an incident journal. Preserve the last evidence on transport failure. Acknowledge ownership separately from verifying recovery. Use only fixed action destinations and existing authorisation. Never embed repair scripts, provider credentials, unfiltered error text or customer records in diagnostic history.

Operations compares API and database times against configured warning and critical limits, distinguishes isolated slow calls, and links to affected workflows, workers, database evidence and response controls. [Job guidance](../../mobile/src/features/operations/wall/evidence.ts) uses safe classifications and same-instance timestamps. Review the backlog and a later success before closing. Verify the [response cases](../../mobile/__tests__/nocResponse.test.ts) when adding new signals.

```mermaid
flowchart TD
  A[Existing reading] --> B{Evidence}
  B -->|Gap| C[Inspect source coverage]
  B -->|Measured impact| D[Investigate affected work]
  B -->|Risk or due| E[Check target or receipt]
  C --> F[Check again]
  D --> G[Authorised response]
  E --> G
  G --> F
  F --> H{New proof}
  H -->|Missing| B
  H -->|Confirmed| I[Review recovery]
```

## Mobile waits and snapshot cost (#1302)

The Performance view reads full local timing rows. Other non-wall views send client_timings=false on both initial and repeat snapshot requests. They keep the sampling flag for workflow reuse. The wall stays compact. Compare photo_wait for the selected gallery photo with pdf_headers, pdf_ready and viewer_load on owner and cover reports. The viewer event is unavailable when an external reader is required. No measurement contains a vehicle reference, address or photo label. The existing sample, queue limits and 15-minute process-local window apply.

## Inspecting shared capacity (#1304)

A security operator requesting endpoint timings with `market_timings=true` receives `capacity` with process counts, planned database slots, local media counts and worker readings. Missing shared measurements report unavailable. Market reservations can temporarily outlive aborted work. Compare heartbeat presence with queue progress and completion time. Additional APIs refresh operational switches every ten seconds. The market consumer checks the authoritative setting before each site request.

## Reviewing market index counters (#1306)

With local reads configured, security operators receive `capacity.market_index.active` and `instance_counts` when requesting market timings. Counts reset per process. Compare hit, older, expired, miss and read error counters on the same instance over the same interval. Inspect worker logs for failed writes and compare the source queue before expanding capacity.

## Read and display performance (#1444)

Operations reuses number formatters by precision. Costs keeps separate US formatting. The security wall reuses a day formatter and the billing register sorts once per snapshot and selected order. The operator picker limits its email-ordered query to 50 matches.

## Concurrent snapshot reads (#1444)

An authorised snapshot starts the shared incident read alongside local collection. Thresholds, the database probe, provider health and configured recovery status can overlap. A shared store failure keeps acknowledgement disabled. Passive economy heartbeats still avoid primary database reads and external provider probes.

## Sign-in and session restore (#1444)

Treat access exchange like renewal when separating background traffic from user actions. A successful exchange leaves authentication age and idle expiry unchanged.

## Wall clock updates (#1444)

The [freshness clock](../../mobile/src/features/operations/useReadingClock.ts) tracks separate deadlines for main, database and edge readings. It checks visibility, page resume and system time changes. Only a transition in freshness or changed inputs require a new wall calculation. The displayed clock continues to tick separately and source polling intervals stay unchanged.

## Blocking an IPv6 address (#1459)

Blocking an IPv6 address blocks its whole /64 network, which is one home, phone or server. The audit entry shows the network with `/64`. The check that refuses your own address compares networks too. Releasing the block takes any address in that network. IPv4 is unchanged.

## Ownership service hours (#1449)

The Ownership view lists scheduled and processing volumes, overdue checks, accepted reorders today, average delivery minutes and settled reorder success. The day boundary is midnight in South Africa. A security operator with recent authentication can update hours and closed dates with a reason. Reload after a revision conflict to see intervening edits. See the [service calendar and checks](../modules/ownership-hours.md).

Below the figures, **Orders not confirmed** and **Reports without an order** list what a person must settle (#1499). Every admin can read them. **Recently dismissed reports** lists the newest 20 dismissed, and Put back returns one to the list (#1614). The actions Release order, Attach, Dismiss and Put back use the same reason form and recent authentication as the other fixes, and each one is audited. The cards are read when the view opens, after an action and on Refresh, and are never polled. See [settling an unconfirmed order](../modules/ownership-hours.md#settling-an-unconfirmed-order-1499).

## Verification recovery and monitoring (#1470)

The Turnstile panel includes Sign-in assistance for the signed-out helpdesk form. If this row alone shows repeated failures, first check that the form and API both use the support_request action. Check the login row separately before reporting a sign-in outage. A ticket receipt does not run a new check.

Open Security NOC and select Turnstile in the status strip. The existing live local read supplies the last fifteen minutes of activity on the responding API process. This adds no browser polling interval, database query or call to the verification provider. Pausing the board or losing refreshes changes the status to Paused or Stale. An older API without this reading shows Unavailable.

Check browser download errors first when a dealer cannot start an application. If a request reached the server, check the refusal, mismatch and unavailable counters. A browser recovery indicates that a fresh response was obtained. It does not prove the application was submitted.

## Rates from finished minutes (#1465)

The wall divided the requests of the last five minute buckets by five, although the newest bucket is the minute still running. On average that bucket is half full, so the rate read about 10% low. The [rate](../../mobile/src/features/operations/noc/rate.ts) now uses the last five finished minutes. The endpoint list and the inbound sources use the same rule. After a restart the wall shows a dash until five full minutes exist.

- The traffic chart stops at the last finished minute, because a half-counted minute looked like a drop. It shows 14 minutes.
- Server errors still count the current minute, so a new failure shows at once. The two request counts can therefore differ slightly.
- Cache hit and deadlocks are totals since PostgreSQL last reset its statistics. The wall and the database panel now say so. An old deadlock stays in the count.

No server route changed, and there is no extra request or byte.

## Paid calls and threat reads (#1465)

The [outbound meter](../../backend/core/ops_telemetry.py) counts each finished `httpx` request for the Operations provider panel. The same place now hands paid supplier calls to the private [cost book](../modules/running-costs.md), so one counter serves both and no call site changed. A request to any other host costs one short list lookup, 0.7 microseconds in a local run. The two figures answer different questions: the provider panel shows recent rates and errors per process, the cost book shows this month's calls for all replicas.

The Security NOC's threat reads use their own time index. See [its measurements](../modules/security-noc.md).

## NOC overview and alerts (#1468)

**NOC overview** in the cockpit shows Operations, Security, Billing, Running costs and Backups on one page, worst first. Select a card to open that panel, and **Back** to return. An open P0 to P2 incident makes Operations red. A P3 incident, or a technical alert that never arrived in the last seven days, makes it amber. Backup incidents count on the Backups card only.

A panel that turns red sends administrators a push and an email, and one message when it has cleared. Operations and Backups must stay clear for ten minutes first. These messages add to the technical webhook, which is unchanged. The watch reads open incidents from the operations store every 30 seconds, so it works while the business database is down. In that case it rings the administrators' known devices with a fixed label, for these two panels only. See [the module](../modules/noc-status.md).

## After the UX check of 25 December 2026 (#1536)

The console opens inside the cockpit's menu and header through [CockpitFrame](../../mobile/src/features/admin-shell/CockpitFrame.tsx), with the menu folded to icons. Its own logo, back button and theme switch show only without the frame: under 1024 px and on a wall board. Its layout follows the width left beside the menu. Reads and pauses are unchanged.

## Revision history

| Date | Version | Change |
| --- | --- | --- |
| 2026-12-16 | #1255 | Add API diagnosis steps, operator timings and handover behaviour. |
| 2026-12-16 | #1103 | Display the latest migration verification evidence. |
| Earlier | stages 1–5 | Initial WIP reference retained in Git history |
| 2026-12-09 | 3.0 | Replaced obsolete readiness/operator description; schema v5, telemetry, thresholds, incident lifecycle, UI, configuration and verification contracts |
| 2026-12-09 | 3.1 | Cross-referenced dedicated module contracts |
| 2026-12-12 | 3.2 | Added which menu presses are timed (#952); only that row was re-verified |
| 2026-12-14 | #982 | Market timing access. Reviewed the changed contract only. |
| 2026-12-14 | 3.3 | Sign-in timing evidence (#962). Reviewed the changed contract only. |
| 2026-12-14 | 3.4 | Dealer timing dimensions (#990). Reviewed the changed contract only. |
| 2026-12-14 | 3.5 | Operations module delivery (#989). Reviewed the changed contract only. |
| 2026-12-14 | 3.6 | Workflow comparisons, sample rules, topology, Worker analytics, indexed incident pages and console costs (#1043). Only this change was reviewed. |
| 2026-12-14 | 3.7 | Persistent NOC wall, read paths, acknowledgement guards and measured transfer (#1050). Only this change was reviewed. |
| 2026-12-14 | 3.9 | Separated public rejections from delivery health and refreshed the local source benchmark (#1050). |
| 2026-12-14 | 3.8 | Incoming requests on the wall (#1050). Review limited to this change. |
| 2026-12-14 | 3.10 | Security wall workflow (#1053). Review limited to this change. |
| 2026-12-14 | 3.11 | Web peaks, product diagnostics and gateway alert grouping (#1060). Review limited to this change. |
| 2026-12-14 | 3.12 | Billing NOC investigation (#1066). Review limited to this change. |
| 2026-12-15 | 3.13 | Grouped the three wall shortcuts in Operations and documented return behaviour (#1082). Review limited to this change. |
| 2026-12-15 | 3.14 | Measured Postmark submissions and connection checks separately in Email (#1141). Scoped review. |
| 2026-12-15 | 3.15 | Added the Operations wall header exit (#1142). Tested in Chromium from 320 to 1440 px against the changes from 4490e8f. |
| 2026-12-15 | 3.16 | Separated message refusals from service failures and clarified the idle Email display (#1141). |
| 2026-12-15 | 3.17 | Added independent audit investigation steps (#1144). |
| 2026-12-15 | 3.18 | Detailed incident investigation and billing register links (#1148). |
| 2026-12-15 | 3.19 | Linked service-specific actions to measurements and recovery checks across Operations and Billing (#1154). |
| 2026-12-15 | 3.20 | Documented Security NOC control and incident details (#1145). |
| 2026-12-16 | 3.21 | Separated development gateway decisions from zone evidence (#1155). |
| 2026-12-15 | 3.22 | Desktop workflow inspection, diagnostic thresholds, inheritance and history (#1166). Scoped to this change. |
| 2026-12-15 | 3.23 | Recovery on the wall and in Protection for development (#1158). |
| 2026-12-15 | 3.24 | Defined storage readings separately from verified recovery health (#1162, in review). |
| 2026-12-15 | 3.25 | Dedicated Backup NOC boundary (#1168, scoped review). |
| 2026-12-16 | 3.26 | Confirm frontend incidents across the 15-minute collection interval (#1176). |
| 2026-12-16 | 3.27 | Documented desktop investigation panels, workflow data and threshold review (#1180). |
| 2026-12-16 | 3.28 | Clarified route selection, partial workflow windows and status handling after review (#1181). |
| 2026-12-16 | 3.29 | Separated job failures and confirmed scheduler recovery after a host replacement (#1192). |
| 2026-12-16 | 3.30 | Kept acknowledgement visible during recovery and dated failures from their sample (#1192). |
| 2026-12-16 | 3.31 | Progressive security readings (#1204, scoped review). |
| 2026-12-16 | 3.32 | Removed the retired inventory from Backup NOC incident timing. Frontend archive signals retain a 30-minute freshness window (#1174). |
| 2026-12-16 | 3.33 | Fixing from the console: kill switches, stopping a query, blocking an address, assigning an incident and Railway links (#96). Scoped to this change. |
| 2026-12-16 | 3.34 | Stopping a statement names the exact run the console showed and re-checks it when signalling (#96 review). Only that row and bullet were checked. |
| 2026-12-16 | 3.35 | The Stop form pins the chosen run and closes when the pid moves on (#96 re-review). Only that bullet was checked. |
| 2026-12-16 | 3.36 | Telemetry catches explained (#323). Only this section was checked. |
| 2026-12-16 | 3.37 | Vercel release list and cost row removed (#1265). Only this section was checked. |
| 2026-12-17 | 3.38 | Added the desktop NOC response standard, diagnostic strip and recovery verification flow (#1289, [PR #1291](https://github.com/seantunley/tradeapp/pull/1291)). |
| 2026-12-17 | 3.39 | `backup_web` reports archive health and `backup_web_verify` restore evidence; handed-over web incidents show their last observation (#1294, [PR #1295](https://github.com/seantunley/tradeapp/pull/1295)). |
| 2026-12-17 | 3.40 | Resend removed: emails sent at once go through the cockpit's email provider (#1297). Only this change was checked. |


## Paid market search reporting (#1677)

The [standalone market worker](../../backend/services/market_queue.py) installs the shared HTTP counter and drains pending records on shutdown. The [owner cost dashboard](../modules/running-costs.md#paid-supplier-calls-1465) lists Market searches by answered and failed actor starts. A dataset read or automatic tile check adds no chargeable start. Enter a representative rand cost per answered call for an estimate and reconcile variable result charges against the provider statement. The SAST daily limit is enforced before the outbound start, independently of the monthly dashboard.

## Private cost dashboard · #1169

The owner sees **Running costs** alongside the NOC shortcuts. [CostsHost](../../mobile/src/features/operations/costs/CostsHost.tsx) reads a private snapshot every five minutes while open. The normal wall poll pauses. Review missing sources, check a service window and compare the current AI mix with production API prices. The owner can change forecast assumptions and export a CSV on web. Returning restores the prior Operations view. Billing NOC continues to track customer invoicing separately. See the [running costs reference](../modules/running-costs.md) for the data flow, controls and verification steps.

## Development certificate warnings (#1672)

The [external check](../../.github/workflows/uptime.yml) labels a renewal warning separately from a service failure. The [liveness route](../../backend/routes/operations.py) reports `renew` when only one or both link identities need attention. Check the private observer evidence and follow the [development rotation procedure](../modules/aws-development.md#prepare-and-verify). A failed worker, backup or recovery check takes priority. It changes the signal to `attention` and updates an existing issue even if the renewal warning has been present for days. Public notifications never contain certificate subjects, keys, endpoints or expiry dates.

## Outside purchase support checks (#991)

The [isolated confirmation page](../../backend/routes/outside_guest.html) serves its own copies of Antonio and Schibsted Grotesk, including the same Schibsted font used by the operations screens. Its browser policy permits only same-origin fonts. If a guest reports missing text or a fallback font, check both constant font routes under `/api/outside-guest/fonts/` on the guest host for HTTP 200 and `font/woff2`. A healthy dealer web asset alone cannot confirm this path. No invitation, phone number or verification code is needed to check the assets.

For [purchase requests](../modules/outside-sales.md), distinguish email delivery from a buyer decision. The manager report resolves terminal failures in the outside_purchase outbox channel even when the sale still says queued. Provider acceptance does not prove the buyer opened the message. Direct the manager to the sale for a controlled correction or replacement. Keep contact details, signed fragments, cookies, codes and submitted prices out of operational incident notes.

## Two operators for an admin's account (#1611)

In [Security](../../mobile/src/features/operations/views/ConfirmAction.tsx), an action on another admin's account asks which part you are doing. **I am approving it** records your approval of that one action for the operator you name, with a reason. **I am doing it** asks who approved it, then acts. The server checks the approval and lets it lapse after ten minutes. The same dialog opens from Lock, Sign out, Unlock and Release hold beside an admin in Accounts > Admins and platform users. With no other operator to ask it says so, and nothing can be sent. The list of admins is read once, when the dialog opens.

## Development inspection assistance · #1350 (PR #1349)

Running costs now distinguishes inspection condition extraction, still-photo analysis and confirmed voice duration. The voice group records terminal provider counters and missing final readings; USD audio estimates are separate from token pricing and included in the current and production estimates. Unclassified voice time is priced conservatively. Cross-worker and crash reconciliation, per-vehicle attribution and provider/device testing are outstanding; do not infer invoice completeness from these figures. See [Inspection assistance](../modules/inspection-assistance.md) and [Running costs](../modules/running-costs.md).
