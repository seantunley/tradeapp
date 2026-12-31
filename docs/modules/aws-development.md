# Cape Town development and manual recovery

31 December 2026 · [Change #1653](https://github.com/seantunley/tradeapp/issues/1653) · All times SAST

## What is live

[Dealer sign-in](https://dev.tradeapp.co.za/login), [access requests](https://dev.tradeapp.co.za/onboarding) and [Helpdesk](https://dev.tradeapp.co.za/helpdesk) use the Cape Town development application. It holds a copy of existing development data. The marketing website is separate. No production app or production test exemptions are enabled by this change.

```mermaid
flowchart TD
  Home["Website and www"] --> CF["CloudFront"]
  CF -->|Login and onboarding| Dev["dev.tradeapp.co.za"]
  Old["Former dealer Worker"] -->|Navigation only| Dev
  Dev --> Edge["Cloudflare Tunnel"]
  Edge --> Web["Cape Town web and API"]
  Web --> R2["Private R2 media"]
  Web --> Data["Application and operations RDS"]
  Web --> Queue["Valkey"]
  Queue --> Workers["Market and notification workers"]
  Web --> Lago["Test Lago stack"]
  R2 --> Seal["Encrypted archive"]
  Web -->|Public export| Seal
  Data --> Seal
  Lago --> Seal
  Seal --> Vault["S3 in Cape Town"]
  Seal --> DR["Neon in Frankfurt"]
  DR -.->|Manual restore| RW["Railway in Amsterdam"]
```

Cloudflare DNS uses unproxied CNAMEs with Auto TTL and automatic apex flattening for the public website. The switch at 12:47 SAST preserved the other records. The homepage serves the marketing site. The www host redirects to the apex. Sign in and Request access redirect to the developer hostname. Do not use the apex for dealer dashboards, Helpdesk or API requests. The original separate Railway AVA trial and its counter were left running. It uses its own availability endpoint.

GitHub's [uptime check](../../.github/workflows/uptime.yml) uses the repository variables `UPTIME_API_URL`, `UPTIME_WEB_URL` and `UPTIME_EDGE_API_URL`. All three point to `https://dev.tradeapp.co.za`. The check covers liveness, the homepage and the structure of the protected app configuration. Confirm the log says **All up.** A successful job can also mean an outage issue was filed. The [recovery run](https://github.com/seantunley/tradeapp/actions/runs/52951865910) closed [#1654](https://github.com/seantunley/tradeapp/issues/1654). The schedule is every ten minutes. Test signed-in access and database readiness separately.

## Runtime and trust boundaries

The Expo export and API use the same HTTPS origin. The private gateway supplies the origin credential. Session cookies, Turnstile and WebAuthn belong to the new origin. Users reopen the application and sign in again. A passkey bound to the old relying party may need re-enrolment. An old installed app may require installation from the new origin. The retiring [gateway](../../infrastructure/aws-development/redirect.mjs) returns a temporary redirect for HTTPS navigation, retires the old service worker, rejects writes with 409 and never forwards request bodies. Restore the previous Worker version only after its backend is ready.

One development host runs the web app, API, background processes and isolated Lago. The two application PostgreSQL 18 instances and Valkey use private, verified connections. Billing has separate PostgreSQL and Redis. The API owns schedules. The API and two dedicated workers plan for 38 database connections including eight reserved, against an application budget of 45. Do not assume automatic host failover. R2 remains the primary media store. A backup is never the application upload target.

[Development checks](../../backend/core/aws_development.py) require the development stage, Cape Town namespace and canonical public URL. A partial configuration or missing recipient file blocks outbound delivery. Email and SMS remain paused as on the source system. If resumed, the application restricts delivery to one approved test email address and one approved test number. Verify the queue and the allowlist before resuming either channel. The notification worker leases only newly marked supported jobs. Existing queued jobs and copied push devices stay excluded. SMTP and direct push are blocked. All six dealer integration fields are configured on the API alone. Refresh the protected runtime configuration after each rotation and verify the deployed version without printing values. Check connectivity with TLS handshakes. Only authorised application use should consume paid allowances.

## Disposition of the 51 inherited application settings

The web build has its own settings. `EXPO_PUBLIC_APP_ECONOMY_MODE=true` matches the development API's `APP_ECONOMY_MODE=true`. Use Refresh for manual NOC updates. The independent backup timer and GitHub uptime checks continue even when nobody is viewing a dashboard. Turn both economy switches off for commercial production.

The original API listed 132 names. Sixty-five were already represented, thirteen were provider metadata and three were retired billing settings. The remaining 51 are accounted for below. A replacement control or a pending gap is distinct from a copied value.

| Area | Former names | Cape Town decision |
| --- | --- | --- |
| Account sign-in | `ADMIN_SESSION_SECONDS`, `SESSION_IDLE_SECONDS`, `JWT_EXPIRES_IN` | Staff desktop 10,800 seconds, dealer desktop 14,400 seconds, token ceiling 604,800 seconds. Current development exemptions are restricted to the named accounts. |
| Records | `SYSTEM_LOG_RETENTION_DAYS`, `TRASH_RETENTION_DAYS` | System logs 90 days and automatic trash deletion off. |
| Test billing | `BILLING_ADMIN_EMAIL`, `BILLING_PAYMENT_DETAILS`, `BILLING_SELLER` | Separate Lago test seller, non-payable instructions and restricted test contact. Check the 02:00 SAST monthly boundary before commercial use. |
| Sessions and cache | `CACHE_CERT_B64` | Managed Valkey uses the verified AWS trust chain. No Railway certificate override. |
| Cost dashboard | `COST_OWNER_USER_ID` | Owner mapped to the active security operator. The encrypted book opened on AWS. |
| Vehicle data | `KREDO_API_KEY`, `KREDO_BASE_URL`, `KREDO_CARTRUST_SKIP_HMAC`, `KREDO_PASSWORD`, `KREDO_USERNAME`, `OUTVIN_API_BASE`, `OUTVIN_PASSWORD`, `OUTVIN_USERNAME` | The API uses the two service origins, signature enforcement and five protected fields. No billable call was used to test them. |
| Market comparisons | `MARKET_LISTINGS_STORE` | Live reads, queue, storage and local snapshots enabled. The worker reported through Valkey. |
| Ava | `OPENAI_INSPECTION_API_KEY` | The dedicated inspection credential is available to the development API. The public preview is independent. |
| Edge monitoring | `OPS_CF_ACCOUNT_ID`, `OPS_CF_ANALYTICS_TOKEN`, `OPS_CF_WORKER` | Local security findings and Tunnel state are monitored. Zone analytics still need a dedicated reader. |
| Outside sales | `OUTSIDE_CONFIRMATION_ORIGIN`, `OUTSIDE_CONFIRMATION_SECRET` | Confirmation remains disabled as on the former site. A dedicated signing secret is staged. An isolated guest origin requires validation before activation. |
| Push | `PUSH_IMAGE_URL`, `WEB_PUSH_CONTACT`, `WEB_PUSH_VAPID_PRIVATE_KEY` | New signing material and contact settings are scoped to this origin. Push delivery stays blocked. Do not reuse the previous browser subscriptions. |
| Offsite audit proofs | `AUDIT_R2_ACCESS_KEY_ID`, `AUDIT_R2_ACCOUNT_ID`, `AUDIT_R2_BUCKET`, `AUDIT_R2_SECRET_ACCESS_KEY`, `AUDIT_R2_SEED_SHA256` | Database seals verified locally. Separate offsite audit seeding and locked destination verification are pending. Archive readback alone does not verify an audit anchor. |
| Recovery access | `RECOVERY_ACCESS_KEY_ID`, `RECOVERY_BUCKET`, `RECOVERY_SECRET_ACCESS_KEY` | The host backup job supplies recovery credentials outside the application. Verify independent custody of the decryption material. |
| Backup NOC | `BACKUP_BILLING_OFFSITE`, `BACKUP_KIT_REPORT`, `BACKUP_LOG_GROUP`, `BACKUP_NEON_DB_BRANCH`, `BACKUP_NEON_DB_PROJECT`, `BACKUP_NEON_DB_TOKEN`, `BACKUP_NEON_OPS_BRANCH`, `BACKUP_NEON_OPS_PROJECT`, `BACKUP_NEON_OPS_TOKEN`, `BACKUP_NOC`, `BACKUP_RAILWAY_BILLING_VOLUME`, `BACKUP_RAILWAY_REDIS_VOLUME`, `BACKUP_RAILWAY_TOKEN`, `BACKUP_S3_FILTER_ID`, `BACKUP_WEB_BUCKET` | The Cape Town reader uses bounded host evidence and its own journal. Former host tokens stay outside the API. The frontend restore passed. Configuration custody and a current Railway recovery rehearsal remain gaps. |

## Recovery procedure

1. Record the incident, the current time in SAST and the newest independently verified recovery point. Block writes and stop schedules and all delivery, market and billing jobs on the former writer. Preserve newer unsynchronised records. Never start two writers.
2. Choose the last matching verified copy. Each daily **03:15 SAST** run copies the four databases, Lago Redis, R2 media and the installed dealer web export into one encrypted archive. An invalid public export is excluded and flagged in the backup log so database and media copies can continue. Check its checksum in S3 and its readback in Frankfurt. Retrieve recovery keys through the separate controlled process. A missing or untested key is a recovery risk.
3. Restore into isolated new targets first. Validate database roles, guards, schema and the signed audit chain. Compare dealer records, stored file references and object hashes. Test the Redis dump. Keep website AVA, live payments and historic delivery jobs isolated. Use the restored media in a separate bucket if the source is unavailable.
4. The Amsterdam project holds a cold copy. Original development service definitions, variables, deployment history and Neon data remain available. Neither that initial copy nor the old Neon source follows new Cape Town writes. Restore the chosen archive and reconcile newer writes before promoting any recovery target. Validate the exact API and worker release, frontend origin, independent operations database, TLS, queue namespace, allowed recipients and Lago endpoints before bringing up the recovery API and workers. Leave GitHub automatic deployment off on those services.
5. Check readiness, sign-in, Helpdesk, an authorised read, one disposable write, media retrieval, worker heartbeats and notification isolation. Switch development ingress only after checks pass. Record observed data loss and recovery time. Reverse the same single-writer procedure for failback. Website DNS rollback is independent of dealer recovery.

The 13:24 SAST drill on 31 December restored the application, operations, Lago and Lago recovery databases, verified the Lago Redis dump and checked 894 media and document objects. All 359 restored dealer web files matched the active release. The [public export helper](../../infrastructure/aws-development/webcopy.py) validates the restored manifest. The [observer](../../infrastructure/aws-development/observe.py) compares its digest to the live asset tree. The receipt expires after seven days and stops matching when the release changes. The drill did not exercise a public failover, independent key retrieval, a full rebuild from an empty AWS account or a live promotion of the Railway copy.

## Release verification

The normal [CI build](../../.github/workflows/ci.yml) targets the Cape Town URL for both app and API. `AWS_DEV_TURNSTILE_SITE_KEY` is the public site identifier for this hostname. It is distinct from the recovery widget. CI cannot publish the AWS site. For legacy recovery only, first confirm the recovery API and ingress plan, then explicitly enable `CLOUDFLARE_WEB_DEV_ENABLED` and `RAILWAY_DR_PUBLICATION_ENABLED`, run CI manually on main and use [manual web publication](../../.github/workflows/web-release.yml) for that same revision. Disable recovery publication afterwards. Ordinary pushes and PRs do not retain a legacy candidate.

Use the reviewed development revision and a dedicated development environment. Keep production secrets, database accounts, media, signing keys and approval gates independent. Build the web export with both public URLs set to the development origin, its own Turnstile site key and secure web sessions. Verify the asset manifest before promotion. Save the previous release, start the API with its original private bindings, confirm readiness and worker heartbeats, then switch the web files. Roll back the API and web assets together on failure. Never redeploy by switching on the old Railway pipeline during normal development.

- Expect HTTP 200 on the home page, login, onboarding and Helpdesk. The signed-out session and administrative panel probes should be denied. Readiness must report a writable database, schema present and coordination available.
- Run the [redirect tests](../../infrastructure/aws-development/redirect.test.mjs) with Node and [development boundary tests](../../backend/tests_docstore/test_aws_development.py) with a disposable test database. Verify desktop and phone login forms, service worker registration and Turnstile loading without submitting credentials.
- Treat a provider's TLS handshake and local client configuration as separate from a valid commercial transaction. Test with a pre-approved account before promising end-to-end results. No paid integration, live payment or production trial transfer forms part of these checks.
