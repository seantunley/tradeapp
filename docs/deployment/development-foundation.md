# TradeApp development foundation

Scope: one shared development instance, synthetic data only, no HA claim. Do not deploy from an unreviewed PR. Cloudflare/DNS changes, paid load balancing and extra replicas are deferred.

- Neon: PostgreSQL 18, Frankfurt, `tradeapp-dev`, default branch `development`, direct (not pooler) connection, 0.25–2 CU, suspend after five minutes.
- Railway: Amsterdam, `tradeapp-api`, 1 replica / 2 vCPU / 4 GB limits, serverless off; project environment development.
- Vercel: root `mobile`, Other preset, Node 22, build `npx expo export --platform web --output-dir dist --clear`, output `dist`, install from yarn lock. The browser API URL is `https://tradeapp-api-development.up.railway.app` (no slash).
- GitHub: main is the reviewed development deployment source. Preview builds must not use the shared API for destructive or billing tests.

## Railway setup

### Required manual service settings (before first deployment)

This new service uses dashboard settings, not deprecated Config as Code. The old cutoff of 2026-12-01 was extended to 2027-01-01 for existing legacy services (see [Railway clarification](https://station.railway.com/questions/config-as-code-cutoff-for-existing-servi-9e58bb3a) and [reference](https://docs.railway.com/config-as-code/reference)); new services must not rely on it. There is deliberately no railway.json or railway.toml in this PR. Do not enter a legacy config-file path; clear any previously entered path if the setting is available. No Infrastructure as Code migration is required for this initial single-service deployment.

Use the existing Railway service and environment, not a new service or database. Keep the source disconnected until PR approval and green CI. Before the first deployment, stage and verify the following:

| Dashboard section | Setting | Required value |
| --- | --- | --- |
| Source | GitHub repository | seantunley/tradeapp |
| Source | Branch | main |
| Source | Root directory | / (repository root, needed for PDF assets) |
| Build | Dockerfile path | backend/Dockerfile, selected via service variable RAILWAY_DOCKERFILE_PATH=/backend/Dockerfile |
| Build | Builder | Dockerfile detected; verify in deployment details |
| Build | Custom build command | Blank |
| Deploy | Custom start command | Blank (image CMD starts one Uvicorn worker) |
| Deploy | Pre-deploy command / cron | None |
| Deploy | Healthcheck path | /api/operations/ready |
| Deploy | Healthcheck timeout | 300 seconds |
| Deploy | Restart policy | On Failure |
| Deploy | Maximum restart retries | 10 |
| Deploy | Replicas | 1 |
| Deploy | Region | EU West (Amsterdam) |
| Resources | CPU / memory ceilings | 2 vCPU / 4 GB |
| Deploy | Serverless | Off |
| Networking | Public domain | tradeapp-api-development.up.railway.app |
| Networking | Target port | 8000 (PORT=8000) |

Under Build > Watch Paths, enter these repository-root-relative patterns, one per line ([Railway build documentation](https://docs.railway.com/builds/build-configuration)):

```gitignore
/backend/**
/mobile/assets/images/logo-tradeapp.png
/mobile/assets/make-icons/**
/.dockerignore
```

Use [Railway Dockerfile settings](https://docs.railway.com/builds/dockerfiles), [healthchecks](https://docs.railway.com/deployments/healthchecks) and [restart policy](https://docs.railway.com/deployments/restart-policy) as references. The Dockerfile path variable is required even with the root directory set to /, because the Dockerfile is nested in backend/. Check the staged settings before connecting the source; do not promote an incorrectly configured first deployment. Verify the effective deployment details show the Dockerfile builder, readiness gate, 300-second timeout, one replica, and intended restart limit. If source connection stages a deploy automatically, apply only after checking these settings. A single replica does not prevent overlapping deployments; coordinate restarts/redeployments to avoid concurrent schedulers until multi-instance safety is established. Do not change the existing Neon database or provision a Railway database.

Retain the already configured secrets. Use APP_ENV=production for cloud dev, DB_NAME=tradeapp, DB_POOL_SIZE=10, PORT=8000, THREAT_DETECTION_MODE=observe, TRUSTED_PROXY_HOPS=1, OPS_HA_ENABLED=false, OPS_EXPECTED_INSTANCES=1. DATABASE_URL uses the direct Neon host and exactly one sslmode=verify-full, without channel_binding (asyncpg). Set JWT_SECRET, PUBLIC_PDF_SECRET, MFA_ENCRYPTION_KEY and ADMIN_PASSWORD to independently generated secrets; ADMIN_EMAIL to the dev admin. No secrets in GitHub, Docker build arguments, frontend or logs. Verify the real TLS connection at deployment.

Set WEBAUTHN_RP_ID=tradeapp-dev.vercel.app and WEBAUTHN_ORIGINS, APP_BASE_URL, APP_PUBLIC_URL, CORS_ALLOWED_ORIGINS, EXPO_PUBLIC_APP_URL to https://tradeapp-dev.vercel.app. PUBLIC_BASE_URL=https://tradeapp-api-development.up.railway.app and OPS_API_HOST=tradeapp-api-development.up.railway.app and OPS_TLS_HOSTS=tradeapp-api-development.up.railway.app,tradeapp-dev.vercel.app (explicit certificate targets; verify after deploy). Changing RP ID later requires re-enrolment. Verify proxy IP attribution before trusting IP-based controls. Uvicorn proxy-header handling is disabled; TradeApp owns its forwarded-IP interpretation.

Use separate sandbox credentials for third parties only after smoke tests; keep AI_CHATGPT_SUBSCRIPTION=off, LIVE_LISTINGS_ENABLED=false, KREDO_CARTRUST_SKIP_HMAC=false. No Turnstile bypass, real customer data or live billing. Public forms may reject requests until genuine Turnstile is configured. Restrict developer access and avoid publishing the development URL widely.

The root build context is allowlisted to backend files and the logo/make-emblem assets; the committed production CORS sidecar is excluded. The application and asset directories are root-owned and not writable by the service user. The Docker image sets KREDO_SPECS_PATH=/var/lib/tradeapp/vehicle_specs_kredo.json.gz and seeds that dedicated writable directory with the bundled catalogue; uploads and sibling backups stay there. The default local path is unchanged. Catalogue changes on the container filesystem remain ephemeral. No runtime pip, setuptools or wheel installer is required; dependency validation is performed during build before removal.

## Verification

- Build from repository root: `docker build --pull -f backend/Dockerfile -t tradeapp-api:dev .`.
- PR container workflow checks development and production-mode startup against disposable PostgreSQL 18, including a locally issued CA and hostname-verified TLS, non-root Chromium, rendered PDF branding, CORS, catalogue read/write/backup outside the immutable application directory, and blocking JSON image vulnerability scan with diagnostic package paths. The local CA test is not proof of hosted Neon connectivity. No hosted secrets used. Existing CI already uses PostgreSQL 18.
- Railway logs: confirm migrations and required uniqueness indexes succeed. Do not manually seed a second admin or import live data.
- GET /api/operations/ready: HTTP 200, status ready, database writable, schema present. Check /api/operations/live separately. Railway health check gates deployment, not ongoing uptime. After ten failed restarts the service may stay down; without an independent OPS_DATABASE_URL and alert receiver this environment does not provide outage alerts. Configure a free independent HTTPS uptime check before relying on availability.
- Verify login from stable Vercel origin, CORS rejection for unknown origins, authenticated API request, page refresh/deep links (including static asset delivery; the current explicit filesystem-first SPA fallback excludes dotted terminal segments and missing asset/API paths), actual Chromium work with sandbox vendor data, and persistence after restart. No success inferred solely from frontend build.
- Keep a known-good commit and image reference; application rollback does not reverse DB migrations. Back up before incompatible migrations and test restoring to a separate database/branch. Never restore over the shared database without approval.
- GitHub registry publishing / immutable digest deployment deferred until the container build passes. Railway initially builds from GitHub; don't deploy both sources at once.
- Keep independent encrypted database dumps and a restore test before any valuable development data. Set usage alerts. Neon idle suspension may be prevented by background tasks; monitor consumption.
- Before commercial launch, separate production project/credentials, runtime and migration roles (requires separating existing startup DDL), sandbox integration tests, durable job and billing idempotency, access controls, backups and DR drills. Scale only after multi-instance readiness and load testing.
