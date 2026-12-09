# Technical debt, decisions and roadmap

**Living reference — v3.0 | 2026-12-09**  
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
| Cloudflare origin rollout | Optional gate and Worker protection; Worker v12 verified; origin enforcement and zone settings unverified |
| Economy mode | Lower idle compute cost, possible cold-start latency; commercial launch requires explicit decision |
| HA target | Current observed Railway one replica; process-local caches/counters limit replica readiness |
| Billing removal | Legacy data migration; proposed third-party platform, trial settings separate |
| Regional permissions | Not established in inspected baseline; update only on actual merge |

## 3. Evidence-driven technical debt register
| ID | Risk or unknown | Evidence / acceptance | Priority |
| --- | --- | --- | --- |
| DOC-DB | Live catalog verified; runtime role/restore gaps | Read-only provider inspection, catalog/index diff and sanitized key types | Critical |
| DOC-EDGE | Worker source verified; zone and bucket configuration gaps | Capture redacted config, direct origin negative test, private object checks | Critical |
| DOC-DR | No measured restore | Isolated DB+R2+keys restore, RTO/RPO owner acceptance | Critical |
| DOC-CFG | Railway names only, frontend targets only | Private nonsecret settings snapshot, protected secret custody | High |
| DOC-DEP | Repository/deployed revision drift | Compare successful deploy SHA, verify watch paths and asset coverage | High |
| DOC-HA | In-process change signal/threat counters | Shared state design and multi-replica failure testing before scaling | High |
| DOC-PERF | No measured user-visible latency budgets | Trace cold/warm load, API, DB, render and costs | High |
| DOC-SEC | Audit/ops optional variables not listed | Verify actual live settings and independent evidence | High |
| DOC-BILL | Trial variables not in baseline | Map trial ownership, approve entitlement design before production | Medium |
These are documentation verification items, not newly opened GitHub issues or findings of compromise. Each closure needs evidence, owner, actual date and PR reference. Existing HA plan and audit docs remain authoritative for their specific history.

## 4. Current evidence and decision dependencies (supersedes initial evidence table where newer)

| Item | Status at 2026-12-09 | Closure requirement |
| --- | --- | --- |
| DOC-DB | Live development catalog verified: 77 tables, 342 indexes, 84 triggers; 6 h retained history | Confirm runtime least-privilege role and TLS, independent backups and restore |
| DOC-EDGE | Worker v12 deployed source verified, EU destination corroborated | Zone permission, actual WAF/settings, R2 bucket/lifecycle/access, negative origin verification |
| DOC-DR | Recovery dependency and drill runbook documented | Approved independent DB/object backups, escrow, measured drill and RPO/RTO |
| DOC-OPS | Schema v5 and lifecycle/threshold/control contracts reviewed | Verify separate operations store, actual thresholds/retention, alerts and watchdog exercise |
| DOC-AUDIT | Event registry and seal/scan/maintenance contract documented; live triggers observed | Runtime role and key, external anchor and negative mutation/tamper verification |
| DOC-CFG | Provider names and source defaults recorded, values withheld | Private configuration manifest and recovery custody, never secrets in Git |
| DOC-PERF | Source limits/consistency boundaries documented | Repeatable traces and load curves on representative synthetic fixture |
| DOC-HA | Current single-replica and process-local risks documented | Shared signal/threat coordination, tested writer fencing, failure domains and failover |
| DOC-ENT | Billing removal and entitlement proposals distinguished | Owner selects entitlement/billing design and approval tests before production |
| DOC-GOV | Manual doc standard and index present | Implement separate governance specification, test gate and require status check |

```mermaid
flowchart LR
 C[Configuration custody] --> R[Independent backups and recovery]
 A[Audit key and role validation] --> R
 E[Edge and R2 verification] --> R
 R --> H[Approved commercial recovery posture]
 M[Measured capacity and latency] --> S[Replica and HA decisions]
 O[Independent operations store] --> S
 S --> H
 G[Documentation governance] --> D[Ongoing change evidence]
 D --> H
```

Proposed sequencing, not approved implementation tickets: first ensure recoverability and verifiable trust boundaries, then establish workload measurements and independent monitoring, then evaluate multi-replica/HA readiness. In parallel implement documentation governance so changes do not invalidate this evidence silently. For each item record accountable owner, actual issue/PR, acceptance test, measured result, deployment revision and residual risk. Do not equate roadmap text with a newly created issue or commitment to a date. Do not infer current production state from development observations. Historical HA documents remain historical decision evidence; actual provider snapshot and current source contracts supersede outdated status statements.

## Corrected evidence status and governance dependency

The earlier DOC-DB and DOC-EDGE rows describe the initial backlog. They are not current
claims that no live evidence exists: the dated
[Neon catalog](neon-live-catalog-2026-12-09.md) and
[Cloudflare observation](cloudflare-live-configuration-2026-12-09.md) now record partial
provider evidence. Remaining work is direct EU R2 management/lifecycle verification,
zone access, runtime settings and an actual coordinated restore drill. Preserve both
the historical observation and its limits; do not overwrite evidence dates in a source PR.

Documentation governance is proposed under issue #790, depending on the unmerged
architecture library #766. Its deterministic checks, registry and renderer do not make
source-depth acceptance or protected merge settings automatic. The
[review matrix](../documentation-review-status.md) identifies per-reference gaps, while
the [activation procedure](../documentation-runbook.md#deployment-and-recovery) records
the exact owner-authorized settings and fixture evidence still needed. None of these
governance steps deploy application behavior or certify production recovery readiness.

## Revision history

| Date | Version | Change |
| --- | --- | --- |
| 2026-12-09 | 1.0 | Initial living reference; refresh with relevant changes |
| 2026-12-09 | 2.0 | Added technical implementation, settings, test and maintenance details |
| 2026-12-09 | 3.0 | Added source-grounded implementation, operational verification and recovery contracts |
| 2026-12-09 | Governance review | Added source-specific execution/failure evidence; independent depth acceptance remains pending (#790) |
