# TradeApp development foundation

## Development hosting on 31 December 2026

Use the Cape Town release and recovery procedure for the current environment. The service contains migrated development data and requires the same care as the source. The Railway setup below is historical and retained for recovery. Do not start the old workers against stale data.

[Current architecture, verification and recovery](../modules/aws-development.md) · [#1653](https://github.com/seantunley/tradeapp/issues/1653)

## Earlier reference and implementation details

Scope: one shared development instance, synthetic data only, no HA claim. Do not deploy from an unreviewed PR. Cloudflare/DNS changes, paid load balancing and extra replicas are deferred.

- Neon: PostgreSQL 18, Frankfurt, `tradeapp-dev`, default branch `development`, direct (not pooler) connection, 0.25–2 CU, suspend after five minutes.
- Railway: Amsterdam, `tradeapp-api`, 1 replica / 2 vCPU / 4 GB limits, serverless off; project environment development.
- Web: Cloudflare Workers Static Assets. CI builds `mobile` with `yarn build:web` (`expo export --platform web --output-dir dist --clear`, then a check that fails the build unless `dist/zxing_reader.wasm`, the web barcode reader's WebAssembly that the install copies into `public/`, is real WebAssembly) and publishes `dist` from `main` to the private `tradeapp-web-dev` Worker, which the `tradeapp-test` gateway serves through its `WEB_DEV` binding ([build and release](../architecture/deployment-and-release.md#cloudflare-development-web-origin-1174)). Vercel was retired on 16 December 2026 (owner); its settings no longer apply. The browser's API address is the Cloudflare Worker, `https://tradeapp-test.infrastructure-040.workers.dev` (no slash; CI's `EXPO_PUBLIC_BACKEND_URL`), which forwards to Railway (#1074).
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
/mobile/assets/images/logo-tradeapp-on-light.png
/mobile/assets/images/condition-*.webp
/mobile/assets/images/body-panels.*
/mobile/assets/make-logos/**
/.dockerignore
```

Use [Railway Dockerfile settings](https://docs.railway.com/builds/dockerfiles), [healthchecks](https://docs.railway.com/deployments/healthchecks) and [restart policy](https://docs.railway.com/deployments/restart-policy) as references. The Dockerfile path variable is required even with the root directory set to /, because the Dockerfile is nested in backend/. Check the staged settings before connecting the source; do not promote an incorrectly configured first deployment. Verify the effective deployment details show the Dockerfile builder, readiness gate, 300-second timeout, one replica, and intended restart limit. If source connection stages a deploy automatically, apply only after checking these settings. A single replica does not prevent overlapping deployments; coordinate restarts/redeployments to avoid concurrent schedulers until multi-instance safety is established. Do not change the existing Neon database or provision a Railway database.

Retain the already configured secrets. Use APP_ENV=production for cloud dev, DB_NAME=tradeapp, DB_POOL_SIZE=10, PORT=8000, THREAT_DETECTION_MODE=observe, TRUSTED_PROXY_HOPS=1, OPS_HA_ENABLED=false, OPS_EXPECTED_INSTANCES=1. DATABASE_URL uses the direct Neon host and exactly one sslmode=verify-full, without channel_binding (asyncpg). Set JWT_SECRET, PUBLIC_PDF_SECRET, MFA_ENCRYPTION_KEY and ADMIN_PASSWORD to independently generated secrets; ADMIN_EMAIL to the dev admin. With APP_ENV=production, start-up refuses a JWT_SECRET or JWT_PREVIOUS_SECRETS entry under 32 characters, with fewer than 8 different characters or containing a placeholder word, and two keys with the same key id (PR #355); generate one with `python -c "import secrets; print(secrets.token_urlsafe(48))"`. A failed check stops the new deployment from starting, so it never passes the health check and Railway keeps the previous one. No secrets in GitHub, Docker build arguments, frontend or logs. Verify the real TLS connection at deployment.

The web app is opened from the gateway's development address. Set WEBAUTHN_RP_ID=tradeapp-test.infrastructure-040.workers.dev and WEBAUTHN_ORIGINS, APP_BASE_URL, APP_PUBLIC_URL, CORS_ALLOWED_ORIGINS, EXPO_PUBLIC_APP_URL to https://tradeapp-test.infrastructure-040.workers.dev. The retired `tradeapp-dev.vercel.app` address must not stay in these settings. PUBLIC_BASE_URL=https://tradeapp-api-development.up.railway.app and OPS_API_HOST=tradeapp-api-development.up.railway.app and OPS_TLS_HOSTS=tradeapp-api-development.up.railway.app,tradeapp-test.infrastructure-040.workers.dev (explicit certificate targets; verify after deploy). Changing RP ID later requires re-enrolment. Verify proxy IP attribution before trusting IP-based controls. Uvicorn proxy-header handling is disabled; TradeApp owns its forwarded-IP interpretation.

Use separate sandbox credentials for third parties only after smoke tests; set APP_STAGE=development (with APP_ENV=production) so the admin's own ChatGPT subscription can be tested, with AI_TOKEN_ENCRYPTION_KEY set; LIVE_LISTINGS_ENABLED=true (switched on by the owner on 5 December 2026 for testing; Cars.co.za is read like the other two since #1607), MARKET_LISTINGS_STORE unset (keeping the sites' adverts in the market database, PR #352, needs its own approval), KREDO_CARTRUST_SKIP_HMAC=false. TU_LOOKUPS_PER_HOUR is optional (default 40 fresh TransUnion lookups per person per hour, PR #340). No Turnstile bypass, real customer data or live billing. Until genuine Turnstile is configured (TURNSTILE_SECRET and TURNSTILE_HOSTNAMES on Railway, EXPO_PUBLIC_TURNSTILE_SITE_KEY as a GitHub variable for the web build), the public valuation form rejects browser requests, while the web app's sign-in, request access and forgot password forms stay open without the check and log an error on each use: deploying #903 alone does not protect them. The phone app is not asked for a token (#895). Restrict developer access and avoid publishing the development URL widely.

The root build context is allowlisted to backend files and the logo/make-emblem assets; the committed production CORS sidecar is excluded. The application and asset directories are root-owned and not writable by the service user. The Docker image sets KREDO_SPECS_PATH=/var/lib/tradeapp/vehicle_specs_kredo.json.gz and seeds that dedicated writable directory with the bundled catalogue; uploads and sibling backups stay there. The default local path is unchanged. Catalogue changes on the container filesystem remain ephemeral. No runtime pip, setuptools or wheel installer is required; dependency validation is performed during build before removal.

## Verification

- Build from repository root: `docker build --pull -f backend/Dockerfile -t tradeapp-api:dev .`.
- PR container workflow checks development and production-mode startup against disposable PostgreSQL 18, including a locally issued CA and hostname-verified TLS, non-root Chromium, rendered PDF branding, CORS, catalogue read/write/backup outside the immutable application directory, and blocking JSON image vulnerability scan with diagnostic package paths. The local CA test is not proof of hosted Neon connectivity. No hosted secrets used. Existing CI already uses PostgreSQL 18.
- Railway logs: confirm migrations and required uniqueness indexes succeed. Do not manually seed a second admin or import live data.
- GET /api/operations/ready: HTTP 200, status ready, database writable, schema present. Check /api/operations/live separately. Railway's health check gates the deployment. By the logs of December 2026 it also keeps asking every 30 seconds afterwards; one failed answer on 25 December restarted nothing, so don't rely on it for ongoing uptime. After ten failed restarts the service may stay down; without an independent OPS_DATABASE_URL and alert receiver this environment does not provide outage alerts. Configure a free independent HTTPS uptime check before relying on availability.
- Verify login from the development address (the Cloudflare gateway), CORS rejection for unknown origins, authenticated API request, page refresh/deep links (including static asset delivery; the current explicit filesystem-first SPA fallback excludes dotted terminal segments and missing asset/API paths), actual Chromium work with sandbox vendor data, and persistence after restart. No success inferred solely from frontend build.
- Keep a known-good commit and image reference; application rollback does not reverse DB migrations. Back up before incompatible migrations and test restoring to a separate database/branch. Never restore over the shared database without approval.
- GitHub registry publishing / immutable digest deployment deferred until the container build passes. Railway initially builds from GitHub; don't deploy both sources at once.
- Keep independent encrypted database dumps and a restore test before any valuable development data. Set usage alerts. Neon idle suspension may be prevented by background tasks; monitor consumption.
- Before commercial launch, separate production project/credentials, runtime and migration roles (requires separating existing startup DDL), sandbox integration tests, durable job and billing idempotency, access controls, backups and DR drills. Scale only after multi-instance readiness and load testing.


## Development economy mode — MUST be reverted before commercial launch

This is a cost-control profile for this disposable hosted development environment, not an alternative security mode. Keep APP_ENV=production, verified database TLS, authentication, MFA, audit logging and existing security controls intact.

After both the Operations audit fixes and economy mode are merged and CI is green:

- Railway: APP_ECONOMY_MODE=true. Keep DB_POOL_SIZE=10 and APP_ENV=production. The pool starts with zero connections, opens on demand, and retires idle connections after 60 seconds. (The billing module and its scheduler were removed on 3 December 2026, PR #210; BILLING_SCHEDULER_INTERVAL_SECONDS is no longer read and can be deleted from Railway.)
- Web build: the GitHub variable EXPO_PUBLIC_APP_ECONOMY_MODE=true, which CI embeds in the development web export; republish from `main` after changing it, because it is a public build-time flag. Operations, security and detail panels fetch on opening and explicit Refresh (including NOC wall), rather than automatically polling; passive submission/cover/ticker polling stops. Active business actions and bounded in-flight report polling still work. Snapshot data may be old until refreshed.
- Neon: test fixed 0.25 CU if offered, or the smallest available range, with 5-minute scale-to-zero. Raise capacity if query latency, migrations or indexing become unacceptable. Check actual usage and suspend events, not just connection count. Every database request can wake compute. OPS_DATABASE_URL may remain unset, or point to verified separate compute (not merely another database on the same Neon compute). With economy mode on, the independent store still receives heartbeats, job checks, passive API/provider metrics, certificates and incidents. The collector does not acquire the primary connection for periodic database/TLS/pool probes or threshold refresh, and configured HTTPS probes run only on demand because they may indirectly wake the primary. Stored thresholds are last-known or defaults until an explicit Operations read refreshes them. Database measurements are explicitly unknown in background snapshots, not healthy; manual Operations checks still query the database and show their timestamps. Existing database incidents are not automatically cleared by missing readings. Independent store validation may query the primary once at connect; same or unverified compute is refused in economy mode (fix configuration and restart). The operations store itself remains active and can incur separate compute charges. Repeated collector failures are logged at most hourly in economy mode to avoid keeping the business database awake through system log writes.
- Background jobs let the database sleep in economy mode (`core/economy.interval`):
  - **Routine jobs** share one wake-up every six hours, at 00:00, 06:00, 12:00 and 18:00 UTC: the scan-link and scan-event purges, the weekly-summary check, and the trash, access-request and system-log retention sweeps. Each still runs once at start-up.
  - **The notice queue** no longer sweeps every 15 seconds. It wakes when a notice is committed (`docstore.after_commit`) or when a retry falls due.
  - **Railway's health check** asks `/api/operations/ready` every 30 seconds, which kept the database awake around the clock. A good answer is now reused for six hours (#1577); a failed one is asked again, and a new server always checks before it takes traffic. In that time `/ready` can't notice that the database has gone away.
  - **Turning it off:** `APP_ECONOMY_MODE=false` (the production default) restores the normal intervals on the next restart; nothing else changes.
- Economy mode permits up to 10 seconds for connection acquisition, 15 seconds for readiness/snapshot/TLS diagnostics and 20 seconds for detailed database diagnostics; the Operations client permits 45 seconds. These are bounded cold-start allowances, not a guarantee of successful wake-up. A genuine timeout still fails readiness. Connection establishment and cold starts can increase observed latency even when the database is healthy. The startup log and the submissions/cover screens warn that economy mode is active; their manual refresh actions remain available. The ticker labels its data as a snapshot.
- External development uptime probes should use /api/operations/live, which checks process reachability without checking the database. /api/operations/ready checks the database when a server starts, and then at most every six hours in economy mode; it is required as Railway's deployment gate. Liveness alone is not end-to-end availability.
- Verify login after idle wake, measure cold and warm requests, confirm a queued notice is delivered after an idle wake, confirm no periodic Operations requests after opening a panel, and compare Neon usage over a representative day. No guaranteed suspension or cost saving; provider work, logs, active users and scheduled jobs may wake compute.

### Commercial production launch — mandatory reversal checklist

- [ ] Railway production: set APP_ECONOMY_MODE=false (or remove it). Redeploy, confirm normal pool settings, standard readiness and diagnostic timeouts, the background jobs back on their normal intervals (notice queue 15 s; covers no longer expire, #455), active primary database/TLS/pool and configured HTTPS probes and live threshold refresh in the background collector.
- [ ] Railway production: remove APP_STAGE (or set it to production); confirm the AI cockpit shows the ChatGPT subscription as switched off and every request uses the OpenAI API key.
- [ ] Production web build: remove EXPO_PUBLIC_APP_ECONOMY_MODE or set it to false; rebuild and republish, confirm normal Operations, security and list polling.
- [ ] Neon production: separate database project/credentials; choose capacity and suspension policy based on load tests and availability targets. Do not carry development Free-tier limits or scale-to-zero assumptions into production.
- [ ] Provision independent operations storage, configure and test notification delivery, external readiness monitoring, backup/restore and expenditure alerts. Confirm monitoring remains active without an open browser.
- [ ] Confirm APP_ENV=production, verified TLS, MFA, audit trail, and notice retry behaviour. Billing runs on a separate platform (#47), checked on its own. Run end-to-end synthetic tests, load and recovery tests before enabling real customers.
- [ ] Record measured production settings and sign off the launch gate. Economy mode is not approved for commercial workloads.
