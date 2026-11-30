# HA target architecture and failure model

This is the brief's target (section 3) adapted to the stack verified in [ha-inventory.md](ha-inventory.md). Decisions
are in [ha-decisions.md](ha-decisions.md). Nothing marked *future* is provisioned or authorised by this phase.

## 1. Today (as verified)

```mermaid
flowchart TD
  U[Dealers, admins, public] -->|HTTPS| P[One backend process<br/>FastAPI + Uvicorn<br/>also serves mobile/dist]
  N[iOS and Android apps] -->|EXPO_PUBLIC_BACKEND_URL| P
  P -->|asyncpg pool, DB_POOL_SIZE| D[(PostgreSQL<br/>docstore tables)]
  P -->|in-process loops| J[billing scheduler / e-mail retry<br/>trash retention / log prune<br/>query indexes / Playwright install]
  P --> C[Cloudinary]
  P --> V[Vendors: Kredo, BimmerVIN, MBTools,<br/>Outvin, JLR OSH, OpenAI, Gemini]
  P --> M[Resend, FCM, APNs]
  K[Kredo CarTrust] -->|signed webhook| P
```

Every box inside "P" is per process: the token caches, the picker cache, the background loops and the Playwright
browser (inventory sections 7 and 8).

## 2. Target for this stack

```mermaid
flowchart TD
  U[Customers: web, iOS, Android] --> R[Traffic routing on one API hostname<br/>and one web hostname - future]
  R --> W[Vercel: static Expo web export<br/>multi-region CDN]
  R --> A[Primary backend: Railway EU<br/>N stateless containers, same image SHA]
  R -.-> B[Standby backend: second provider or region<br/>same image SHA - future]
  A -->|writer endpoint| D[(Authoritative PostgreSQL writer<br/>Neon EU)]
  B -->|writer endpoint| D
  A -.->|opt-in stale reads only| RR[(Read replica - future<br/>points at writer until verified)]
  D -. physical replication .-> E[(DR replica, other zone or region - future)]
  D -. independent encrypted backups .-> BK[(Backups + restore drills - future)]
  A --> Q[Jobs + outbox in PostgreSQL<br/>leases with fencing tokens]
  B --> Q
  Q --> D
  A --> S[Cloudinary object storage]
  B --> S
  K[Kredo CarTrust webhook] --> R
  MON[Independent monitoring - future] -.-> R
  MON -.-> A
  MON -.-> B
  MON -.-> D
```

How this differs from the brief's generic diagram, and why:
- **Vercel serves only the static web app.** The application runtime is the FastAPI container, because of background
  loops, Chromium and requests of 60 to 90 s (ADR-HA-4).
- **The queue and workers are PostgreSQL tables** worked by leased jobs in the same containers (ADR-HA-3). There is no
  separate queue service until throughput needs one.
- **One writer.** The reader handle exists, but it routes to the writer until a replica is verified (ADR-HA-1 and
  ADR-HA-2).
- **Instances are stateless.** Each item of state in inventory section 7 is moved to the writer or made disposable.

## 3. Threat and failure model

**Effect today** describes one backend process (the current layout). Where it differs, **N>1** describes running two
or more instances without the HA PRs.

