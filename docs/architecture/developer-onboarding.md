# Developer onboarding and maintenance

**Living reference — v1.0 | 2026-12-09**  
**Inspected baseline:** [main @ 7f4dd8cc](https://github.com/seantunley/tradeapp/tree/7f4dd8cc5cb00583186e71567c43f6e9a03ce164). Code and repository evidence only; no live configuration or test certification. Proposed controls are explicitly identified. See [maintenance index](technical-reference.md).

## First contribution

```mermaid
flowchart LR
  R[Read README and technical index] --> E[Isolated environment]
  E --> C[Install pinned dependencies]
  C --> D[Local DB and synthetic fixtures]
  D --> T[Run applicable tests]
  T --> P[Branch and focused PR]
  P --> V[Review docs and security]
```

Start with [README](../../README.md), [CLAUDE.md](../../CLAUDE.md), [deployment foundation](../deployment/development-foundation.md) and [API reference](../../API_REFERENCE.md). Backend dependency files and [example env](../../backend/.env.example) are setup inputs; use only nonproduction credentials and isolated database. Check repository commands before running migrations or scripts. Do not copy live secrets into local files committed to Git.

Map your feature to route, service, document collection, client screen/hook and tests. Check permission scope and audit consequences before writing. Use conventional PR titles, focused changes and evidence. Update the appropriate living docs and revision entries; flag unresolved deployment steps. Never assume open PRs are merged. This guide links authoritative setup rather than duplicating commands that can drift.

## Revision history

| Date | Version | Change |
| --- | --- | --- |
| 2026-12-09 | 1.0 | Initial living reference; refresh with relevant changes |
