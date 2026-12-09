# Performance and capacity architecture

**Living reference — v1.0 | 2026-12-09**  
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

## Revision history

| Date | Version | Change |
| --- | --- | --- |
| 2026-12-09 | 1.0 | Initial living reference; refresh with relevant changes |
