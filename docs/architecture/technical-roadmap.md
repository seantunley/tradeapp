# Technical debt, decisions and roadmap

**Living reference — v2.0 | 2026-12-09**  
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


## 2. Architecture decision and verification template
Use one ADR per irreversible or cross-cutting change. Required fields: ID/title, date, status (proposed/accepted/implemented/superseded), owner, context and evidence, constraints, alternatives, decision, security/performance/cost consequences, rollback path, affected docs, test results, actual deployment SHA and open risks. Preserve historical snapshots; an accepted design is not deployed until independently verified.

| Existing decision evidence | Current implication |
| --- | --- |
| PostgreSQL docstore | Compatibility vs rewriting all Mongo-style queries; dual raw/doc semantics and index contract |
| One codebase Expo | PWA and native share domain logic; worker/native update differences |
| Private R2 | Object names content-addressed, encrypted; requires coordinated DB/object recovery |
| Cloudflare origin rollout | Optional gate and Worker protection; live state pending verification |
| Economy mode | Lower idle compute cost, possible cold-start latency; commercial launch requires explicit decision |
| HA target | Current observed Railway one replica; process-local caches/counters limit replica readiness |
| Billing removal | Legacy data migration; proposed third-party platform, trial settings separate |
| Regional permissions | Not established in inspected baseline; update only on actual merge |

## 3. Evidence-driven technical debt register
| ID | Risk or unknown | Evidence / acceptance | Priority |
| --- | --- | --- | --- |
| DOC-DB | No live Neon schema/role/backup evidence | Read-only provider inspection, catalog/index diff and sanitized key types | Critical |
| DOC-EDGE | No live Worker/WAF/cache/R2 verification | Capture redacted config, direct origin negative test, private object checks | Critical |
| DOC-DR | No measured restore | Isolated DB+R2+keys restore, RTO/RPO owner acceptance | Critical |
| DOC-CFG | Railway names only, frontend targets only | Private nonsecret settings snapshot, protected secret custody | High |
| DOC-DEP | Repository/deployed revision drift | Compare successful deploy SHA, verify watch paths and asset coverage | High |
| DOC-HA | In-process change signal/threat counters | Shared state design and multi-replica failure testing before scaling | High |
| DOC-PERF | No measured user-visible latency budgets | Trace cold/warm load, API, DB, render and costs | High |
| DOC-SEC | Audit/ops optional variables not listed | Verify actual live settings and independent evidence | High |
| DOC-BILL | Trial variables not in baseline | Map trial ownership, approve entitlement design before production | Medium |
These are documentation verification items, not newly opened GitHub issues or findings of compromise. Each closure needs evidence, owner, actual date and PR reference. Existing HA plan and audit docs remain authoritative for their specific history.

## Revision history

| Date | Version | Change |
| --- | --- | --- |
| 2026-12-09 | 1.0 | Initial living reference; refresh with relevant changes |

| 2026-12-09 | 2.0 | Added technical implementation, settings, test and maintenance details |
