# Background processing and asynchronous work

**Living reference — v2.0 | 2026-12-09**  
**Inspected baseline:** [main @ 7f4dd8cc](https://github.com/seantunley/tradeapp/tree/7f4dd8cc5cb00583186e71567c43f6e9a03ce164). Code and repository evidence only; no live configuration or test certification. Proposed controls are explicitly identified. See [maintenance index](technical-reference.md).

## Execution and durability

```mermaid
flowchart TD
  A[Business change] --> D[(Committed data)]
  D --> O[Durable notification outbox]
  O --> J[Job execution]
  J --> P[Provider]
  P -->|Success| S[Delivery recorded]
  P -->|Failure| R[Retry or visible failure]
  R --> J
  J --> L[Job health and logs]
```

The repo has shared job_loop, notify_outbox, ops_outbox and ops_jobs modules, plus log scans and weekly summaries. The existing audit document records that repeating jobs run through job_loop and report passes. Distinguish durable queued work from in-memory retries; an attempted notification is not delivery. Verify each job's lock/claim, retry, dedupe, concurrency and crash semantics before adding replicas.

For each job record trigger, owner, input/output, persistence, idempotency key, retry cap and backoff, failure escalation, recovery command and cost. Proposed verification: process restart between claim and completion, duplicate worker, provider timeout and exhaustion, poison item and queue backlog. Sources: [job loop](../../backend/core/job_loop.py), [outbox](../../backend/core/notify_outbox.py), [ops outbox](../../backend/core/ops_outbox.py), [audit](audit-and-logging.md). Live worker count and queue state not verified.


## 2. Durable notification queue protocol
[notify_outbox](../../backend/core/notify_outbox.py) record: _id=id=event key, channel, to, payload, status, attempts, next_at, lease_token, lease_until, created_at. enqueue uses savepoint and unique key; duplicate is no-op; after_commit nudges worker. Caller must enqueue inside the business transaction for atomicity; kick is only best-effort.
```mermaid
stateDiagram-v2
 [*] --> pending: enqueue
 pending --> pending: lease claim
 pending --> sent: provider success and fenced mark
 pending --> pending: retry with backoff
 pending --> failed: permanent refusal
 pending --> dead: retry limit
```
Batch 20, lease 120 s, send timeout 30 s, max 10 attempts, normal sweep 15 s. Backoff starts 30 s, doubles to 1 h. Deferred feature pause does not count as failure. Delivery at least once, not exactly once; provider may accept then process dies before mark. Retry may narrow push recipient payload. No recipients/unconfigured provider can count as done, not proof delivery. Dead row retained and support emailed once; no dedicated admin dead-row list at baseline.

## 3. Scheduling and operations queue
job_loop.run_tracked records attempt/success/error/next run; logs failure and continues. shared schedule in economy mode wakes every 6 h, activity schedule follows writes within 60 s, always retains interval; next_wait may calculate deadline; event can wake. Source core/economy.py, core/job_loop.py, core/ops_jobs.py. Operations alerts use separate SQL outbox with claim token, batch 10, deadline 15 s, max 12 attempts; replay is explicit and idempotency namespace stable. It is independent from business notifications only if OPS_DATABASE_URL configured.

| Work family | Source | Failure/recovery |
| --- | --- | --- |
| Notification delivery | core/notify_outbox.py | Retry/dead state, reconcile provider outcome |
| Audit/log scans | governance, core/log_scans.py, audit_integrity.py | Track backlog, seal and findings; preserve evidence |
| Cover expiry / weekly summary | core/deals.py, weekly_summary.py | Idempotent state and notices; verify time boundaries |
| Catalogue/startup migration | core/startup.py | Version marker, readiness, no silent destructive reseed |
| Media/PDF cleanup | photo_store.py, stored_documents.py | Sweep locks, retained references, trash |
| Supplier retry | routes/cartrust.py | Delivery lease and fenced status |
| Operations alerts | core/ops_outbox.py | Due SQL index, claim/replay, independent store |

Variables APP_ECONOMY_MODE, SUPPORT_EMAIL, provider credentials, OPS_DATABASE_URL, OPS_ALERT_WEBHOOK_URL/TOKEN, retention settings in register. For each added job document exact trigger/interval, claim scope, durable vs process-local state, dedupe, retries, next run, failure visibility and shutdown behavior. Test crash after claim, after provider success before mark, concurrent workers, exhausted retry and restart. One replica currently; don't infer all jobs are replica-safe.

## Revision history

| Date | Version | Change |
| --- | --- | --- |
| 2026-12-09 | 1.0 | Initial living reference; refresh with relevant changes |

| 2026-12-09 | 2.0 | Engineering configuration, implementation and operational verification expanded |
