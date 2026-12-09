# Technical debt, decisions and roadmap

**Living reference — v1.0 | 2026-12-09**  
**Inspected baseline:** [main @ 7f4dd8cc](https://github.com/seantunley/tradeapp/tree/7f4dd8cc5cb00583186e71567c43f6e9a03ce164). Code and repository evidence only; no live configuration or test certification. Proposed controls are explicitly identified. See [maintenance index](technical-reference.md).

## Decision lifecycle

```mermaid
flowchart LR
  P[Problem or evidence] --> O[Options and tradeoffs]
  O --> D[Owner decision]
  D --> I[Implementation PR]
  I --> V[Verify code and deployment]
  V --> H[Update living docs and decision record]
```

Existing [HA decisions](ha-decisions.md), [gap matrix](ha-gap-matrix.md), [target](ha-target.md) and [plan](ha-plan.md) are the canonical HA decision/roadmap references. Preserve history; do not overwrite historical decisions as if they never happened. For other decisions record date, owner, context, options, security/performance/cost implications, selected option, reversibility, PR and evidence; mark proposed, accepted, implemented or superseded.

| Outstanding evidence / documentation work | Proposed priority |
| --- | --- |
| Live database inventory and restore drill | Critical |
| Verify provider settings and media migration coverage | Critical |
| Refresh tenancy after approved hierarchy work | High |
| Measured frontend and backend latency budgets | High |
| Integration contracts, failure and cost inventory | High |
| Validate documentation against open PRs when merged | High |
| Confirm billing product and policy before implementation | Medium |

This is an initial documentation backlog, not a live GitHub issue audit. Track execution in issues and link them rather than claiming completion here.

## Revision history

| Date | Version | Change |
| --- | --- | --- |
| 2026-12-09 | 1.0 | Initial living reference; refresh with relevant changes |
