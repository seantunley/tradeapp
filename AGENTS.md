# TradeAPP engineering instructions

Read [CLAUDE.md](CLAUDE.md) for the owner's standing repository rules, including
issue/label discipline, external review, no unapproved merges and no production changes.

**Create every new pull request as a draft**, including individual changes, stacked PRs and batches.
Use `gh pr create --draft` or set `draft: true` when creating it through the GitHub API.
Verify the draft status and keep it until the owner explicitly asks to mark that PR ready for review.
Merge approval remains separate.

Proposed governance policy (pending explicit owner adoption): documentation is part of every material change. Follow
[DOCUMENTATION_STANDARD.md](DOCUMENTATION_STANDARD.md) and the
[maintainer runbook](docs/documentation-runbook.md). Update affected source references,
contracts, editable Mermaid diagrams and evidence in the same PR. There is no per-PR declaration. New capabilities
need a dedicated reference and registry/index entries. The [module template](docs/templates/module-architecture.md) is review guidance, not a mandatory CI format. Replace scaffold placeholders with source-specific explanations.

Never update provider evidence dates without reinspection. Never infer active settings
from variable names. Do not put credentials, customer records or raw provider exports
in this public repository. Passing a structural check is not independent technical review.
No bypass labels or self-approval.
