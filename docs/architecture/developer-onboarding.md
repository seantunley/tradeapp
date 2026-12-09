# Developer onboarding and maintenance

**Living reference — v3.0 | 2026-12-09**  
**Inspected baseline:** [main @ 7f4dd8cc](https://github.com/seantunley/tradeapp/tree/7f4dd8cc5cb00583186e71567c43f6e9a03ce164). Code and repository evidence only; no live configuration or test certification. Proposed controls are explicitly identified. See [maintenance index](technical-reference.md).

## First contribution

```mermaid
flowchart LR
  R[Read README and technical index] --> E[Isolated environment]
  E --> C[Install pinned dependencies]
  C --> D[Local DB and synthetic fixtures]
  D --> T[Run applicable tests]
  T --> P[Branch and focused PR]
  P --> V[Review docs and security]
```

Start with [README](../../README.md), [CLAUDE.md](../../CLAUDE.md), [deployment foundation](../deployment/development-foundation.md) and [API reference](../../API_REFERENCE.md). Backend dependency files and [example env](../../backend/.env.example) are setup inputs; use only nonproduction credentials and isolated database. Check repository commands before running migrations or scripts. Do not copy live secrets into local files committed to Git.

Map your feature to route, service, document collection, client screen/hook and tests. Check permission scope and audit consequences before writing. Use conventional PR titles, focused changes and evidence. Update the appropriate living docs and revision entries; flag unresolved deployment steps. Never assume open PRs are merged. This guide links authoritative setup rather than duplicating commands that can drift.


## 2. Reproducible local development
Source README prerequisites Node 22+, uv, Yarn 1. Use isolated workspace and disposable PostgreSQL.
```bash
npm install
cd backend && uv venv .venv --python 3.11 && uv pip install --python .venv -r requirements-dev.txt && cd ..
cd mobile && npx yarn@1.22.22 install && cd ..
cp backend/.env.example backend/.env
# Populate local-only values; never copy hosted credentials.
npm run dev
```
README states local API localhost:8001 and web localhost:3000; npm run db starts database only, npm run import-data loads JSON export, npm run test:backend, npm run build:web, npm start production-layout. Import only synthetic/redacted data and never run against live host. Check README/scripts/dev.mjs for actual parameters. Backend requirements.txt and requirements-dev.txt pinned; frontend yarn.lock. Build uses Expo export and WASM check. No need for hosted Vercel/Railway credentials to run core tests.

## 3. Data conventions and contribution checklist
Ownership: dealership_id tenant; dealer_id historical submitting user; submitted_by_user_id preferred where available. User-scoped records use user_id; covers use agent_user_id and agent_dealership_id. UTC ISO strings via now_utc; pure dates YYYY-MM-DD. Rands *_zar vs legacy billing integer *_cents; do not mix units. Password_hash bcrypt; legacy copy merged on startup. Docstore raw/doc mirror must not be bypassed.
| Task | Required action |
| --- | --- |
| Add backend route | Validation, current role/object scope, idempotency, audit, contract and tests |
| Add DB fields/index | Dictionary, legacy compatibility, migration, restore and query-plan checks |
| Add config | backend/.env.example, config register, defaults, requiredness, secret classification, validation |
| Add client screen | Shared design, scoped data, stale response handling, accessible error/loading states |
| Add integration | Adapter, timeout/quota, redacted errors, test fixtures, reconciliation |
| Release | Conventional commit, PR checks, documentation update, actual deployment verification |
Version numbers shared across backend/app_version.py, mobile/app.json, mobile/package.json, root package.json; release-please handles version PRs. PR should reference issue, explain changes and test evidence, identify docs, migration and rollback impact. Do not merge unreviewed security-sensitive changes. For test variables see configuration register; no live secrets or customer data in repo.

## 4. Reproducible change workflow and safe data setup

```mermaid
flowchart TD
 I[Issue and architecture impact] --> L[Local disposable database]
 L --> C[Code and migration changes]
 C --> T[Unit integration and negative tests]
 T --> D[Architecture source references and diagrams]
 D --> P[Pull request and independent review]
 P --> B[CI and release evidence]
 B --> V[Deployment verification]
 V --> H[Update dated configuration snapshot]
```

Read the [technical reference](technical-reference.md) and relevant subsystem docs before touching code. Start from current main, create short-lived branch, inspect open PRs for overlap. Pin dependency versions through requirements and yarn lock; check Node major against CI, not just local build. Local server uses [scripts/dev.mjs](../../scripts/dev.mjs) and isolated Postgres; use example configuration, populate local-only keys, never copy provider URLs/tokens from production. Tests use disposable schemas; verify connection target before running any import, migration, backfill or seed. Treat [import_mongo_export](../../backend/scripts/import_mongo_export.py), [seed_test_dealers](../../backend/scripts/seed_test_dealers.py), [purge_test_dealers](../../backend/scripts/purge_test_dealers.py) and [fix_duplicate_references](../../backend/scripts/fix_duplicate_references.py) as data-mutating utilities. Read source first and use synthetic data; no real customer exports. No universal dry-run flag is assumed.

| Area | First source to inspect | Required proof |
| --- | --- | --- |
| Routing and dependencies | backend/server.py, backend/routes/ | Router mounted, contract generated, authorization and validation tests |
| Document access | backend/docstore/, backend/core/db.py | Correct transaction, locking, raw/doc consistency, index/query behavior |
| Business | backend/core/, backend/services/ | State transitions, side effects, retries, provider boundaries |
| Client | mobile/app/, mobile/src/ | Route/role scope, UI stale-response handling and loading/error states |
| Jobs | backend/core/job_loop.py, background workers | Lease, idempotency, cancellation, retry, error reporting |
| Audit | backend/governance.py, audit/security modules | Named and generic event coverage, secret redaction, transaction coupling |
| Operations | operations routes/store and cockpit | Threshold semantics, action authorization, history and degraded states |

Regenerate [API reference](../../API_REFERENCE.md) using [gen_api_reference.py](../../backend/scripts/gen_api_reference.py) according to its source/CI invocation. Run npm run test:backend and applicable mobile tests in a clean isolated environment, verify backend and mobile checks and secrets scan; review [CI workflow](../../.github/workflows/ci.yml), [container workflow](../../.github/workflows/container.yml) and [release workflow](../../.github/workflows/release-please.yml). Do not assume a successful test-file presence or GitHub status means the live deployment passed. Use [testing reference](testing-and-quality.md) for exact suite inventory and failure triage. Reproduction evidence: baseline SHA, local runtime/dependency versions, sanitized config differences, command, exit code, failed test names, reproduction scenario.

## 5. Maintenance handoff

For each PR record route/schema/interface changes, affected consumers, data compatibility, new/changed variables with default/type/secret classification, privilege and audit effects, rollback conditions, test evidence and impacted architecture docs. For a new module add its reference to the index, diagram inputs/outputs/state, map data and API fields, security, failure/retry/recovery and monitoring. The PR checklist is not itself a blocking automated governance gate. The separately specified documentation governance implementation requires actual CI and protected-branch enforcement before it can guarantee mechanical compliance.

Deploy only after approved merge, check actual Railway/Vercel release revision and Worker compatibility, review readiness and logs, verify synthetic end-to-end operation; document observed provider state separately. If rollback is necessary, check schema compatibility and media cutover flags first. Do not run destructive data reversal as a code rollback. Update [roadmap](technical-roadmap.md) and [DR](disaster-recovery.md) with any discovered unknown or recovery requirement. Never expose private account names, secrets, raw reports or customer records in the public repository.

## Documentation changes as a contribution contract

Before implementing a capability, locate its owning module in the
[registry](../documentation-registry.json). Run impact detection on committed source and
update the named references in relevant sections. For an added router, service, model,
feature folder or app route, declare whether it extends an existing capability or creates
a new one. A new module gets a dedicated reference, completed diagrams and an index link.
Use the [maintainer runbook](../documentation-runbook.md) for exact generator/validator
commands and the PR declaration schema; an empty scaffold is deliberately rejected.

Current source inspection at `8d65a2cb55aa2265a755c1530d5de4ee97139d50` confirms
[`test_api_reference.py`](../../backend/tests_docstore/test_api_reference.py) executes
the canonical API generator with a timeout and checks caller secrets do not reach its
isolated import. Keep that existing check when adding route documentation. Static source
facts supplement it; they do not replace runtime route mounting or handler-level review.
Follow CLAUDE.md's CI-first testing rule; new governance fixture tests may run locally,
but do not run the full application suite before pushing merely for this docs change.

## Revision history

| Date | Version | Change |
| --- | --- | --- |
| 2026-12-09 | 1.0 | Initial living reference; refresh with relevant changes |
| 2026-12-09 | 2.0 | Added technical implementation, settings, test and maintenance details |
| 2026-12-09 | 3.0 | Added source-grounded implementation, operational verification and recovery contracts |
| 2026-12-09 | Governance review | Added source-specific execution/failure evidence; independent depth acceptance remains pending (#790) |
