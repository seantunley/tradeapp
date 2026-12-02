# TradeApp development foundation

Scope: one shared development instance, synthetic data only, no HA claim. Do not deploy from an unreviewed PR. Cloudflare/DNS changes, paid load balancing and extra replicas are deferred.

- Neon: PostgreSQL 18, Frankfurt, `tradeapp-dev`, default branch `development`, direct (not pooler) connection, 0.25–2 CU, suspend after five minutes.
- Railway: Amsterdam, `tradeapp-api`, 1 replica / 2 vCPU / 4 GB limits, serverless off; project environment development.
- Vercel: root `mobile`, Other preset, Node 22, build `npx expo export --platform web --output-dir dist --clear`, output `dist`, install from yarn lock. The browser API URL is `https://tradeapp-api-development.up.railway.app` (no slash).
- GitHub: main is the reviewed development deployment source. Preview builds must not use the shared API for destructive or billing tests.

## Railway setup

After PR approval and green CI, connect the repo to the existing empty service; choose main and root directory `/backend`. In Settings set config-as-code path to `/backend/railway.json` (repository-root relative), and verify the build detects `backend/Dockerfile`. Use the existing public domain with port 8000. Check the resolved deployment settings before applying. Keep one Uvicorn worker and replica. Do not add a Railway database.

Retain the already configured secrets. Use APP_ENV=production for cloud dev, DB_NAME=tradeapp, DB_POOL_SIZE=10, PORT=8000, THREAT_DETECTION_MODE=observe, TRUSTED_PROXY_HOPS=1, OPS_HA_ENABLED=false, OPS_EXPECTED_INSTANCES=1. DATABASE_URL uses the direct Neon host and exactly one sslmode=verify-full, without channel_binding (asyncpg). Set JWT_SECRET, PUBLIC_PDF_SECRET, MFA_ENCRYPTION_KEY and ADMIN_PASSWORD to independently generated secrets; ADMIN_EMAIL to the dev admin. No secrets in GitHub, Docker build arguments, frontend or logs. Verify the real TLS connection at deployment.

Set WEBAUTHN_RP_ID=tradeapp-dev.vercel.app and WEBAUTHN_ORIGINS, APP_BASE_URL, APP_PUBLIC_URL, CORS_ALLOWED_ORIGINS, EXPO_PUBLIC_APP_URL to https://tradeapp-dev.vercel.app. PUBLIC_BASE_URL=https://tradeapp-api-development.up.railway.app and OPS_API_HOST=tradeapp-api-development.up.railway.app. Changing RP ID later requires re-enrolment. Verify proxy IP attribution before trusting IP-based controls. Uvicorn proxy-header handling is disabled; TradeApp owns its forwarded-IP interpretation.

Use separate sandbox credentials for third parties only after smoke tests; keep AI_CHATGPT_SUBSCRIPTION=off, LIVE_LISTINGS_ENABLED=false, KREDO_CARTRUST_SKIP_HMAC=false. No Turnstile bypass, real customer data or live billing. Public forms may reject requests until genuine Turnstile is configured. Restrict developer access and avoid publishing the development URL widely.

## Verification

- Build from repository root: `docker build -t tradeapp-api:dev backend`.
- PR container workflow checks actual startup against throwaway PostgreSQL 18, browser launch and image vulnerability scan. No hosted secrets used. Existing CI already uses PostgreSQL 18.
- Railway logs: confirm migrations and required uniqueness indexes succeed. Do not manually seed a second admin or import live data.
- GET /api/operations/ready: HTTP 200, status ready, database writable, schema present. Check /api/operations/live separately. Railway health check gates deployment, not ongoing uptime.
- Verify login from stable Vercel origin, CORS rejection for unknown origins, authenticated API request, page refresh/deep links, actual Chromium work with sandbox vendor data, and persistence after restart. No success inferred solely from frontend build.
- Keep a known-good commit and image reference; application rollback does not reverse DB migrations. Back up before incompatible migrations and test restoring to a separate database/branch. Never restore over the shared database without approval.
- GitHub registry publishing / immutable digest deployment deferred until the container build passes. Railway initially builds from GitHub; don't deploy both sources at once.
- Keep independent encrypted database dumps and a restore test before any valuable development data. Set usage alerts. Neon idle suspension may be prevented by background tasks; monitor consumption.
- Before commercial launch, separate production project/credentials, runtime and migration roles (requires separating existing startup DDL), sandbox integration tests, durable job and billing idempotency, access controls, backups and DR drills. Scale only after multi-instance readiness and load testing.
