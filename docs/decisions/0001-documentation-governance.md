# ADR 0001: deterministic documentation checks with independent merge review

Date: 2026-12-09. Status: proposed. Owner: @seantunley. Issue: #790.

## Context

Architecture PR #766 establishes a library but explicitly has no blocking gate. The
owner requires source-specific explanations, diagrams and same-PR maintenance. Public
repository CI must not receive provider credentials. Existing API generation already
uses an isolated environment and refuses network access.

## Decision

Use Python standard-library Git-object checks and one JSON registry. Union base/head
requirements, validate proposed and base implementation, maintain a path/rule baseline
ratchet and render Mermaid with pinned isolated tooling. Keep API_REFERENCE.md canonical.
Use explicit issue declarations and dedicated references for new capabilities; derive already-mapped impact from exact Git objects without a declaration. Require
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

Do not commit a generated source inventory or bind declaration validity to a moving merge base. Compute current facts directly. Render only changed Mermaid documents or renderer tooling changes; audit dependencies separately. Retrospective remediation is report-only. Preserve existing CLAUDE.md and CODEOWNERS. Adoption and protected-branch activation require explicit owner decision and independent review.
