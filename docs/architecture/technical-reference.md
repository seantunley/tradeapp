# TradeAPP living technical reference

**Version 2.2 | 2026-12-09 | code baseline [7f4dd8cc](https://github.com/seantunley/tradeapp/tree/7f4dd8cc5cb00583186e71567c43f6e9a03ce164)**

This index is the entry point for maintainers. Diagrams are Mermaid text rendered by GitHub and versioned with code. Existing records remain authoritative for their topics; do not create competing copies. The code baseline is not a live deployment certification. Each reference distinguishes inspected code, recorded configuration, proposals and missing evidence.

## Technical library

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

Proposed maintainer rule: reviewer checks links, diagrams, claims against diff, migrations and deployment evidence. Merge code and its documentation together; if a provider setting is not verified, label it unknown. Review the complete library at each major release, not merely annually. This PR adds a checklist, not an automated blocking CI policy.


## Live provider evidence — 2026-12-09

See [Neon catalog and recovery configuration](neon-live-catalog-2026-12-09.md) and [Cloudflare Worker and R2 verification](cloudflare-live-configuration-2026-12-09.md). These dated observations supplement the code baseline; R2 migration verification records corroborate the operator-confirmed EU-jurisdiction bucket in the connected account; direct provider bucket/lifecycle inspection remains blocked by the jurisdiction-header limitation, runtime TLS/roles and actual application variable values remain unverified. No restore test or provider configuration change was performed.

## Revision history

| Date | Version | Change |
| --- | --- | --- |
| 2026-12-09 | 1.0 | Initial technical library and maintenance contract |
| 2026-12-09 | 2.0 | Expanded all engineering references; added configuration register, collection inventory and provider snapshot |
| 2026-12-09 | 2.1 | Added dated Neon/Cloudflare verification and remaining gaps |
| 2026-12-09 | 2.2 | Rechecked Cloudflare source and corroborated EU R2 destination; documented remaining permission and runtime gaps |
