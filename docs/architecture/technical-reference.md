# TradeAPP living technical reference

**Version 3.4 | 2026-12-09 | code baseline [7f4dd8cc](https://github.com/seantunley/tradeapp/tree/7f4dd8cc5cb00583186e71567c43f6e9a03ce164)**

This index is the entry point for maintainers. Diagrams are Mermaid text rendered by GitHub and versioned with code. Existing records remain authoritative for their topics; do not create competing copies. The code baseline is not a live deployment certification. Each reference distinguishes inspected code, recorded configuration, proposals and missing evidence.

## Technical library

- [Documentation governance maintainer runbook](../documentation-runbook.md)
- [Documentation quality review status](../documentation-review-status.md)
- [Documentation standard](../../DOCUMENTATION_STANDARD.md)
- [Coverage and module registry](../documentation-registry.json)
- [Static source facts](source-inventory.json)

- [Neon live database catalog — 2026-12-09](neon-live-catalog-2026-12-09.md)
- [Cloudflare live Worker and R2 configuration — 2026-12-09](cloudflare-live-configuration-2026-12-09.md)

- [Full configuration register](configuration-register.md)
- [Verified hosting snapshot — 2026-12-09](hosting-configuration-2026-12-09.md)
- [Database collection register](database-collection-register.md)

- [Database structure and persistence](database-architecture.md)
- [Security and data protection](security-architecture.md)
- [Application workflows and business lifecycle](workflow-architecture.md)
- [Progressive web app architecture](pwa-architecture.md)
- [Permissions and tenancy](tenancy-architecture.md)
- [API architecture and contracts](api-architecture.md)
- [Disaster recovery and restoration runbook](disaster-recovery.md)
- [Deployment, CI/CD and release management](deployment-and-release.md)
- [Performance and capacity architecture](performance-architecture.md)
- [External integrations and failure handling](integrations-architecture.md)
- [File and media architecture](media-architecture.md)
- [Testing and quality assurance](testing-and-quality.md)
- [Background processing and asynchronous work](background-processing.md)
- [Data governance and privacy engineering](data-governance.md)
- [Frontend structure and design system](frontend-architecture.md)
- [Reports, PDF generation and document integrity](reporting-architecture.md)
- [Billing, subscriptions and entitlements](billing-architecture.md)
- [Developer onboarding and maintenance](developer-onboarding.md)
- [Technical debt, decisions and roadmap](technical-roadmap.md)

## Dedicated module references

- [Rewards, referrals and voucher ledger](rewards-architecture.md)
- [Advertising placements and images](advertising-architecture.md)
- [Public valuation portal and delivery](public-valuation-architecture.md)
- [Licence-disc scanning and telemetry](licence-disc-scanning-architecture.md)
- [AI provider controls and durable processing](ai-processing-architecture.md)

These supplement cross-cutting architecture rather than duplicate it. Additional dedicated coverage still needs a source-to-document gap review, especially catalogue administration, dealer onboarding, supplier management, saved searches, individual report-order workflows and statistics. Feature availability depends on deployed flags and revision.

## Existing architecture and operations

- [Infrastructure](hosted-development-2026-12-04.md)
- [HA plan](ha-plan.md)
- [HA inventory](ha-inventory.md)
- [HA decisions](ha-decisions.md)
- [HA target](ha-target.md)
- [HA gap matrix](ha-gap-matrix.md)
- [HA SLO and operations](ha-slo-and-operations.md)
- [Audit and logging](audit-and-logging.md)
- [Operations control centre](operations-control-centre.md)
- [Deployment foundation](../deployment/development-foundation.md)
- [Monitoring runbook](../deployment/monitoring.md)
- [Cloudflare rollout](../cloudflare-origin-rollout.md)
- [Web cookie rollout](../deployment/web-session-cookie.md)
- [API reference](../../API_REFERENCE.md)

## Depth and evidence standard

Each topic must describe implementation boundaries, concrete data and execution contracts, defaults and variable names, failure and recovery behavior, source/test references, and a dated evidence status. Use the configuration register for cross-cutting names; do not duplicate secret values. Update docs with exact deployed evidence when available, not merely a code commit. This revision expands all 19 new references; existing historical documents are preserved. Database catalog and deployed Cloudflare Worker source verified; EU R2 migration destination corroborated. Zone permissions, direct bucket management configuration, runtime connection values and restore tests remain outstanding.

## Engineering-reference completion gate

The governance implementation introduces the `documentation-governance` CI check,
with a source-to-document registry, PR declarations, static inventories and offline
Mermaid rendering. It is staged for review; protected-branch activation and independent
source-depth acceptance are still required. See the runbook and review matrix above.

Do not equate a topic heading, line count, or generated inventory with completion. A topic can be called source-complete only after it has been reviewed against this checklist and each nonapplicable item explained:

| Requirement | Evidence required |
| --- | --- |
| Boundaries and diagrams | Actual runtime components, data/sequence/state diagram, trust and failure boundaries; render checked |
| Implementation | Paths and functions, call/lock order, actual data and state transitions, invariants and side effects |
| Configuration | Variable names, code defaults, valid values, required/optional, redacted deployed evidence where accessible |
| Contracts | Request/response or record fields, scopes, validation, limits, errors, compatibility |
| Reliability | Transaction/rollback, idempotency, concurrency, retries, timeouts, recovery and monitoring |
| Security | Role and row checks, credential handling, encryption, privacy, misuse/negative tests |
| Operations | Reproducible build/test/diagnostic commands, expected results and recovery procedure; no unapproved destructive steps |
| Evidence status | Code SHA, dated provider observations, unknowns and test run results; proposals labelled |
| Maintenance | Canonical crosslinks, history, reviewer checks and affected PRs |

### Current review state

All core engineering topics have received an expanded documentation pass; this is not a complete rebuild/recovery certification. API, tenancy, background jobs, billing removal, deployment and testing received a source-depth pass v3.0; live DB catalog and Cloudflare source are detailed independent evidence. Audit, data governance and operations control centre have received a detailed source-level review v3.0, including current schema, controls, lifecycle and evidence gaps. Workflow, PWA, frontend, integrations, reporting and media also received a source-depth v3.0 pass; performance, security, DR, onboarding and roadmap now also have expanded source and operational contracts; the collection register reconciles all 77 observed tables. Per-provider external contract details, all endpoint tests, live config, render and recovery checks remain distinct from code documentation. A date/commit on a file does not certify every claim or test. Recovery drills, runtime provider settings, deployed endpoint contracts, Mermaid rendering and final link/anchor checks remain outstanding. Source-depth coverage does not prove exhaustive module or field-level completeness. Update the review state as evidence is obtained; do not claim all docs complete until the gate is met.


## Maintenance contract

Every relevant PR must identify affected docs, update diagrams and explanations in the same change, or explain why there is no impact. For each edited document bump version, update last-reviewed date and baseline to the verified revision, append a history row and reference the PR/issue. Never replace historical deployment snapshots with guesses. Record provider evidence date separately. Do not include secret values, live customer data, unredacted logs or private recovery material in this public repository.

| Change | Update |
| --- | --- |
| Schema, indexes, transactions | Database, recovery |
| Roles, authentication, crypto | Security, tenancy, governance |
| Business state and API contract | Workflow, API, testing |
| Cache, navigation, service worker | PWA, frontend, performance |
| Deployment, backup or topology | Deployment, DR, HA and operations |
| Provider, queue or media | Integrations, background, media, recovery |
| New report or entitlement | Reporting, billing, governance |
| Significant architectural decision | Decision register and affected documents |

Maintainer rule: reviewer checks links, diagrams, claims against diff, migrations and deployment evidence. Merge code and its documentation together; if a provider setting is not verified, label it unknown. Review the complete library at each major release, not merely annually. Automated validation supplements this review; the required-branch policy is not claimed active until its owner-authorized activation is verified.


## Live provider evidence — 2026-12-09

See [Neon catalog and recovery configuration](neon-live-catalog-2026-12-09.md) and [Cloudflare Worker and R2 verification](cloudflare-live-configuration-2026-12-09.md). These dated observations supplement the code baseline; R2 migration verification records corroborate the operator-confirmed EU-jurisdiction bucket in the connected account; direct provider bucket/lifecycle inspection remains blocked by the jurisdiction-header limitation, runtime TLS/roles and actual application variable values remain unverified. No restore test or provider configuration change was performed.

## Revision history

| Date | Version | Change |
| --- | --- | --- |
| 2026-12-09 | 1.0 | Initial technical library and maintenance contract |
| 2026-12-09 | 2.0 | Expanded all engineering references; added configuration register, collection inventory and provider snapshot |
| 2026-12-09 | 2.1 | Added dated Neon/Cloudflare verification and remaining gaps |
| 2026-12-09 | 2.2 | Rechecked Cloudflare source and corroborated EU R2 destination; documented remaining permission and runtime gaps |
| 2026-12-09 | 3.0 | Source-depth review of API, tenancy, background, billing, deployment and testing; completion criteria and remaining gaps |
| 2026-12-09 | 3.1 | Detailed audit, data governance and operations centre engineering references; corrected stale WIP claims |
| 2026-12-09 | 3.2 | Expanded workflow, media, reporting, integrations, PWA and frontend with source evidence |
| 2026-12-09 | 3.3 | Expanded remaining security, capacity, recovery, onboarding and roadmap references; reconciled all 77 observed tables |
| 2026-12-09 | 3.4 | Added five dedicated module references with source, data, API, state, failure and verification contracts |
