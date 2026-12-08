# HA target architecture and failure model

This is the brief's target (section 3) adapted to the stack verified in [ha-inventory.md](ha-inventory.md). Decisions
are in [ha-decisions.md](ha-decisions.md). Nothing marked *future* is provisioned or authorised by this phase.

**Revision 3:** the DR copy follows ADR-HA-5's conditional topology (HA-R14). **Revision 2:** the failure model
reflects the code at `edf391a` (the gap-matrix delta). Rows F2, F6, F8, F11 and F15
changed. Objectives and runbooks moved to [ha-slo-and-operations.md](ha-slo-and-operations.md).

## 1. Hosted development (4 December 2026)

See the [dated hosted-development record](hosted-development-2026-12-04.md) for the Cloudflare configuration, routing, rate limiting and deferred production tasks as set up and tested on 4 December 2026. Its dashboard settings have not been re-read since; its code-side claims were re-checked against `main` on 8 December. The earlier pre-hosting snapshot is retained in Git history.

```mermaid
flowchart TD
  U["External testers / installed PWA"] -->|HTTPS| E["Cloudflare Worker: tradeapp-test<br/>DDoS baseline, screening, rate limits"]
  E -->|non-API; bypass credential| W["Vercel static web<br/>deployment protection"]
  E -->|API; origin secret and visitor IP| P["Railway development / Amsterdam<br/>FastAPI + Uvicorn"]
  P -->|TLS| D[("Neon PostgreSQL 18 / Frankfurt")]
  P --> J["In-process jobs and operations"]
  P --> C["Files in PostgreSQL for now<br/>private R2 later"]
  P --> V["Vendor integrations"]
  X["Direct access"] -->|403 normal API paths| P
  H["Direct exact GET/HEAD live/ready"] --> P
  E --> L["Cloudflare Observability"]
```

Provider regions and storage reflect the recorded development baseline. Integration migration and general/sensitive limit thresholds remain to be independently verified. Direct Railway remains network reachable. Production DNS, managed WAF, HA and DR are deferred.

## 2. Target for this stack

A target, not built. On `main` today there is one backend server; e-mail is the only outbox, and the only fenced lease
is the one-off CarTrust seal migration's. What is built and what is open is in the gap matrix and the plan (being
refreshed in #374, in review). Per the owner's design principle (8 December 2026: fast, efficient and cost-effective,
in balance; speed first, never eating the profit), each part of this target is added when the business needs it, with
its running cost stated next to what it buys.

