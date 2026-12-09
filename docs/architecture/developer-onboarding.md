# Developer onboarding and maintenance

**Living reference — v2.0 | 2026-12-09**  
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

## Revision history

| Date | Version | Change |
| --- | --- | --- |
| 2026-12-09 | 1.0 | Initial living reference; refresh with relevant changes |

| 2026-12-09 | 2.0 | Added technical implementation, settings, test and maintenance details |
