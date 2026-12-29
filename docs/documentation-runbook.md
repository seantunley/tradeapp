# Documentation governance maintainer runbook

## Identity and scope

Version 1.4 — 12 December 2026. Source-verified design at the reviewed branch; activation remains proposed. [#790](https://github.com/seantunley/tradeapp/issues/790), [#795](https://github.com/seantunley/tradeapp/pull/795), lower [#766](https://github.com/seantunley/tradeapp/pull/766). Integrated main evidence commit: `1b312d496d46d37ae4b59eec82b798eace21a5d3`. The historical library is not a current deployment certification. The owner chose the simpler doc-must-change rule; this is not a per-PR form or an automatic merge authorization. Owner and external-review rules in CLAUDE.md remain unchanged.

## Architecture

```mermaid
flowchart TD
  Event[Exact base and head commits] --> Diff[Git changed paths]
  Map[Compact module path map] --> Diff
  Diff --> Check[Required module references]
  Check --> Quality[Substantive changes and link checks]
  Quality --> Render{Changed Mermaid blocks}
  Render -->|Yes| Browser[Isolated renderer]
  Render -->|No| Status[Required check]
  Browser --> Status
  Status --> Review[Independent review and protected merge]
```

```mermaid
sequenceDiagram
  participant Author
  participant Git
  participant CI
  participant Reviewer
  Author->>Git: Commit changed source and module docs
  CI->>Git: Read base and head paths and mappings
  CI->>CI: Require affected doc updates and valid new module references
  CI->>CI: Render diagrams only where needed
  CI-->>Reviewer: Deterministic result and affected paths
  Reviewer->>Git: Review technical substance at exact head
```

## Implementation

| Source | Responsibility |
| --- | --- |
| [common.py](../scripts/documentation/common.py) | Exact Git object reads, safe paths and compact registry validation |
| [detect_impact.py](../scripts/documentation/detect_impact.py) | Changed paths including deletes/renames, union of old/new mapping, source coverage and new references |
| [validate.py](../scripts/documentation/validate.py) | Actual document change, new module title and path, advisory template findings, links and diagram selection |
| [quality.py](../scripts/documentation/quality.py) | Substantive-content heuristic, advisory section checks, local links and Mermaid safety |
| [generate_reference.py](../scripts/documentation/generate_reference.py) | Optional on-demand static inventory and explicit local new-module scaffold |
| [remediation.py](../scripts/documentation/remediation.py) | Read-only retrospective review queue by reference |
| [render.mjs](../.github/documentation-tools/render.mjs) | Pinned offline Mermaid rendering |
| [check_drift.py](../scripts/documentation/check_drift.py) | Offline typed provider comparison; live collectors not implemented |

Git blobs are read without importing application code. Source path globs are segment-aware, brackets literal, and cached regexes bound matching overhead. Ordinary changes never require an AST inventory scan, a declaration JSON, a paid model, or database access.

## Data model

[documentation-registry.json](documentation-registry.json) is schema 2: each module has only an id, a list of globs, and a canonical Markdown doc path. Shared system references may overlap functional paths so one change can legitimately affect several documents. Cross-cutting patterns such as all route files require the API reference but do not alone establish ownership of a new source file. Existing named feature folders can use subtree globs; do not map the entire application or all features as a catch-all. Add a new named module and a dedicated document under docs/modules for a new capability. If the canonical architecture reference already exists on the actual merge base, it may be registered directly without duplicating or rewriting it. Any source changes in that same PR still require a substantive update to the mapped reference.

[documentation-non-source.json](documentation-non-source.json) contains approved test roots and exact legacy asset paths, separately from the module map. New asset classification is limited to known asset path/types and reviewed as policy. The checker inspects the entire head tree for unmapped source; base/head union preserves previous obligations for deletions, renames and mapping removal. [documentation-baseline.json](documentation-baseline.json) lists existing structural gaps. This historical ledger is advisory; section, evidence and diagram-kind gaps do not block CI. The [module template](templates/module-architecture.md) is guidance for reviewers, not a mandatory format.

## API and events

Use exact 40-character Git SHAs (not shell substitutions controlled by source):

```sh
python scripts/documentation/detect_impact.py --base BASE_SHA --head HEAD_SHA
python scripts/documentation/validate.py --base BASE_SHA --head HEAD_SHA --output /tmp/docs-report.json --render-input /tmp/docs-diagrams.json
python scripts/documentation/generate_reference.py module --id vehicle-inspections --source backend/routes/vehicle_inspections.py
python scripts/documentation/generate_reference.py inventory --head HEAD_SHA --output /tmp/source-facts.json
```

The scaffold refuses overwrite; complete it, add its path glob and index link, and commit it with the source. Optional inventory is not a per-PR gate or committed snapshot. [API_REFERENCE.md](../API_REFERENCE.md) remains the canonical generated endpoint inventory.

| Change | Required action |
| --- | --- |
| Existing mapped source modification | Meaningful update to each affected document |
| Added helper under existing module | Existing module reference update; register path if not already matched |
| New module | Titled docs/modules/<id>.md, valid links, named glob and index link; content and depth checked by review |
| Register a previously landed canonical architecture reference | Map the existing base document and add its index link; no forced rewrite unless mapped source also changes |
| Delete or rename source | Update former and new affected reference; historical source links may point to pinned commits |
| Docs-only, preclassified tests/assets | No source-document form; changed Markdown still validated |
| Governance policy | Existing code-owner/external review; no separate declaration |

## Configuration

Python 3.12.10 on Ubuntu 24.04; Node 22 and the isolated pinned renderer dependencies only when rendering is necessary. Git inputs are exact commits, missing history fails closed; text blob cap 8 MB, command timeout 60s. Output is sanitized paths and findings, not source contents or provider data. Pull request, main push, merge-group and manual event contexts resolve Git objects. Combined merge groups still require explicit activation testing before adoption.

## Security and privacy

Ordinary PR CI uses contents:read, no provider credentials and no writes. Do not publish provider IDs, grants, detailed catalog/DDL, secrets, customer records or private recovery evidence. Use the restricted reports store for the client pack and operator evidence. CI's base-trusted validator and renderer supplement proposed checks; a PR-editable workflow is not tamper-proof. Preserve existing CODEOWNERS and owner approval requirements. No self-approval, waiver files or emergency labels. #793 needs real protected-merge evidence; no branch settings changed here.

## Performance and scale

No generated inventory commit or repeated full source AST parse on the PR path. A path-map coverage check and changed-document validation use Git and the Python standard library. Chromium and npm installation run only for changed documents with Mermaid or modified renderer tooling. Browser requests are blocked during rendering. Renderer dependency audit runs separately on the [scheduled audit](../.github/workflows/documentation-renderer-audit.yml), not every PR. No application runtime latency, Neon reads or paid supplier calls from this layer.

## Reliability and failure

Required status is `documentation-governance`. Missing mapping, missing document, unchanged substantive content, broken links, malformed fences, placeholders in docs/architecture or docs/modules, unsafe diagrams and failed render/test stages cause failure. Date-only or link-only edits are not meaningful updates. The aggregate fails if its validate job is unsuccessful. A skipped renderer is legitimate only when no affected diagrams/tool changes need it. There is no CI requirement for 14 sections, evidence-status words, source SHA, source links or two diagrams. These are review guidance only. Other Markdown, including README.md and CLAUDE.md, may contain placeholder terms. These are structural safeguards, not proof that prose is accurate. Review actual source and tests.

## Monitoring and operations

Open GitHub Actions job summary or sanitized JSON report to see affected modules, missing/satisfied docs, unknown paths, advisory template gaps and diagram locations. [Remediation workflow](../.github/workflows/documentation-remediation.yml) produces a read-only report weekly on trusted main and manually. It has no issue-write permission; an authorized agent handles one labelled issue per job, referencing existing #909 or other agreed work. It does not automatically approve, rewrite or merge docs.

The [offline drift audit](../.github/workflows/documentation-drift.yml) reports visibility loss until private collectors are authorized under #794. Compare approved sanitized observations privately:

```sh
python scripts/documentation/check_drift.py --previous /private/reviewed.json --current /private/observed.json --output /private/findings.json
```

Exit 0 fresh complete match; 3 drift or unavailable; 1 invalid input; 2 the audit could not run (Python's own code for a missing script or refused arguments). The weekly run reports 3 as a warning, not a failure, because a failed run on `main` makes Railway skip that commit's release (#1598). Do not interpret a missing permission or wrong R2 jurisdiction as deletion or health.

## Deployment and recovery

Land #766 and the billing stack culminating in #908 before #795, after independent review and explicit owner clearance for each. Land the open bot-protection documentation PR #907 before governance activation as well, or explicitly reconcile it in the final integration. After #908 merges, add the billing mapping for `backend/billing/**` to `docs/architecture/billing.md` (the existing approved architecture reference, not a second module document), link it in the index, and inspect all new/changed source paths on actual main including any bot-protection code. Then retarget #795 to main, integrate main and rerun CI; the check recomputes changed paths, with no declaration or inventory rewrite. Obtain external review and owner decision before merging. Activate mandatory protection separately under #793 only after a real failing fixture is blocked and a compliant approved fixture is eligible. Preserve all existing checks, no bypass, no force pushes, and use externally required workflow where available. Rollback via a reviewed policy PR, not by removing required checks to merge unrelated code. No application restart or infrastructure mutation is required by documentation validation itself.

## Testing

```sh
python -m unittest discover -s scripts/documentation/tests -v
npm ci --ignore-scripts --prefix .github/documentation-tools
npm test --prefix .github/documentation-tools
```

[Fixtures](../scripts/documentation/tests/test_governance.py) cover mapped changes without forms, new modules, unmapped paths, deletions/renames, old mappings, governance and test-only changes, minimal titled module references, advisory template gaps, bad links, scoped placeholders, and offline drift. Exact-head GitHub CI is authoritative; no new pass is claimed in this text.

## Known limitations and decisions

Path matching cannot infer whether an addition under an existing named feature is a distinct product capability. Independent review must classify it and require a separate reference if so. Cross-cutting globs cannot by themselves register a new capability. Historical references remain under reconciliation #909; the report does not certify them. [Review ledger](documentation-review-status.md) tracks actual evidence gaps. Protected-merge activation and private provider observations remain separate owner-authorized work.

## Revision history

| Date | Version | Change |
| --- | --- | --- |
| 2026-12-09 | 1.0 | Initial staged design |
| 2026-12-12 | 1.3 | Simple path-map doc-must-change rule; no per-PR declaration; compact map, separate non-source classification, conditional rendering and report-only remediation |
| 2026-12-12 | 1.4 | Template depth advisory only, scoped placeholder scan, pre-activation billing/bot-protection sequencing |
| 2026-12-12 | 1.5 | Register existing canonical references without duplicate documents; retain same-PR source-change enforcement |