```mermaid
flowchart TD
  U[Customers: web / PWA] --> R[Cloudflare custom domain / DNS / managed WAF<br/>traffic routing - future production]
  R --> W[Vercel: static Expo web export<br/>multi-region CDN]
  R --> A[Primary backend: Railway EU<br/>N stateless containers, same image SHA]
  R -.-> B[Standby backend: second provider or region<br/>same image SHA - future]
  A -->|writer endpoint| D[(Authoritative PostgreSQL writer<br/>Neon EU)]
  B -->|writer endpoint| D
  A -.->|opt-in stale reads only| RR[(Read replica - future<br/>points at writer until verified)]
  D -. physical if offered, else logical - ADR-HA-5 .-> E[(DR copy, other region or provider - future)]
  D -. independent native backups, pg_dump .-> BK[(Backups + pg_restore drills - future)]
  A --> Q[Jobs + outbox in PostgreSQL<br/>leases with fencing tokens]
  B --> Q
  Q --> D
  A --> S[Files: PostgreSQL for now<br/>private Cloudflare R2 later, SEC-04]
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

**Effect today** describes one backend process as the code stood at `edf391a` (30 November 2026); it is dated, not
current. Since then billing has been removed (3 December, so F4's wallet deadlock no longer exists), the operations
console and `/api/operations/live` and `/ready` have been added (F18), and edge rate limits have been added in the
development Cloudflare Worker (the app keeps its own per-route limits). For each row's status on `main`, read the gap matrix (refreshed in #374, in review). Where it
differs, **N>1** describes running two or more instances without the HA PRs.

| # | Failure mode | Effect today | Mitigation (PR) | Residual risk / client input |
|---|---|---|---|---|
| F1 | Backend process crash or redeploy | Requests in flight fail. Kredo market-value tasks are lost and re-tried after 90 s (`backend/routes/kredo.py:303-307`). A push or e-mail between commit and send is lost (`backend/core/notifications.py:10-17`). Queued system-log entries are lost (`backend/governance.py:224-266`). | HA-03: readiness lets the router drain before shutdown. HA-05: outbox and job contract. HA-07: crash tests. | In-flight non-idempotent requests still need client keys (F8). |
| F2 | Two or more instances (N>1) | **Kredo token thrash**: each auth invalidates the other's token. **Duplicate invoice e-mails** from every instance's retry loop. **Stale picker cache.** The JLR concurrency limit becomes 2 × N. (INV number gaps and duplicate invoices are fixed at `edf391a` by the invoice ledger.) | HA-05a/b: leases with database-clock fencing, the shared Kredo token, the outbox, and a cache key from the shared marker. | **One replica until the full gate in [ha-plan.md](ha-plan.md) section 4** (HA-02, HA-03, HA-04, HA-05a/b and the HA-07 two-process drills). |
| F3 | Database unreachable | Requests hang: no acquire timeout and no query deadline (`backend/docstore/__init__.py:73,119,149`). `/api/` still says "ok" (`backend/routes/app_info.py:12-16`). The start-up lock waits indefinitely. | HA-04: timeouts and explicit 503s. HA-03: readiness fails, so the router stops sending traffic. | None at the application layer. Database HA is Neon's (Client plan). |
| F4 | Pool exhaustion | Concurrent wallet recomputes can deadlock the pool (`backend/routes/billing.py:159-165`). Others queue without bound. | HA-04: acquire timeout and a single-connection lock helper. The billing call site changes after #37 (RR-4). | Connection budget across instances: Client plan limits. |
| F5 | Slow or failing vendor (Kredo, OpenAI, Gemini) | Per-call timeouts of 10 to 60 s exist for most; there are none for OpenAI and Gemini (`backend/llm_compat.py:75,98`). Cloudinary was removed on 2 December 2026. No breaker, so worker capacity is consumed. | HA-03: explicit timeouts and a degraded signal. Breakers deferred (HA-07 test plan). | A breaker is an explicit deferral; the release blocker is recorded in HA-07. |
| F6 | Duplicate or replayed CarTrust webhook | Compare-and-set prevents status and charge duplication. Since `6588832`, content is refreshed only from a verified fetch and ownership is never removed. A replay is still accepted: there is no timestamp window. | HA-05b: receipt persisted first, event dedup, timestamp window, reconciliation poll. | Kredo's retry policy (Client or vendor). |
| F7 | Webhook during a deploy or crash | The 60 s PDF fetch runs before the 200 (`backend/routes/cartrust.py:285`). A kill mid-fetch loses the event unless Kredo retries. | HA-05: persist the receipt, acknowledge, then process from the outbox. | as F6 |
| F8 | Lost response then retry (payment, refund, submission) | **Safe at `edf391a`.** Submissions, payments and refunds require keys bound to the payload, under per-key locks. The admin app keeps unconfirmed attempts on the device (`0e72145`, `0d4677b`, `ed28901`). | HA-05a generalises the scheme (`idempotency.py`) for new money paths. | — |
| F9 | Concurrent start of two instances | Unique-index builds race outside the start-up lock (`backend/server.py:325-331`). A failed build stops the instance from starting. | HA-04: build under the lock, plus a test. ADR-HA-5: destructive steps become one-off jobs. | — |
| F10 | Rolling deploy (old and new versions together) | Safe only while the DDL is additive. A `drop_index` runs on the first new start (`backend/unique_indexes.py:50`). | ADR-HA-5: expand/contract, ledger, migration job (HA-04 design, HA-06 runner). | Client approves each migration sequence. |
| F11 | Writer failover or loss | The pool keeps dead connections until errors surface. There is no endpoint switch without a restart. Neon's managed availability covers compute loss; read replicas share storage and are not DR (to verify on the plan). An independent copy is needed for region, storage or provider loss. | HA-04: pool rebuild on connection errors and a classified-transient retry (never on an ambiguous commit). ADR-HA-1: the operator procedure with external fencing, position or reconciliation checks, and integrity checks. | **RPO for financial data is a Client decision**; RTO and RPO are provisional until drilled. |
| F12 | Split brain (two writers) | Not possible today: one database URL. | ADR-HA-1: never auto-promote. Fencing is the failover controller's job (future). | Infrastructure phase. |
| F13 | Region loss (backend) | Total outage: one region, one provider. The web bundle and apps point at one hostname. | ADR-HA-4: same hostname, standby provider (future). HA-06: portable image. | Client: standby provider, DNS or traffic manager. |
| F14 | Region loss (database) | Total outage. | DR replica plus restore drills (future, brief 8.2-8.3). | Client: region and residency (POPIA, cross-border transfer). |
| F15 | Secret compromise or rotation | Rotating `JWT_SECRET` signs out every user, and there is no `kid`. (Since `cff44f2`, production refuses to start without a real `PUBLIC_PDF_SECRET`.) | HA-02: `kid` and a previous-key window. ADR-HA-7: immediate removal on compromise, plus a deny list for targeted revocation. | Client: secret custody per provider. |
| F16 | Object storage outage | No separate store today: files are kept in postgresql for development; private cloudflare r2 comes with sec-04 (`backend/core/storage.py`), so files share the database's availability and backups. | R2 adds signed, expiring links (SEC-04). | Client: the R2 bucket, its region and backups. |
| F17 | Local disk loss | Only the uploaded catalogue file copy is lost (`backend/routes/vehicles.py:44-55`); the database is authoritative. Chromium is re-downloaded (`backend/services/playwright_bootstrap.py:110-146`). | HA-05: stop relying on the file. HA-06: Chromium in the image. | — |
| F18 | Monitoring outage, or shared-fate monitoring | There is no monitoring today. | HA-03: endpoints and structured logs ready for an external monitor. | Client: an independent monitoring provider (brief 3, 8.7). |

## 4. Service objectives

The brief's targets (section 9) cannot be claimed for this system yet. These items block them:
- F2: one replica until the full release gate;
- F3/F4: no timeouts;
- F11: an RPO decision for payments, and an independent DR copy;
- F13/F14: one provider and one region.

How availability, latency, RTO and RPO are defined and measured, the alert thresholds, the runbooks and the decision
register are in [ha-slo-and-operations.md](ha-slo-and-operations.md). Targets become commitments only after drills
(brief 9).
