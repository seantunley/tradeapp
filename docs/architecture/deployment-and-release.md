# Deployment, CI/CD and release management

**Living reference — v1.0 | 2026-12-09**  
**Inspected baseline:** [main @ 7f4dd8cc](https://github.com/seantunley/tradeapp/tree/7f4dd8cc5cb00583186e71567c43f6e9a03ce164). Code and repository evidence only; no live configuration or test certification. Proposed controls are explicitly identified. See [maintenance index](technical-reference.md).

## Delivery architecture

```mermaid
flowchart LR
  D[Branch and PR] --> C[CI and container checks]
  C --> R[Review and merge]
  R --> B[Provider builds]
  B --> W[Vercel web]
  B --> A[Railway API]
  A --> H[Live and readiness]
  W --> T[Smoke checks]
  H --> T
  T -->|Failure| X[Controlled rollback]
```

Repository workflow files: [ci.yml](../../.github/workflows/ci.yml), [container.yml](../../.github/workflows/container.yml), [release-please.yml](../../.github/workflows/release-please.yml), [uptime.yml](../../.github/workflows/uptime.yml). Existing [deployment foundation](../deployment/development-foundation.md) and [hosted architecture](hosted-development-2026-12-04.md) contain environment details. Do not infer current branch protections or provider deployment triggers from names alone.

Release checklist: record reviewed commit and check results; identify migration ordering and rollback compatibility; confirm provider environment variable names without values; deploy in approved environment; inspect readiness, TLS, auth, one synthetic submission and media/report path; monitor error rates and latency; document deployment IDs and rollback decision. Frontend and backend compatibility must survive staggered release. Never run a destructive migration solely to roll back app code. Actual CI runs and live release configuration not checked for this reference.

## Revision history

| Date | Version | Change |
| --- | --- | --- |
| 2026-12-09 | 1.0 | Initial living reference; refresh with relevant changes |
