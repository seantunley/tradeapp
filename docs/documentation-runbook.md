# Documentation governance maintainer runbook

## Identity and scope

Module: `documentation-governance`. Owner: @seantunley; independent reviewer must be
someone other than the author/last pusher. Version 1.0, 2026-12-09. Implementation
issue [#790](https://github.com/seantunley/tradeapp/issues/790), stacked on
[architecture PR #766](https://github.com/seantunley/tradeapp/pull/766).
Source baseline: `8d65a2cb55aa2265a755c1530d5de4ee97139d50`. Evidence: source-verified
for repository inspection; proposed for branch activation and private live collectors.
Final stacked comparison base: `b323eea464c9064d2e4ae5b0eee508430d08ba95`, incorporating
the subsequent library expansions without reverting their content.
This runbook describes proposed code in the same PR, not a deployed merge policy.

## Architecture

```mermaid
flowchart TD
  Event[Exact base and head commits] --> Git[Git object reader]
  Git --> Policy[Union of base and head registry]
  Policy --> Impact[Source impact and new candidates]
  Impact --> Content[Declaration and content checks]
  Content --> Renderer[Offline Mermaid rendering]
  Renderer --> Status[documentation-governance status]
  Status --> Review[Independent review and protected merge]
```

```mermaid
sequenceDiagram
  participant Author
  participant CI
  participant Git
  participant Reviewer
  Author->>Git: Commit source, docs and declaration
  CI->>Git: Read exact merge base and head blobs
  CI->>CI: Check policy union and inventories
  CI->>CI: Render affected diagrams offline
  CI-->>Reviewer: Deterministic failures or automated pass
  Reviewer->>Git: Review technical claims on exact head
```

PR checks receive read-only repository access and no provider secrets. Proposed scripts
execute only in ordinary unprivileged PR CI. After bootstrap the base validator also
evaluates head content as Git data. Both policies contribute requirements, so removing
a source mapping cannot drop its old required document in that PR. A changed workflow
can still try to remove its own jobs: this is why independent protected governance
review or an externally required workflow is indispensable.

## Implementation

| Source | Responsibility |
| --- | --- |
| [common.py](../scripts/documentation/common.py) | Commit identity, merge-base and NUL diff parsing; regular tracked blobs only; strict registry keys and path/glob semantics |
| [detect_impact.py](../scripts/documentation/detect_impact.py) | Union of previous/proposed modules and rules; sorted impacts, unknown sources, added/renamed candidates |
| [detect_new_modules.py](../scripts/documentation/detect_new_modules.py) | Classification rationale, dedicated new-module reference and no baseline inheritance |
| [quality.py](../scripts/documentation/quality.py) | Headings, evidence, substantive-change heuristic, local links/anchors and Mermaid safety |
| [validate.py](../scripts/documentation/validate.py) | Declaration, exception and retirement validation, baseline ratchet, inventory comparison, reports and failure status |
| [generate_reference.py](../scripts/documentation/generate_reference.py) | AST facts without imports, source fingerprints, explicit scaffold with no overwrite |
| [render.mjs](../.github/documentation-tools/render.mjs) | Pinned Mermaid/Chromium rendering, blocked network, size/edge/time limits, location-only errors |
| [check_drift.py](../scripts/documentation/check_drift.py) | Typed safe provider fields, freshness and stable comparison fingerprints; no network or mutations |

Use **Python 3.12.10** and Node 22. CI pins Ubuntu 24.04 and Python for stable AST facts. Scripts evaluate committed Git objects, not unstaged worktree contents. No generated inventory is committed; CI derives facts for the compared commits. Git operations have 60-second timeouts;
text blobs are capped at 8 MB and symbolic links/submodules are refused. Arbitrary
filenames never enter a shell command. Unknown source paths require a reviewed mapping.

## Data model

[documentation-registry.json](documentation-registry.json) is the sole schema-v1 registry.
`modules` records IDs, kind, literal owned paths or reviewed segment globs, canonical
document, owner, dependencies, standard headings, diagram kinds and acceptance status.
`impact_rules` adds cross-cutting documents. `discovery_roots` supplies candidate
boundaries. `non_material_paths` is an exact inventory of existing tests/assets/data;
there is no wildcard allowing future source files to escape mapping. `*` matches one
path segment; `**` crosses segments; square brackets are literal for Expo route names.
Traversal and unsupported wildcard syntax fail; shell character classes are not interpreted.

[documentation-baseline.json](documentation-baseline.json) records specific pre-existing
path/rule failures. The next PR may remove entries but may not add any. New modules
must be accepted with all sections; their `status` cannot be baseline. Existing missing
sections remain visible debt and need the review matrix, not an automatic completion
claim. New link, fence, placeholder and safety regressions are never grandfathered.

The on-demand inventory command and validator derive static route-contract,
model/default/registration fingerprints and configuration/access names. It contains no
default values. Dynamic names are counted as manual-review uncertainty. JS environment
names are explicitly lexical observations. `db` access names are not proof of physical
collections. [API_REFERENCE.md](../API_REFERENCE.md) remains the canonical endpoint list.

## API and events

Local commands from repository root (replace SHA placeholders with exact 40-digit IDs):

```bash
python scripts/documentation/detect_impact.py --base BASE_SHA --head HEAD_SHA
python scripts/documentation/generate_reference.py inventory --head SOURCE_SHA
python scripts/documentation/generate_reference.py inventory --head HEAD_SHA --output /tmp/source-facts.json
python scripts/documentation/generate_reference.py module --id vehicle-inspections --source backend/routes/vehicle_inspections.py
python scripts/documentation/validate.py --base BASE_SHA --head HEAD_SHA --output /tmp/docs-report.json --render-input /tmp/docs-diagrams.json
node .github/documentation-tools/render.mjs /tmp/docs-diagrams.json
```

The generator uses exclusive creation; a second invocation refuses without overwriting
work. It prints proposed mapping information and never silently edits registry or index.
Complete its sections, replace draft diagrams, register the new module with `accepted`
status and link it from the existing technical index. A helper in an existing capability
still needs an exact mapping and an explicit rationale; no new dedicated doc is required
when the independent reviewer agrees that capability is unchanged.

Create one issue-specific `docs/documentation-changes/<issue>.json` for new or unknown source, governance changes, retirements and baseline promotions. Already-mapped changes need substantive affected documentation but no declaration by default. The validator derives their impact and classification from Git. Docs-only and existing preclassified test/asset changes are also checked. Schema:

| Key | Type and contract |
| --- | --- |
| schema_version | Integer 1 |
| base | Historical evidence commit, must be an ancestor of head; not required to equal the moving merge base |
| classification | material, review_required or non_material; static contract drift forces material |
| modules | Exact sorted detected module IDs |
| contracts | Specific account of changed/unchanged route, schema, configuration and behavior contracts |
| documents | Changed documentation paths; no declaration-only substitute |
| evidence | Source/test evidence and limits of verification |
| diagrams | Topology/sequence changes or reason existing diagrams remain accurate for review |
| candidates | Added/renamed discovery path to object with module ID and specific rationale |
| exceptions | Per-document rule/component/justification/expiry records; see exceptions below |
| retirements | Deleted/renamed paths with explanation in contracts and affected reference |
| architectural_decision | Boolean; true requires changed ADR under docs/decisions |
| acceptance | Optional map, required for each promoted baseline module: source_sha (ancestor with unchanged owned source), review_scope, test_evidence, remaining_unknowns (specific explanations). |

The workflow handles pull_request base/head, merge_group base/head, push before/after,
and explicit workflow_dispatch SHAs. Missing or zero history fails closed. For a merge
queue combining several declarations, the initial implementation deliberately fails;
split queue groups or extend declaration aggregation with tests before enabling queues.
It does not guess which PR metadata governs a combined change.

## Configuration

| Setting | Scope | Default / requirement | Secret | Change effect |
| --- | --- | --- | --- | --- |
| `--base`, `--head` | CLI | Required exact commits | No | Recomputes comparison |
| `--repo` | CLI | Current repository | No | Changes Git object source |
| `--output`, `--render-input` | CLI | Local report files | No | Prefer temporary output outside tracked tree |
| `--summary` | CI | GitHub step summary path | No | Appends safe validation result |
| `--reviews`, `--author` | Trusted invocation only | No approval by default | No | Enables independently verified exception decisions |
| DOCS_CHROMIUM | Local renderer | Puppeteer's installed browser | No | Selects system executable for local testing |
| Renderer | Isolated lockfile | Mermaid 12.4.1, Puppeteer 26.1.0 | No | Review advisories, lockfile and renderer fixtures together |
| Provider collectors | Private context | Not configured | Credentials would be secret | Requires separately approved scope and protected execution |

Mermaid advisories were consulted on 2026-12-09 at the
[upstream security register](https://github.com/mermaid-js/mermaid/security/advisories).
The separate [weekly renderer audit](../.github/workflows/documentation-renderer-audit.yml) runs `npm audit --audit-level=high`; it is not on the ordinary PR path. Only changed documents containing Mermaid, or renderer-tool changes, trigger browser installation/render checks. Do not install
renderer tooling into mobile runtime dependencies. Browser installation happens before
rendering; actual rendering disables network and emits no SVG/source artifacts publicly.

## Security and privacy

Do not pass production environment files or credentials. Git blob reads reject links;
static Python parsing does not execute source. Reports include paths and rule IDs, not
source hunks, values, provider payloads or Mermaid exception text. Renderer requests
are aborted, offline mode is enabled, and unsafe directives/HTML/callbacks are rejected.
Chromium runs in an ephemeral unprivileged CI runner with no production secrets;
`--no-sandbox` is a runner compatibility concession, not a security isolation claim.

Existing CODEOWNERS is unchanged. Owner approval of governance policy and eligible independent reviewers is required before activation.
No new reviewer account or access is invented. When the PR is authored by this identity,
GitHub self-approval cannot meet independent review; the owner must arrange a separate
authorized reviewer before activation. Branch-protection read returned 403 on 2026-12-09;
the rulesets listing was empty, which does not prove branch protection is absent.

## Performance and scale

AST parsing and Git blob access replace application startup and database queries.
No paid providers or model APIs run. Facts are sorted and deterministic; repeated
generation must produce identical bytes. The renderer accepts at most 500 blocks,
30,000 characters/block, 200 edges and 15 seconds/block, under a 10-minute process
timeout and 20-minute job timeout. Chromium JS heap is capped at 256 MB per isolate;
runner limits still govern whole-process memory. Large references should be split by
real ownership, never to evade limits. No application latency or cost changes result.

## Reliability and failure

Missing Git history, malformed JSON, unknown paths, broken references, unsafe diagrams,
render failure and missing required documentation for changed source facts are hard failures. The stable aggregate job uses
`always()` and accepts only successful validation; cancellation/skips cannot become green.
Date-only edits are excluded from meaningful content. This is a heuristic: unrelated
prose could still fool automated tests, and an independent semantic review is mandatory.

To fix a failed source change, run impact detection, update named documents in relevant
sections, declare new paths where required, then re-run the validator and conditional renderer.
Do not increase baseline entries, relabel changes to evade contracts, or turn a failed
provider lookup into a matching snapshot. No auto-commit, auto-approval or auto-merge.

Routine exceptions are **disabled** across every event, including with an approval, until a separate durable trusted attestation design is implemented and tested. This avoids PR approvals that cannot be proved on merge/push, incorrect rule/component association, and waiver of stronger security/persistence/API requirements. Keep exceptions empty; update the affected reference. Material rules require material classification. Independent owner-authorized review remains mandatory at the branch policy boundary; it is not manufactured by CI. Incident bypass is outside these scripts, with explicit owner authorization and audit.


## Monitoring and operations

The `documentation-governance` check and GitHub job summary are the first diagnostic
surface. Local JSON adds changed paths, rule/module IDs, missing/satisfied docs, baseline
debt, contract drift and diagram locations. Rendering errors identify file/block only.
Keep raw private provider exports out of artifacts and GitHub issues.

The [remediation planner](../scripts/documentation/remediation.py) groups baseline entries by canonical document and identifies structural gaps, owned source paths and required semantic review. [Scheduled remediation workflow](../.github/workflows/documentation-remediation.yml) runs on trusted main Monday 07:00 UTC (09:00 South Africa) or manually. It is report-only, with contents:read, no issue writes, no provider credentials and a retained queue artifact. Stable per-document IDs allow an authorized agent to consolidate work into one labelled job issue under the owner's existing issue rules. Agents must read current source, complete substantive sections and diagrams, supply acceptance evidence and obtain independent review before promotion.

Weekly Monday 06:00 UTC (08:00 South Africa) and manual visibility checks run on main
with read-only repository permissions. They currently return unavailable for all six
providers because live collectors are not configured. This intentional failed visibility
signal must not be described as successful provider monitoring. No issue-write permission
is granted. A maintainer can correlate fingerprints in a private tracker without duplicates.

For a manual offline comparison, obtain approved read-only observations privately,
normalize to the fields in `check_drift.FIELDS`, set observation date and status, and run:

```bash
python scripts/documentation/check_drift.py --previous /private/reviewed.json --current /private/observed.json --output /private/findings.json
```

Exit 0 means all expected fields match fresh complete observations; exit 2 is drift or
visibility loss; exit 1 is invalid input. Missing/403/404/timeout means unavailable, never
deletion. For EU R2 use an approved jurisdiction-aware read client/dashboard; default
jurisdiction failure cannot establish bucket absence. Provider field fingerprints are
stable across repeated changes. A finding may close only on a fresh complete `match`.

## Deployment and recovery

1. Review and land PR #766 first; this PR is stacked and must be retargeted/retested. Re-run validation against the new base; the issue declaration is not bound to exact merge-base equality. Pin Python 3.12.10 for inventory and CI. Require the branch to be up to date before merging; do not enable combined merge queues until validated.
2. Review source mappings, exact baseline gaps, tests and rendered diagrams. Run the remediation planner on main and assign its source-specific work; progress cannot be represented as semantic acceptance from headings. For full #793 closure, complete independent acceptance and tracked gaps.
3. Observe the real `documentation-governance` run on the exact reviewed head. Bootstrap
   explicitly records that no trusted base validator existed. Do not make the check
   required before it runs successfully and consistently on the intended base.
4. With explicit owner authorization, open Settings → Rules → Rulesets / branch protection
   for main. Preserve every existing check and approval. Add the exact context
   `documentation-governance`, bound to GitHub Actions where supported. Require PRs,
   code-owner review, independent/latest-push approval and stale-approval dismissal.
   Keep bypass empty and force pushes disabled. Protect workflow/registry/standard/
   exception/ownership paths through review; use externally required workflow if available.
5. Verify a fixture PR with missing docs is blocked and an approved compliant PR is
   eligible. Save exact run/check/ruleset evidence privately; never merge the failing PR.
6. For live drift, authorize a private protected runner and least-privilege read credentials
   for each provider first. Extend typed fields/collectors with secret-injection and failure
   fixtures. Do not introduce those secrets into public PR CI.

Rollback the governance implementation only through a reviewed PR; preserve existing
branch safeguards. Do not silently remove a required check to make unrelated code merge.
Repository commits recover policy and docs; external settings must be separately recorded.
No production data or provider configuration is changed by this implementation.

## Testing

```bash
python -m unittest discover -s scripts/documentation/tests -v
npm ci --ignore-scripts --prefix .github/documentation-tools
DOCS_CHROMIUM=/usr/bin/chromium npm test --prefix .github/documentation-tools
```

Tests use temporary Git repositories, synthetic contracts, provider fixtures and browser
diagrams. See [acceptance tests](../scripts/documentation/tests/test_governance.py).
They cover undocumented changes, dates, placeholders, unknown paths, schema tampering,
renames/deletions, missing history, traversal, inventories, safe drift and event handling.
The API inventory remains checked by the existing backend source-of-truth test; no app
credentials are needed for the isolated generator. Real protected-merge tests and
independent review remain activation prerequisites, not simulated test passes.

## Known limitations and decisions

See [ADR 0001](decisions/0001-documentation-governance.md) and
[review matrix](documentation-review-status.md). Full semantic accuracy cannot be
automated. Baseline debt is explicit and temporary; material section review remains
human work. Route AST fingerprints omit handler-level dynamic authorization, aliases
and mounted runtime paths; the canonical safe API generator covers actual route inventory.
Default fingerprints cannot explain valid values or operational effects; prose must.
No automatic source-depth reviewer, live provider collector, branch activation, reviewer identity expansion, fixture PR
merge-blocking proof, production recovery drill or certification is claimed.

## Revision history

| Date | Version | Change | Evidence |
| --- | --- | --- | --- |
| 2026-12-09 | 1.0 | Governance implementation, review and activation procedure | Issue #790; base 8d65a2cb55aa2265a755c1530d5de4ee97139d50; independent review pending |
| 2026-12-09 | 1.1 | Pinned AST interpreter, no routine waivers, promotion evidence and scheduled remediation queue; exact-head CI pending |
| 2026-12-12 | 1.2 | Dynamic source facts, stable issue declarations, conditional diagram rendering, separate renderer audit and read-only remediation; staged for owner decision |
