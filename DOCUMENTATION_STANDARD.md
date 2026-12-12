# TradeAPP documentation standard

Version 1.3 — proposed activation — 2026-12-12. Normative for material changes and new modules.
Implementation tracking: [#790](https://github.com/seantunley/tradeapp/issues/790).

Every mapped source change updates its affected module references in the same PR. The
canonical [technical index](docs/architecture/technical-reference.md) and
[registry](docs/documentation-registry.json) define coverage. Multiple rules combine.
Pattern matches indicate possible impact; an independent reviewer evaluates actual
contracts and may reject generic explanations even when all checks pass.

## Required sections

New modules use these exact level-two headings. Existing references retain their
content and specific baseline gaps until reviewed; adding unrelated boilerplate does
not resolve a gap. Explain inapplicability with source evidence and module implications.

| Section | Required engineering substance |
| --- | --- |
| Identity and scope | Stable module ID, responsibility, owner, dependencies, exact source SHA, revision, PR and evidence status |
| Architecture | Components, process/trust/storage boundaries, synchronous/asynchronous calls and deployment topology |
| Implementation | Actual files and symbols, entrypoints, execution/transaction order, invariants and side effects |
| Data model | Fields/types, relationships, logical vs physical storage, indexes/constraints, migrations, consistency and retention |
| API and events | Methods/paths, schemas, synthetic examples, auth/tenant scope, validation, pagination, errors, events and compatibility |
| Configuration | Exact names, provider/scope, type, default, allowed range, requiredness, dependencies, secrecy, redeploy effect and evidence date |
| Security and privacy | Authentication, authorization, tenancy, credential lifecycle, encryption, redaction, threat boundaries and negative tests |
| Performance and scale | Limits, timeouts, caching, pools, payload/concurrency costs, bottlenecks, workload assumptions and actual measurements |
| Reliability and failure | Idempotency, leases/locks, retries, cancellation, partial writes, external side effects, reconciliation and recovery |
| Monitoring and operations | Metrics/logs/alerts, health, diagnostic commands and expected outputs, escalation and remediation |
| Deployment and recovery | Dependencies, migration order, compatibility, rollback, key/data recovery and measured or unknown RPO/RTO |
| Testing | Real test paths/commands, positive and negative cases, fixtures, acceptance, actual results and limitations |
| Known limitations and decisions | Explicit unknowns, gaps, risks, proposals, deferred work, issues and relevant ADRs |
| Revision history | Date/version/change/source PR and reviewer evidence; historical observations preserved |

## Diagrams and source evidence

New capabilities need a component flowchart and sequence diagram. Add state/ER and
failure/recovery diagrams for stateful or operationally significant modules. Use
editable fenced Mermaid, actual component names and meaningful trust/transaction
boundaries. Explain planned connections. Render every diagram of changed canonical
references; syntax checks alone are insufficient. Strict, network-disabled rendering
rejects callbacks, remote assets, HTML, frontmatter and configuration directives.

Every factual claim is traceable to named-SHA source, dated sanitized observation or
recorded test. Use `source-verified`, `provider-observed`, `operator-confirmed`,
`test-verified`, `proposed`, `unknown`. Never relabel a code default as a deployed value,
a passing unit test as production certification, or a failed provider request as absence.
Link authoritative schemas instead of duplicating them without maintenance ownership.

## Changes and review

No per-PR declaration, waiver request or generated inventory is required. Map every source file to its owning module reference using the small registry. A new capability requires its own completed reference under docs/modules, a registry glob and an index link. Added helpers, deleted files and renamed files follow the same doc-must-change rule. The validator uses the union of base and head mappings, so removing a mapping does not erase the former document requirement. A new sibling feature directory or source file with only a cross-cutting match is unmapped until assigned an owner. Test and asset classifications are kept separately. Governance files are subject to the existing code-owner and external-review rules, not a declaration form.

Revision dates, whitespace and link-only edits do not satisfy the source change rule. Explain new behavior, deleted behavior or relocated code in the affected reference itself. No routine bypass. Emergency recovery follows the existing owner-authorized incident procedure; never weaken branch protections.

Reviewer checks actual code versus text: route/data/config contracts, topology/order,
tenant/security boundaries, performance and cost, retries/rollback/observability,
evidence dates and unknowns. Reject filler and misleading accuracy claims. AI-assisted
review is not the sole approval authority. Dismiss stale approvals and require approval
of the latest push in branch policy. Never weaken other required checks.

## Staged activation and baseline

The `documentation-governance` job must fail on validation/render/test failure and on
cancelled/skipped mandatory stages. Governance implementation, registry, standard,
and ownership files require independent review. Base validation and proposed
validation both run after bootstrap, but a PR-controlled workflow is not tamper-proof:
protected reviews and, where available, an externally required workflow are essential.

Specific legacy section gaps are recorded by path/rule; no expansion, new-document
exemption or new-module baseline is permitted. Touched sections cannot introduce new
failures. The review matrix and weekly source-aware remediation queue track unresolved depth work; baseline is not acceptance. Resolve historical gaps in the actual reference, reduce the recorded baseline rule list, and retain its empty key when complete. Independent review verifies source/test/unknown evidence on the exact head; no separate promotion form. The queue reports stable work items only. An authorized maintainer creates a single labelled issue per job according to CLAUDE.md. No issue writes or automatic acceptance.
Provider snapshots remain separate from current code references.

Activate the required check only after real CI and independent review, with explicit owner authorization. Historical reconciliation remains tracked under #909 and does not become accepted merely because the gate is active. Verify a failing fixture PR is blocked and
a compliant approved PR eligible without merging the failing PR. Until then, describe
the implementation as staged, never fully enforced.

## Public-safe drift audit

Read-only observations need separately scoped approved credentials in private execution.
Only typed allowlisted fields are normalized; raw exports, identifiers, secrets and
customer data are never published. Compare fresh evidence with reviewed snapshots.
Distinguish match/drift/unavailable/partial; missing permission, timeout or R2 jurisdiction
mismatch is a visibility gap. Stable provider/field fingerprints support deduplication;
only fresh complete matching evidence can resolve a finding. No live auto-remediation,
automatic documentation merge or untrusted PR access to provider credentials.
