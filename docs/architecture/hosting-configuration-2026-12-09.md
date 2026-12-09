# Hosted development — verified configuration snapshot

**2026-12-09 | v2.2 | read-only provider observations**. Complements [2026-12-04 architecture snapshot](hosted-development-2026-12-04.md). This is a historical record; add a new dated snapshot when deployment changes. Source baseline is main 7f4dd8cc; deployed API revision differs.

```mermaid
flowchart TD
 U[Browser and native clients] --> C[Cloudflare Worker v12 - verified]
 C --> V[Vercel tradeapp-dev web]
 C --> R[Railway tradeapp-dev development API]
 R --> N[(Neon PostgreSQL 18.7 - verified)]
 R --> B[(Cloudflare R2 EU - migration records corroborated)]
 R --> S[External suppliers]
```

## Railway

Provider inspection: project tradeapp-dev, environment development, service tradeapp-api. Production environment in this project returned no services, volumes or buckets. A separate project tradeapp-billing-trial exists; not inspected as part of main API.

| Setting | Provider observation |
| --- | --- |
| Repository / source | seantunley/tradeapp, main, check suites enabled |
| Service state | live, no staged changes |
| Region | europe-west4-drams3a |
| Replicas | 1 |
| Builder setting | RAILPACK, build environment V3 |
| Dockerfile | RAILWAY_DOCKERFILE_PATH variable name exists; actual value redacted, confirm effective build log before claiming Dockerfile used |
| Runtime | V2, legacy stacker false |
| CPU override | 2 |
| Memory override | 4,000,000,000 bytes |
| Health path | /api/operations/ready |
| Health timeout | 300 seconds |
| IPv6 egress | disabled |
| Cron | none |
| Mounted volumes | none |
| Railway-managed buckets | none |
| Public service domain | tradeapp-api-development.up.railway.app |
| Watch patterns | /backend/**, /mobile/assets/images/logo-tradeapp.png, /mobile/assets/make-icons/**, /.dockerignore |
| Latest successful deployment | ab77c3a7-a65a-4ab9-9748-161b3f441c91, 2026-12-09 10:36:04 UTC |
| Deployed commit | ad99e5a9143bfe10439d02f34c4a70727e69b31f |
| Later main revision | 7f4dd8cc5cb00583186e71567c43f6e9a03ce164; latest observed deployment entry SKIPPED (13:20 UTC) |
| Variable names | See [register](configuration-register.md); values redacted by OAuth |

Check watched paths against Dockerfile inputs: backend Dockerfile additionally copies logo-tradeapp-on-light.png and mobile/assets/make-logos/. A change only to these might not trigger an API deployment under the displayed patterns; validate deployment behavior before relying on fresh branding. No watch pattern changes made.

Readiness is not liveness: app started, not draining, business DB writable, required tables users/dealerships/submissions present. Code checks a rolled-back guarded write, coalesces checks and caches result for 2 seconds, including failures. Default check deadline 2 seconds, economy diagnostic budget may extend. No writer fencing proof. Provider health timeout is not per-request latency or a guarantee of availability.

## Vercel

| Setting | Observation |
| --- | --- |
| Project | tradeapp-dev |
| Node setting | 26.x |
| Framework | null (no provider framework identified) |
| Latest deployment | dpl_EwKeARQJu5zvvXoTXuJz5n7NCExL, READY |
| Deployment protection | SSO protection deploymentType all |
| Domains | tradeapp-dev.vercel.app; tradeapp-dev-seantunleys-projects.vercel.app; tradeapp-dev-git-main-seantunleys-projects.vercel.app |
| Environment names | EXPO_PUBLIC_BACKEND_URL (production); EXPO_PUBLIC_APP_ECONOMY_MODE (production); EXPO_PUBLIC_DEALER_REDESIGN (production and preview) |

Provider response did not expose root/build/install/output override fields or linked commit for latest deployment. Do not confuse repository config with active provider overrides. Repository [mobile/vercel.json](../../mobile/vercel.json) specifies yarn build:web, and package.json runs expo export --platform web --output-dir dist --clear plus WASM verification. CI Node 22 differs from provider setting 26.x; validate supported build parity and actual deployment log. Vercel protection observed, but direct origin bypass test not executed here.

## Unverified external services

Neon: connection endpoint type, actual database/schema/branch, PostgreSQL version, region, compute/suspend settings, limits, indexes, roles/grants, TLS from deployed service, backups and PITR. See the dated Neon catalog for current evidence; runtime connection settings and restore are outstanding.

Cloudflare: Worker version, bindings, observability and downloaded route/cache source verified. EU R2 destination corroborated by 11 sealed copy marks; direct bucket configuration, WAF/DDoS (zone.read missing), runtime TLS, actual cache behavior and recovery remain outstanding. Railway variable presence does not validate these. Verify via read-only connector or redacted export. Do not expose secret values.

## Operational risk register

- One API replica; no demonstrated cross-zone failover. In-process live changes and threat enforcement have replica limits.
- No mounted volume: confirm persistent business state/catalogue/media behavior on replacement; provider backup is not automatically a database backup.
- OPS_DATABASE_URL not listed; independent operations DB not verified.
- Latest repository commit is not the latest successful API deployment. Compare actual revisions on every release.
- Billing trial names exist in main development inventory; validate feature ownership before cleanup.
- Provider settings not changed, no runtime probe or restore drill executed.

## Evidence and maintenance

Evidence: Railway describe-environment, get-service-config, list-variables and list-deployments; Vercel get-project and project environment inventory, inspected 2026-12-09. Source files: [Dockerfile](../../backend/Dockerfile), [server](../../backend/server.py), [readiness](../../backend/core/ops_readiness.py), [web config](../../mobile/vercel.json), [package](../../mobile/package.json). Update by recording date, deployed revision, configuration delta, validation and known unknowns. Preserve previous snapshots.


## Live provider evidence — 2026-12-09

See [Neon catalog and recovery configuration](neon-live-catalog-2026-12-09.md) and [Cloudflare Worker and R2 verification](cloudflare-live-configuration-2026-12-09.md). These dated observations supplement the code baseline; R2 migration verification records corroborate the operator-confirmed EU-jurisdiction bucket in the connected account; direct provider bucket/lifecycle inspection remains blocked by the jurisdiction-header limitation, runtime TLS/roles and actual application variable values remain unverified. No restore test or provider configuration change was performed.
