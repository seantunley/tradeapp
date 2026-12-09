# Deployment, CI/CD and release management

**Living reference — v2.0 | 2026-12-09**  
**Inspected baseline:** [main @ 7f4dd8cc](https://github.com/seantunley/tradeapp/tree/7f4dd8cc5cb00583186e71567c43f6e9a03ce164). Code and repository evidence only; no live configuration or test certification. Proposed controls are explicitly identified. See [maintenance index](technical-reference.md).

## Delivery architecture

```mermaid
flowchart LR
  D[Branch and PR] --> C[CI and container checks]
  C --> R[Review and merge]
  R --> B[Provider builds]
  B --> W[Vercel web]
  B --> A[Railway API]
  A --> H[Live and readiness]
  W --> T[Smoke checks]
  H --> T
  T -->|Failure| X[Controlled rollback]
```

Repository workflow files: [ci.yml](../../.github/workflows/ci.yml), [container.yml](../../.github/workflows/container.yml), [release-please.yml](../../.github/workflows/release-please.yml), [uptime.yml](../../.github/workflows/uptime.yml). Existing [deployment foundation](../deployment/development-foundation.md) and [hosted architecture](hosted-development-2026-12-04.md) contain environment details. Do not infer current branch protections or provider deployment triggers from names alone.

Release checklist: record reviewed commit and check results; identify migration ordering and rollback compatibility; confirm provider environment variable names without values; deploy in approved environment; inspect readiness, TLS, auth, one synthetic submission and media/report path; monitor error rates and latency; document deployment IDs and rollback decision. Frontend and backend compatibility must survive staggered release. Never run a destructive migration solely to roll back app code. Actual CI runs and live release configuration not checked for this reference.


## 2. Reproducible build and actual hosting state
| Layer | Repository evidence | Provider observation |
| --- | --- | --- |
| API | backend/Dockerfile Python 3.11 slim-bookworm, copies backend and image assets, uvicorn server:app --workers 1 --no-proxy-headers | Railway builder RAILPACK, V3 build environment; Dockerfile path variable present but value redacted |
| API resources | Admission default 200 and bounded DB pool | One replica, 2 CPU, 4 GB override, region europe-west4-drams3a |
| Health | /api/operations/live and /ready | readiness path, 300 s timeout |
| Web | mobile/vercel.json yarn build:web, Expo export dist, WASM check | Vercel Node 26.x; framework null; build overrides unavailable |
| CI | Python 3.11, Node 22, yarn frozen lockfile | Actual PR checks not run by this docs commit |
| Release | release-please workflow | Confirm actual release/tag automation and provider Git deployment SHA |
[hosting snapshot](hosting-configuration-2026-12-09.md) records the actual deployment IDs and watch paths. Main HEAD differs from latest successful API commit. Do not assume merge means deploy. Backend Dockerfile includes make-logos and light logo; verify watch patterns include all build inputs. CI container validation builds image, verifies non-root Chromium, verified PostgreSQL TLS, boot in dev/prod, vulnerability scan.

## 3. Environment and release procedure
Backend variables belong to Railway and secrets are runtime. Frontend EXPO_PUBLIC_* variables belong to Vercel build target and are public in output. Set APP_ENV=production for hosted secure runtime; APP_STAGE identifies commercial vs hosted development. Check MFA_TEST_OFF, economy mode, supplier callbacks, private media and cookie switch pairs. Do not copy development bypasses to commercial release. See [register](configuration-register.md).

```mermaid
sequenceDiagram
 participant G as GitHub
 participant C as CI
 participant R as Railway
 participant V as Vercel
 participant O as Operator
 G->>C: Reviewed PR
 C-->>G: Tests and container/security gates
 G->>R: Merge and matching watch paths
 G->>V: Merge and frontend build
 R-->>O: Deployment ID, readiness
 V-->>O: Deployment ID, assets
 O->>O: Compare actual SHA and smoke checks
```
Release gate: reviewed commit, CI green or documented accepted exception, migrations compatible with old and new builds, explicit dependency versions, provider config recorded, rollback revision, synthetic tests on actual URL, monitor logs. For schema changes use expand/backfill/contract, defer destructive steps until no old readers. If rollout fails, stop promotion, determine whether writes occurred and roll back only compatible code; if data changed use DR review. Record actual provider revisions and time. Verify build/runtime separately; no deployment was performed for this documentation PR.

## Revision history

| Date | Version | Change |
| --- | --- | --- |
| 2026-12-09 | 1.0 | Initial living reference; refresh with relevant changes |

| 2026-12-09 | 2.0 | Engineering configuration, implementation and operational verification expanded |
