# Background processing and asynchronous work

**Living reference — v1.0 | 2026-12-09**  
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

## Revision history

| Date | Version | Change |
| --- | --- | --- |
| 2026-12-09 | 1.0 | Initial living reference; refresh with relevant changes |
