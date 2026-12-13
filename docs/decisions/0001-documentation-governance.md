# ADR 0001: deterministic documentation checks with independent merge review

Date: 2026-12-09. Status: proposed. Owner: @seantunley. Issue: #790.

## Context

Architecture PR #766 establishes a library but explicitly has no blocking gate. The
owner requires source-specific explanations, diagrams and same-PR maintenance. Public
repository CI must not receive provider credentials. Existing API generation already
uses an isolated environment and refuses network access.

## Decision

Use Python standard-library Git-object checks and one JSON registry. Union base/head
requirements, validate proposed and base implementation, report historical path/rule gaps as guidance and render Mermaid with pinned isolated tooling. Keep API_REFERENCE.md canonical.
Use dedicated references for new capabilities and derive affected documents directly from the base/head path map; no per-PR declarations. Require
independent source-depth review and owner-authorized branch activation separately.

## Alternatives and consequences

An AI-only quality gate would add nondeterminism, cost and sensitive-context risk;
word counts would reward filler. Neither is accepted. Structural checks plus human
review are reproducible but cannot certify semantic accuracy. Existing references have
specific debt; do not mislabel staged implementation as enforcement. An externally
required workflow gives a stronger policy boundary than a PR-editable workflow and
should be selected during activation if supported by the account's plan.

## Recovery and verification

Rollback via reviewed policy PR, preserving branch protection. Fixture tests must cover
policy tampering, failed stages, unknown paths and secret injection. Private live collectors
and protected-merge tests need real permissions and separate approval; no access is
invented. See [maintainer runbook](../documentation-runbook.md).

## 12 December refinement

Do not commit generated source inventories or require declaration files. Compute changed paths directly; delete and rename are ordinary changes. Use the compact module registry and separate test/asset classification. Render only changed Mermaid documents or renderer tooling changes; audit dependencies separately. Retrospective remediation is report-only. Preserve existing CLAUDE.md and CODEOWNERS. Adoption and protected-branch activation require explicit owner decision and independent review.

## 12 December re-review refinement

The owner's simple check requires a module reference and mapping, not a mandatory 14-section template, evidence words or diagram kinds. Template findings are advisory, and placeholder checks apply only to engineering reference directories. Merge the billing stack culminating in #908 before governance, register the landed billing architecture, reconcile #907 and retest against actual main before activation.

An existing canonical architecture reference on the merge base can be registered without duplication or a cosmetic rewrite. Any accompanying source change remains subject to the doc-must-change rule. The billing registration after #908 uses this route.