| # | Failure mode | Effect today | Mitigation (PR) | Residual risk / client input |
|---|---|---|---|---|
| F1 | Backend process crash or redeploy | Requests in flight fail. Kredo market-value tasks are lost and re-tried after 90 s (`backend/routes/kredo.py:303-307`). A push or e-mail between commit and send is lost (`backend/core/notifications.py:10-17`). Queued system-log entries are lost (`backend/governance.py:224-266`). | HA-03: readiness lets the router drain before shutdown. HA-05: outbox and job contract. HA-07: crash tests. | In-flight non-idempotent requests still need client keys (F8). |
| F2 | Two or more instances (N>1) | **Kredo token thrash**: each auth invalidates the other's token (`backend/services/kredo_client.py:14-26`). **Duplicate invoice e-mails** (`backend/routes/billing.py:883-893`). **INV number gaps** (`backend/routes/billing.py:921`). **Stale picker cache** (`backend/routes/vehicles.py:96`). The JLR concurrency limit becomes 2 × N (`backend/services/landrover_osh.py:290`). | HA-02: `RUN_BACKGROUND_JOBS` and a single job runner (interim). HA-05: leases with fencing, shared Kredo token, cache version key. | **Until HA-05 lands, run a single backend replica.** That is the release blocker for N>1. |
| F3 | Database unreachable | Requests hang: no acquire timeout and no query deadline (`backend/docstore/__init__.py:73,119,149`). `/api/` still says "ok" (`backend/routes/app_info.py:12-16`). The start-up lock waits indefinitely. | HA-04: timeouts and explicit 503s. HA-03: readiness fails, so the router stops sending traffic. | None at the application layer. Database HA is Neon's (Client plan). |
| F4 | Pool exhaustion | Concurrent wallet recomputes can deadlock the pool (`backend/routes/billing.py:159-165`). Others queue without bound. | HA-04: acquire timeout and a single-connection lock helper. The billing call site changes after #37 (RR-4). | Connection budget across instances: Client plan limits. |
| F5 | Slow or failing vendor (Kredo, OpenAI, Gemini, Cloudinary) | Per-call timeouts of 10 to 60 s exist for most; there are none for OpenAI, Gemini and Cloudinary (`backend/llm_compat.py:75,98`, `backend/core/storage.py:59`). No breaker, so worker capacity is consumed. | HA-03: explicit timeouts and a degraded signal. Breakers deferred (HA-07 test plan). | A breaker is an explicit deferral; the release blocker is recorded in HA-07. |
| F6 | Duplicate or replayed CarTrust webhook | Compare-and-set prevents status and charge duplication (`backend/routes/cartrust.py:397-398,527-555`). Content can be overwritten (RR-5). A replay is accepted: no timestamp window, and legacy schemes have no timestamp (`backend/routes/cartrust.py:241-264`). | #37 RR-5 (content). HA-05: receipt persisted first, event dedup, timestamp window, reconciliation poll. | Kredo's retry policy (Client or vendor). |
| F7 | Webhook during a deploy or crash | The 60 s PDF fetch runs before the 200 (`backend/routes/cartrust.py:285`). A kill mid-fetch loses the event unless Kredo retries. | HA-05: persist the receipt, acknowledge, then process from the outbox. | as F6 |
| F8 | Lost response then retry (payment, refund, submission) | Submissions are safe (key plus unique index). Payments are safe only if the optional key is sent, and the admin client does not send it (`mobile/src/components/AdminBillingCockpit.tsx:625`). Refunds have no key (`backend/routes/billing.py:624-651`). | #37 RR-3 (payments). HA-05: the same pattern for refunds and other money paths, with tests. | — |
| F9 | Concurrent start of two instances | Unique-index builds race outside the start-up lock (`backend/server.py:325-331`). A failed build stops the instance from starting. | HA-04: build under the lock, plus a test. ADR-HA-5: destructive steps become one-off jobs. | — |
| F10 | Rolling deploy (old and new versions together) | Safe only while the DDL is additive. A `drop_index` runs on the first new start (`backend/unique_indexes.py:50`). | ADR-HA-5: expand/contract, ledger, migration job (HA-04 design, HA-06 runner). | Client approves each migration sequence. |
| F11 | Writer failover (Neon) | The pool keeps dead connections until errors surface. There is no endpoint switch without a restart. An asynchronous replica can lose acknowledged writes, including payments. | HA-04: pool rebuild on connection errors and a classified-transient retry (never on an ambiguous commit). Infrastructure phase: fencing and position checks (brief 8.6). | **RPO for financial data is a Client decision** (ADR-HA-1). |
| F12 | Split brain (two writers) | Not possible today: one database URL. | ADR-HA-1: never auto-promote. Fencing is the failover controller's job (future). | Infrastructure phase. |
| F13 | Region loss (backend) | Total outage: one region, one provider. The web bundle and apps point at one hostname. | ADR-HA-4: same hostname, standby provider (future). HA-06: portable image. | Client: standby provider, DNS or traffic manager. |
| F14 | Region loss (database) | Total outage. | DR replica plus restore drills (future, brief 8.2-8.3). | Client: region and residency (POPIA, cross-border transfer). |
| F15 | Secret compromise or rotation | Rotating `JWT_SECRET` signs out every user. There is no `kid` (`backend/core/auth.py:30-37`). `PUBLIC_PDF_SECRET` falls back to a literal (`backend/routes/public_valuation.py:70-74`). | HA-02: require `PUBLIC_PDF_SECRET` in production; accept a previous JWT key for verification. | Client: secret custody per provider. |
| F16 | Object storage outage | Uploads fall back to base64 in Postgres, so there is no loss (`backend/core/storage.py:66-67`). Public photo URLs do not load. | No change in this phase (brief 4.7). | Client: Cloudinary plan and backups. |
| F17 | Local disk loss | Only the uploaded catalogue file copy is lost (`backend/routes/vehicles.py:44-55`); the database is authoritative. Chromium is re-downloaded (`backend/services/playwright_bootstrap.py:110-146`). | HA-05: stop relying on the file. HA-06: Chromium in the image. | — |
| F18 | Monitoring outage, or shared-fate monitoring | There is no monitoring today. | HA-03: endpoints and structured logs ready for an external monitor. | Client: an independent monitoring provider (brief 3, 8.7). |

## 4. Service objectives

The brief's targets (section 9: 99.99%, application failover under 30 s, database failover under 5 min, RPO under
5 s) cannot be claimed for this system yet. These four items block them:

- F2: single replica until HA-05;
- F3/F4: no timeouts;
- F11: an RPO decision for payments;
- F13/F14: one provider and one region.

Targets are set only after drills (brief 9).
