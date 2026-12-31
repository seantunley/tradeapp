# TradeAPP living technical reference

[Helpdesk](../modules/helpdesk.md) covers support access, dealer tickets, private screenshots, review of engineering issues and alert delivery (#1472).

The [capacity and worker guide](../modules/capacity.md) describes the optional shared store, API roles, queue deadlines, test workloads and rollback. Use the single API defaults until deployment checks pass (#1304).

The [Give cover preferences module](../modules/cover-picks.md) describes the per-user preferences, mileage bands and optional history-based order in the Waiting feed (#1159).

> **Historical baseline — 9 December 2026; not yet re-verified against current main (12 December 2026).** Do not treat this reference as a current deployment or business-rule certification. Reconciliation is tracked in [#909](https://github.com/seantunley/tradeapp/issues/909).

**Version 3.5 | 2026-12-09 | code baseline [7f4dd8cc](https://github.com/seantunley/tradeapp/tree/7f4dd8cc5cb00583186e71567c43f6e9a03ce164)**

This index is the entry point for historical repository engineering contracts. The private client technical-pack PDFs are the canonical client-facing architecture backup; detailed runtime snapshots, provider settings and recovery evidence belong in the private reports store. Public source contracts are canonical only for their explicitly reviewed revision. Diagrams are Mermaid text rendered by GitHub and versioned with code. Existing records remain authoritative for their topics; do not create competing copies. The code baseline is not a live deployment certification. Each reference distinguishes inspected code, recorded configuration, proposals and missing evidence.

## Dealer application (#968)

[Dealer onboarding](../modules/dealer-onboarding.md) covers the public application, encrypted draft lifecycle, manual admin intake and outstanding release decisions for #701. This entry describes the PR branch only.

## Documentation governance — proposed for owner decision

- [Engineering documentation standard](../../DOCUMENTATION_STANDARD.md)
- [Documentation governance maintainer runbook](../documentation-runbook.md)
- [Documentation quality review status](../documentation-review-status.md)
- [Coverage and module registry](../documentation-registry.json)
- [Separate test and asset classification](../documentation-non-source.json)

The governance check is staged in PR #795, not a claim that mandatory repository protection is active. CI derives changed paths from exact base/head commits and uses the compact registry to require affected reference changes. No per-PR declaration, generated inventory or fixed template is required. The template is guidance for independent review; CI checks a new module's reference, mapping, title and links, and validates diagrams when included. The retrospective remediation report is advisory until independent source review and owner acceptance.

## Technical library

- The [recon estimates and actual repair costs module](../modules/recon-estimates.md) covers optional inspection pricing, automatic market averages and manager invoice reconciliation on the #1414 feature branch.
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
- [Regional permissions and dealer directory](regional-permissions.md)
- [API architecture and contracts](api-architecture.md)
- [Disaster recovery and restoration runbook](disaster-recovery.md)
- [Deployment, CI/CD and release management](deployment-and-release.md)
  - [Development web origin, release and rollback](deployment-and-release.md#cloudflare-development-web-origin-1174)
- [Performance and capacity architecture](performance-architecture.md)
- [External integrations and failure handling](integrations-architecture.md)
- [File and media architecture](media-architecture.md)
- [Testing and quality assurance](testing-and-quality.md)
- [Background processing and asynchronous work](background-processing.md)
- [Data governance and privacy engineering](data-governance.md)
- [Frontend structure and design system](frontend-architecture.md)
- [Reports, PDF generation and document integrity](reporting-architecture.md)
- [Billing on Lago](billing.md): the canonical billing reference, merged in [#908](https://github.com/seantunley/tradeapp/pull/908). The earlier proposal is kept only as a [supersession notice](billing-architecture.md).
- [Bot protection](bot-protection.md): crawlers, the Turnstile check on sign-in, hourly read limits, and the plan for switching blocking on (#436).
- [Developer onboarding and maintenance](developer-onboarding.md)
- [Technical debt, decisions and roadmap](technical-roadmap.md)

## Dedicated module references

- [Development recovery](../modules/development-recovery.md) covers the Cape Town copy and verifier, the NOC reading, media fallback and the restricted second API. Activation is separate from the branch implementation.
- [Cape Town development and manual recovery](../modules/aws-development.md) is the current hosting and incident reference for 31 December 2026. It supersedes the earlier Railway primary diagrams for development. Production remains separate.
- [Backup NOC](../modules/backup-noc.md) maps per-provider evidence to the independent backup journal, dashboard, status summary and restricted recovery actions in #1168. Deployment requires a separate operations-store migration.
- [Backup deduplication](../modules/backup-deduplication.md) covers the second storage format, independent restores, version-aware cleanup and the limits of the storage measurements under review in #1162.

- [Billing NOC](../modules/billing-noc.md) covers the read-only billing wall, invoice and receipt calculations, account holds and recovery checks (#1066).
- [NOC overview, status page and alerts](../modules/noc-status.md) covers the shared colour for each NOC panel, the overview board, the phone page and the messages to administrators (#1468).
- [Security NOC and incident replay](../modules/security-noc.md) covers application evidence, the optional Cloudflare zone feed and separate activation checks (#1053).
- [External dealer directory and outside purchase confirmation](../modules/outside-sales.md)
- [Ownership history service hours](../modules/ownership-hours.md) covers the check schedule, report availability, dealer notifications and Operations controls.
- [Public website](../modules/public-website.md) covers the marketing site built in `website/`, what it reads from the app, its checks and what must happen before it goes live (#1617).
- [Ava voice preview](../modules/ava-voice-demo.md) covers the in-page voice dialog, direct development call, budget and shutdown (#1630).
- [Private Cover Certificates](../modules/cover-certificates.md): active-cover authorisation, on-demand PDF generation and download audit.

- [Rewards, referrals and voucher ledger](rewards-architecture.md)
- [Advertising placements and images](advertising-architecture.md)
- [Public valuation portal and delivery](public-valuation-architecture.md)
- [Licence-disc scanning and telemetry](licence-disc-scanning-architecture.md)
- [AI provider controls and durable processing](ai-processing-architecture.md)
- [Notifications: the communication layer](notifications-architecture.md): design for email and SMS first, then push, WhatsApp and the inbox (#866). Stage 1 (adapters, settings, delivery log) is on `main`; the rest is proposed.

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

Each topic must describe implementation boundaries, concrete data and execution contracts, defaults and variable names, failure and recovery behavior, source/test references, and a dated evidence status. Use the configuration register for cross-cutting names; do not duplicate secret values. Update docs with exact deployed evidence when available, not merely a code commit. This revision expands all 19 new references; existing historical documents are preserved. Detailed historical provider observations are excluded from public Git; current private verification remains outstanding. Zone permissions, direct bucket management configuration, runtime connection values and restore tests remain outstanding.

## Engineering-reference completion gate (not yet a CI gate)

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

### Source reconciliation in progress (#909)

The original 9 December documents are historical. The [dealer trading contracts](workflow-architecture.md#current-dealer-trading-contracts-909), [Trust Report editions](reporting-architecture.md#current-trust-report-editions-909) and [billing capture boundaries](billing.md#source-ownership-for-billing-capture-909) now cite a 16 December source review. Other historical sections retain their stated evidence. Private provider observations and release configurations have their own evidence and review dates. Remaining work includes reviewing the rest of the baseline against current source and renewing independent review on the revised references.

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


## Development frontend recovery (#1176)

The [frontend recovery runbook](../modules/web-recovery.md) covers publication evidence, portable exports, Cape Town retention, the independent AWS hostname and checks required before directing development users to a restored site.

## Provider evidence boundary

Dated provider observations are summarized in the [database](neon-live-catalog-2026-12-09.md), [edge](cloudflare-live-configuration-2026-12-09.md) and [hosting](hosting-configuration-2026-12-09.md) public-safe summaries. Actual settings and identifiers belong in private evidence; current verification is outstanding.

## Backup monitoring scope · #1168

The independent console records backup events outside the business database. Its status summary remains distinct from provider availability. The development implementation separates a retained copy, a checked restore, an active deployment and an earlier release. A successful journal entry must be interpreted according to its category.

[Backup NOC implementation and activation](../modules/backup-noc.md) covers this change against the #1164 base. This is source evidence for the development PR only.

## Revision history

| Date | Version | Change |
| --- | --- | --- |
| 2026-12-16 | #909 | Indexed the scoped trading, PDF and billing reconciliation. |
| 2026-12-16 | 3.9.1 | Index the frontend release archive and restore procedure (#1176). |
| 2026-12-09 | 1.0 | Initial technical library and maintenance contract |
| 2026-12-09 | 2.0 | Expanded all engineering references; added configuration register, collection inventory and provider snapshot |
| 2026-12-09 | 2.1 | Added dated Neon/Cloudflare verification and remaining gaps |
| 2026-12-09 | 2.2 | Rechecked Cloudflare source and corroborated EU R2 destination; documented remaining permission and runtime gaps |
| 2026-12-09 | 3.0 | Source-depth review of API, tenancy, background, billing, deployment and testing; completion criteria and remaining gaps |
| 2026-12-09 | 3.1 | Detailed audit, data governance and operations centre engineering references; corrected stale WIP claims |
| 2026-12-09 | 3.2 | Expanded workflow, media, reporting, integrations, PWA and frontend with source evidence |
| 2026-12-09 | 3.3 | Expanded remaining security, capacity, recovery, onboarding and roadmap references; reconciled all 77 observed tables |
| 2026-12-09 | 3.4 | Added five dedicated module references with source, data, API, state, failure and verification contracts |
| 2026-12-14 | 3.6 | Indexed the security wall and its activation guide (#1053). Review limited to this link. |
| 2026-12-14 | 3.7 | Indexed the Billing NOC (#1066). Review limited to this link. |
| 2026-12-16 | 3.8 | Indexed the development web migration and rollback instructions (#1174). |
| 2026-12-15 | 3.9 | Added the storage and retention reference for #1162. Scoped review. |
| 2026-12-15 | 3.10 | Backup monitoring scope (#1168, scoped review). |


## Private running costs

[Running costs](../modules/running-costs.md) covers the owner dashboard, daily collection, project allocation, API token measurements, the production forecast and credential setup. Customer invoices remain in Billing.

## Inspection assistance

[Ava platform controls and inspection tools](../modules/ava.md) connects the Cockpit to shared session admission, camera sharing, spoken repair estimates, condition checks, private correction suggestions and searchable audio bookmarks.

[Inspection assistance](../modules/inspection-assistance.md) covers guided and passive observation capture, mapping unfamiliar items to the ordinary form, manual edits and separate camera checks.

[Private inspection recordings](../modules/inspection-recordings.md) covers microphone and guide capture, staging, draft and submission references, playback, access and retention.
