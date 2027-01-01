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

**New monitoring in #1655.** The Cape Town API adds a single `X-TradeApp-Dev-Check` header to the existing uncached liveness response. The response body and HTTP status still describe API liveness. GitHub expects `ok` only on this development origin. A renewal warning alone returns `renew` and the workflow names certificate renewal. Any simultaneous service or backup failure takes precedence and returns `attention`, which updates the open issue. A missing header or `attention` three times in a run opens the existing owner-assigned outage issue if none is open. If the failures change, the workflow comments on that issue with the time in SAST and the new results. A complete outage during an overdue drill and a subsequent partial recovery each produce an update. Unchanged failures stay quiet, even after human comments. The issue closes only after all probes pass. Never include operator logs, identity or recipient details in that issue.

If the site answers but the issue opens, check the last observation, `ta-development-evidence.timer`, the gateway and tunnel, API, both workers, Lago when billing is enabled, and `ta-cape-dev-backup.timer`. Inspect copy and restore evidence privately. A stale observation (over 180 seconds), missing or failed checks, unmatched readbacks, no copy within 26 hours or no verified restore within seven days need attention. This external check uses fixed thresholds. The Backup NOC also applies its configured warning limits. Inspect kit, web and Railway gaps separately. Confirm the header reaches GitHub through the gateway before relying on this coverage.

## Runtime and trust boundaries

The [Backup NOC](backup-noc.md#cape-town-overview) uses the Cape Town receipt whenever the overview contains the `cape` field, including an empty observation. Its eight visual routes must never fall back to cached Railway-era snapshots when a receipt is missing. Readback of S3 and Neon, isolated restoration, verification of the deployed web files, separate key custody and a Railway exercise are distinct checks. A fresh heartbeat cannot extend any of them. In economy mode refresh the dashboard before assessing a drill. The operator still runs recovery manually.

The Expo export and API use the same HTTPS origin. The private gateway supplies the origin credential. Session cookies, Turnstile and WebAuthn belong to the new origin. Users reopen the application and sign in again. A passkey bound to the old relying party may need re-enrolment. An old installed app may require installation from the new origin. The retiring [gateway](../../infrastructure/aws-development/redirect.mjs) returns a temporary redirect for HTTPS navigation, retires the old service worker, rejects writes with 409 and never forwards request bodies. Restore the previous Worker version only after its backend is ready.

One development host runs the web app, API, background processes and isolated Lago. The two application PostgreSQL 18 instances and Valkey use private, verified connections. Billing has separate PostgreSQL and Redis. The API owns schedules. The API and two dedicated workers plan for 38 database connections including eight reserved, against an application budget of 45. Do not assume automatic host failover. R2 remains the primary media store. A backup is never the application upload target.

[Development checks](../../backend/core/aws_development.py) require the development stage, Cape Town namespace and canonical public URL. Missing or malformed recipient settings deny delivery. Email and SMS remain paused. If approved to resume, Postmark and SMTP both restrict the final address to the approved test mailbox. BulkSMS permits only the test number. Direct push and WhatsApp are blocked. Keep the read-only settings mounted on the API and notification worker.

The outbox selects and claims only rows marked `aws_development_notice=true`. The same queue carries saved-search scans, owed audit entries, rewards and outside purchases. Do not bulk-mark or replay copied rows. After release, check the age and counts of marked pending jobs by channel, including those created before the fix. Confirm a test match in the alert centre and an owed event exactly once in the audit trail. Verify unmarked rows have unchanged attempt counts. Review any pending supplier work before enabling the relevant module.

All six dealer integration fields are configured on the API alone. Refresh the protected runtime configuration after each rotation and verify the deployed version without printing values. Check connectivity with TLS handshakes. Only authorised application use should consume paid allowances.

### Staff procedure while applicant messages are paused

1. **The owner checks Accounts → Applications in the admin panel every day.** Review new and pending requests directly. Automated support intake messages, applicant confirmations and self-service reset emails are paused.
2. **Accept** shows the generated password once after the required sign-in check. Verify the applicant’s identity and give them that password privately. Never put it in a ticket, log or chat. If the window closes or a welcome message does not arrive, use **Reset password** on the person’s page. Preserve all account verification and MFA checks.
3. **Decline** and **Needs information** send nothing while email is paused. Staff contact the applicant directly through the approved private support channel. Record the decision and any outstanding question on the application.
4. **Keep email paused on Cape Town development.** [`notifications.ready("email")`](../../backend/notifications/__init__.py) checks settings without evaluating the recipient. Turning email on for the single mailbox could make [Accept](../../backend/routes/onboarding.py) hide the password and queue a welcome message the final recipient check refuses. Before resuming, either make readiness account for applicant delivery or obtain approval for real applicant delivery and verify the complete flow. Check **Notifications → Delivery log** if a welcome message was queued. Never readdress a welcome message to the test mailbox or replay the copied queue.

## AutoTrader development route

The [market link renderer](../../infrastructure/aws-development/autotrader/render.py) builds a candidate for one AWS development backend. The [relay](../../infrastructure/aws-development/autotrader/relay.cfg) permits only the AutoTrader web hostname on port 443. That hostname includes detail pages as well as searches. TLS keeps the request path inside the worker-to-site connection. Images and all other sites retain their existing paths. The public website and inbound Cloudflare routes are independent.

```mermaid
flowchart TD
  Queue["AWS market queue and limits"] --> Worker["AWS worker verifies the site certificate"]
  Worker --> Link["Private AWS market link"]
  Link -->|AutoTrader web traffic inside mutual TLS| Relay["Dedicated Railway relay"]
  Relay -->|Original TLS stream| Provider["www.autotrader.co.za"]
  Link -->|Separate existing paths| Other["Images and other approved hosts"]
```

**Default state.** The direct route remains installed until an approved cutover. Do not alternate routes on refusal. A provider pause applies across searches. The relay has no queue or application credentials, is limited to eight upstream connections and never retries a failed connection. Each new connection adds a handshake and inter-region transit. Budget for the running replica and traffic in both hosting accounts. Reuse the worker's existing connection pool.

**Isolated evidence on 1 January 2027 (SAST).** At 17:29:35 the same T-Cross filters yielded HTTP 503 over the AWS path and HTTP 200 with 17 model/year matches from Railway. This does not establish why the provider responded differently. At 17:45 the development worker used a temporary authenticated listener on a separate port, the normal queue limits and a one-page cap. The two live responses yielded 17 of 17 T-Cross and 5 of 5 Range Rover Sport results. All were unique, priced and matched the model, year, petrol and automatic filters. There was no provider pause. This test did not exercise pagination, trim matching or the dealer UI. It did not change the installed route.

**Development route decision and budget.** On 1 January 2027 the owner confirmed permission for automated AutoTrader searches and dealer display in development and requested the working route. The development cutover was recorded at 18:03 SAST in [#1674](https://github.com/seantunley/tradeapp/pull/1674). This decision is specific to AutoTrader in development. No production or other site is covered. An illustrative month at [Railway usage rates](https://docs.railway.com/pricing) with 0.05 GB average memory, 0.01 average vCPU and 10 GB egress costs USD 0.50 + 0.20 + 0.50 = **USD 1.20** before plan minimums, credits, taxes and AWS transfer. This is a scenario, not a metered bill. Recheck against actual usage each month.

**Renewal monitoring.** Release the updated [observer](../../infrastructure/aws-development/observe.py) together with the monitor API. Each minute the host inspects the running link for a read-only `/run/at` directory and checks both pinned certificates with OpenSSL. Allow the observer to read the mounted directory on the host. The existing external uptime check fails when either certificate has 14 days or less remaining, is unreadable or cannot be checked. Inspect the two local health flags `relay_client` and `relay_server` to distinguish renewal from a container outage. A direct link has neither flag. Verify both flags after rollout or rotation. The initial pair expires 1 April 2027 at 17:52 SAST. Begin rotation by 18 March. Until the observer and API ship, check both daily. The relay allows five seconds to finish the client handshake and retains the normal 45-second traffic timeout. CI runs the isolated TLS and idle checks and the renderer tests. The Dockerfile pins HAProxy 3.2.31 and its digest. Weekly Dependabot checks admit patch releases on 3.2 only. Review other release lines separately.

### Prepare and verify

1. From `infrastructure/aws-development/autotrader` run `python3 -m unittest -v test_render`. On an isolated Linux Docker runner with the pinned image already present, run `sh smoke.sh` with network namespace access. This tests a local TLS origin with no external network.
2. Generate the two identities separately with [identity.sh](../../infrastructure/aws-development/autotrader/identity.sh). Use `sh identity.sh client "$NEW_CLIENT_DIR"` on the development host and `sh identity.sh server "$NEW_SERVER_DIR"` in the secure provisioning environment. The test default is seven days. For sustained development append `90` to each command and check both certificates daily with `openssl x509 -checkend 1209600 -noout -in "$CERT"`. Rotate both identities during a drained window before the last fourteen days. Use fresh private directories on memory-backed storage. The public certificates are the only files exchanged between the two sides. Verify fingerprints over a trusted channel. See the [configuration register](../architecture/configuration-register.md#optional-autotrader-development-route-1672).
3. For an approved test or release, deploy the [Dockerfile](../../infrastructure/aws-development/autotrader/Dockerfile) with its own directory as build context, one replica and service-scoped runtime variables. Use one Railway TCP proxy to port 8443 with TLS passed through. Do not provision an HTTP domain. Verify the proxy address and port with the service owner. Restrict AWS outbound access to the approved IPv4 address and assigned port. Record the security group rule ID. If DNS changes, stop and reconcile the exact rule before resuming.
4. Copy the public server certificate beside the AWS client identity. Make the directory owned by the pinned link user (UID 99), mode 0700, with files mode 0600. Generate a distinct candidate using `python3 render.py "$BASELINE" "$RAILWAY_ENDPOINT" "$CANDIDATE"`. Compare with the deployed baseline. Only `dest0` may change. Mount the credentials directory read-only at `/run/at`. Validate with `haproxy -c -f` against the mounted candidate, using the same image and DNS as the current link. Refuse a missing, expired or mismatched certificate.
5. Test through a separate private listener restricted to the diagnostic worker. Check both TLS identities, current pause, listing count, distinct links, prices, year, fuel, transmission and model. Never log the search URL, individual adverts or dealer identifiers. A 200 response alone cannot establish success. Stop on denial and honour the shared cooldown. Compare both example vehicles in the dealer view after an approved release.

### Deployment and rollback

Drain the development worker before replacing the market link. Keep its original image, addresses, network attachments, capability drops, read-only root and original config for rollback. Mount the candidate in place of the original config and add the dedicated read-only identity directory. Start only one link at the normal address. Verify the expected port, queue health, other providers' routing and successful authenticated connections before reopening work. Monitor relay TCP connect time, bytes and termination state alongside the worker's HTTP outcome. Relay logs cannot identify the provider's HTTP status inside TLS.

For failure or expiry, drain and restore the saved link configuration without the credential mount. Verify the original route and honour any outstanding pause. Remove the dedicated outbound rule, TCP proxy and relay when retired. Verify all three removals before destroying the temporary identities. Keep the AWS queue and history in place.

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
| Edge monitoring | `OPS_CF_ACCOUNT_ID`, `OPS_CF_ANALYTICS_TOKEN`, `OPS_CF_WORKER` | The API uses a dedicated zone analytics reader for the proxied development host. The retired Worker variables stay out of the API. Check live traffic, firewall events and crawler samples separately. |
| Outside sales | `OUTSIDE_CONFIRMATION_ORIGIN`, `OUTSIDE_CONFIRMATION_SECRET` | Confirmation remains disabled as on the former site. A dedicated signing secret is staged. An isolated guest origin requires validation before activation. |
| Push | `PUSH_IMAGE_URL`, `WEB_PUSH_CONTACT`, `WEB_PUSH_VAPID_PRIVATE_KEY` | New signing material and contact settings are scoped to this origin. Push delivery stays blocked. Do not reuse the previous browser subscriptions. |
| Offsite audit proofs | `AUDIT_R2_ACCESS_KEY_ID`, `AUDIT_R2_ACCOUNT_ID`, `AUDIT_R2_BUCKET`, `AUDIT_R2_SECRET_ACCESS_KEY`, `AUDIT_R2_SEED_SHA256` | **Enabled on AWS development as of 31 December 2026.** The scheduled verifier compared the retained history and published a new checkpoint. Confirm the latest match and next check in Security NOC → Audit integrity. Keep the original locked audit history and its independently trusted seed fingerprint. Check every retained observation against the signed trail before enabling a single writer. Never reuse media keys or initialise a replacement history. A manual comparison does not turn on scheduled verification. |
| Recovery access | `RECOVERY_ACCESS_KEY_ID`, `RECOVERY_BUCKET`, `RECOVERY_SECRET_ACCESS_KEY` | The host backup job supplies recovery credentials outside the application. Verify independent custody of the decryption material. |
| Backup NOC | `BACKUP_BILLING_OFFSITE`, `BACKUP_KIT_REPORT`, `BACKUP_LOG_GROUP`, `BACKUP_NEON_DB_BRANCH`, `BACKUP_NEON_DB_PROJECT`, `BACKUP_NEON_DB_TOKEN`, `BACKUP_NEON_OPS_BRANCH`, `BACKUP_NEON_OPS_PROJECT`, `BACKUP_NEON_OPS_TOKEN`, `BACKUP_NOC`, `BACKUP_RAILWAY_BILLING_VOLUME`, `BACKUP_RAILWAY_REDIS_VOLUME`, `BACKUP_RAILWAY_TOKEN`, `BACKUP_S3_FILTER_ID`, `BACKUP_WEB_BUCKET` | The Cape Town reader uses bounded host evidence and its own journal. Former host tokens stay outside the API. The frontend restore passed. Configuration custody and a current Railway recovery rehearsal remain gaps. |

### Security NOC release checks

Preserve the hostname, zone identifier and dedicated read-only analytics credential on the development API. Check that the API can reach the provider over HTTPS after recreating it. Never pass these settings to the client. Start with the [Security NOC](security-noc.md) and compare both reading windows for the same hostname and period. A quiet crawler feed can be empty. Protect the administrative endpoint and check that signed-out requests remain denied.

After an edge change, check the HTTPS redirect, minimum TLS version, allowed HTTP methods and rate limiting for sign-in and password recovery.

## Cars.co.za market worker (#1677)

The development market worker uses an isolated network. On 1 January 2027 a read-only check failed to resolve `api.apify.com` inside the existing worker. The link had eight approved sites and the worker had no dedicated credential. At rollout, keep the running AutoTrader configuration as the baseline. Run [market_apify.py](../../infrastructure/aws-development/market_apify.py) with the original config and a new candidate path. Review the diff, validate with the existing image and mounts using `haproxy -c`, and reject drift. The candidate adds a single TLS hostname on port 443, with no default backend, retries or public listener.

Drain the old worker. Keep the previous link and worker for rollback. Map only `api.apify.com` to the existing internal link address in the replacement worker. Preserve all other host mappings. Use the restricted development secret through the private provisioning path and copy the API's cost owner setting into the worker. Do not expose secret values in command arguments, logs, the API or the client. Verify certificate hostname and trust from the worker before a dealer search. Confirm one paid start and an uncharged repeat, inspect the owner cost meter and verify the other providers. On failure stop the new worker, restore both original configurations and keep the daily counter.

## Recovery procedure

1. Record the incident, the current time in SAST and the newest independently verified recovery point. Block writes and stop schedules and all delivery, market and billing jobs on the former writer. Preserve newer unsynchronised records. Never start two writers.
2. Choose the last matching verified copy. Each daily **03:15 SAST** run copies the four databases, Lago Redis, R2 media and the installed dealer web export into one encrypted archive. An invalid public export is excluded and flagged in the backup log so database and media copies can continue. Check its checksum in S3 and its readback in Frankfurt. Retrieve recovery keys through the separate controlled process. A missing or untested key is a recovery risk.
3. Restore into isolated new targets first. Validate database roles, guards, schema and the signed audit chain. Compare dealer records, stored file references and object hashes. Test the Redis dump. Keep website AVA, live payments and historic delivery jobs isolated. Use the restored media in a separate bucket if the source is unavailable.
4. The Amsterdam project holds a cold copy. Original development service definitions, variables, deployment history and Neon data remain available. Neither that initial copy nor the old Neon source follows new Cape Town writes. Restore the chosen archive and reconcile newer writes before promoting any recovery target. Validate the exact API and worker release, frontend origin, independent operations database, TLS, queue namespace, allowed recipients and Lago endpoints before bringing up the recovery API and workers. Leave GitHub automatic deployment off on those services.
5. Check readiness, sign-in, Helpdesk, an authorised read, one disposable write, media retrieval, worker heartbeats and notification isolation. Switch development ingress only after checks pass. Record observed data loss and recovery time. Reverse the same single-writer procedure for failback. Website DNS rollback is independent of dealer recovery.

The 13:24 SAST drill on 31 December restored the application, operations, Lago and Lago recovery databases, verified the Lago Redis dump and checked 894 media and document objects. All 359 restored dealer web files matched the active release. The [public export helper](../../infrastructure/aws-development/webcopy.py) validates the restored manifest. The [observer](../../infrastructure/aws-development/observe.py) compares its digest to the live asset tree. The receipt expires after seven days and stops matching when the release changes. The drill did not exercise a public failover, independent key retrieval, a full rebuild from an empty AWS account or a live promotion of the Railway copy.

### Independent recovery evidence

A failed restore is immediately critical. Schedule a new isolated restore before seven days have elapsed. A newer nightly copy does not invalidate a recent successful exercise. The copy and drill timestamps remain separate. A drill performed after a copy alone cannot prove that exact archive was restored.

For the kit and Railway checks, the operator must first demonstrate separate key retrieval and configuration recovery or a cold restore on the isolated recovery service respectively. Record the selected archive and the completion time in SAST in the private exercise log. After a successful verification, atomically replace the corresponding regular file under `/opt/ta/state` as root, mode `0600`, at most 1 KiB. A failed exercise must remove the prior success or replace it with a failed receipt. Never include credentials, destinations or keys in the receipt.

| Receipt | Required JSON fields |
| --- | --- |
| `kit-drill` | `scope` = `"kit"`, `verified` = `true`, `at` = integer epoch seconds of completion, `archive` = tested archive filename |
| `railway-drill` | Same fields with `scope` = `"railway"` |

Use an actual `cpt-dev-full-YYYYMMDDTHHMMSS-SAST.aes` archive less than 26 hours old at the exercise. The observer rejects future, invalid, mismatched or week-old evidence. The flags describe operator attestations, independent of daily readback. Leave gaps visible until a real exercise succeeds. Host rebuild automation and replacement of log parsing with structured copy receipts are tracked in [#1657](https://github.com/seantunley/tradeapp/issues/1657).

## Release verification

The normal [CI build](../../.github/workflows/ci.yml) targets the Cape Town URL for both app and API. `AWS_DEV_TURNSTILE_SITE_KEY` is the public site identifier for this hostname. It is distinct from the recovery widget. CI cannot publish the AWS site. For legacy recovery only, first confirm the recovery API and ingress plan, then explicitly enable `CLOUDFLARE_WEB_DEV_ENABLED` and `RAILWAY_DR_PUBLICATION_ENABLED`, run CI manually on main and use [manual web publication](../../.github/workflows/web-release.yml) for that same revision. Disable recovery publication afterwards. Ordinary pushes and PRs do not retain a legacy candidate.

### Numbered commands for an AWS release

Use a fresh checkout of the reviewed release. Only the development operator can promote a revision. CI builds and checks code. It does not promote AWS or run the database check there. The following procedure is for the existing host. Follow [#1657](https://github.com/seantunley/tradeapp/issues/1657) for missing rebuild definitions. Use Bash, stop on any failed step and keep secret files and image configuration out of logs.

1. **Pin the reviewed SHA.** For routine releases use the approved main revision and its green checks. Confirm the target is the Cape Town development instance. Check active sessions, scheduled jobs, the current archive and rollback compatibility. Save the current image IDs, configuration references and web tree privately. Keep production, the website AVA trial and DR services separate.

   ```bash
   set -euo pipefail
   test "$(git rev-parse HEAD)" = "${RELEASE_SHA:?supply the full approved commit}"
   [[ $RELEASE_SHA =~ ^[0-9a-f]{40}$ ]]
   test -z "$(git status --porcelain)"
   node --test infrastructure/aws-development/redirect.test.mjs
   python3 -m unittest discover -s infrastructure/aws-development -v
   ```

2. **Build the backend from that checkout for any API or worker change.** Transfer the image and reviewed check script through the private deployment channel. Verify both digests on arrival. Compare the schema shape against the base. For changed tables, indexes or guards, first run the separate authorised [owner job](../architecture/deployment-and-release.md#schema-changes-and-the-owner-job-1103) against development. Use a separate restricted operations job with `python -m scripts.database_roles check --backup` for a changed operations journal. Never inject either owner login into a service.

   ```bash
   image="ta-api:dev-$RELEASE_SHA"
   docker build --pull --platform linux/amd64 -f backend/Dockerfile \
     --label "org.opencontainers.image.revision=$RELEASE_SHA" -t "$image" .
   docker image inspect -f '{{.Id}} {{.Config.User}}' "$image"
   sha256sum infrastructure/aws-development/check_candidate.py
   ```

3. **Run the restricted gate before replacing any backend process.** Run on the development host from the staged checkout of that SHA with the original API still available. Set `EXPECTED_IMAGE_ID` to the verified image ID from step 2. Source the protected launch definitions only after reviewing them privately. They provide the worker's restricted database profile, TLS material and private network. The [target check](../../infrastructure/aws-development/check_candidate.py) validates the stage, Cape Town application endpoint, login, TLS, schema and guard, then executes **`python -m scripts.database_roles check`** inside the candidate. It may record verification metadata. Never run `prepare` with this profile.

   ```bash
   set -euo pipefail
   set +x
   umask 077
   [[ $RELEASE_SHA =~ ^[0-9a-f]{40}$ ]]
   gate="$PWD/infrastructure/aws-development/check_candidate.py"
   test -f "$gate"
   cd /opt/ta
   image="ta-api:dev-$RELEASE_SHA"
   test "$(docker image inspect -f '{{.Id}}' "$image")" = "${EXPECTED_IMAGE_ID:?}"
   test "$(docker image inspect -f '{{.Config.User}}' "$image")" = '10001:10001'
   test "$(docker image inspect -f '{{index .Config.Labels "org.opencontainers.image.revision"}}' "$image")" = "$RELEASE_SHA"
   source /opt/ta/work/parity/full-api.sh
   docker run --rm --pull=never "${worker[@]}" -e GIT_COMMIT="$RELEASE_SHA" \
     -v "$gate:/run/check_candidate.py:ro" "$EXPECTED_IMAGE_ID" python /run/check_candidate.py
   ```

   Require exit zero, `runtime_login=verified` and the expected shape. Missing tables, query indexes, audit or backup grants, a wrong image or a preflight error must stop the release. Leave the existing services in place and record the failure without logging configuration. A Railway pre-deploy result cannot satisfy this check.

4. **Build the web export if changed** in a separate shell from the same checkout, using Node 22 and the public development widget.

   ```bash
   set -euo pipefail
   cd mobile
   export EXPO_PUBLIC_BACKEND_URL=https://dev.tradeapp.co.za
   export EXPO_PUBLIC_APP_URL=https://dev.tradeapp.co.za
   export EXPO_PUBLIC_TURNSTILE_SITE_KEY="${AWS_DEV_TURNSTILE_SITE_KEY:?Missing AWS dev public widget}"
   export EXPO_PUBLIC_WEB_SESSION_COOKIE=true
   export EXPO_PUBLIC_APP_ECONOMY_MODE=true
   export CI=1 EXPO_NO_TELEMETRY=1
   yarn install --frozen-lockfile --non-interactive
   yarn build:web
   node scripts/measure-web-build.mjs dist --summary
   node ../infrastructure/cloudflare/web/validate.mjs
   grep -Fqr -- "$EXPO_PUBLIC_BACKEND_URL" dist/_expo/static/
   grep -Fqr -- "$EXPO_PUBLIC_TURNSTILE_SITE_KEY" dist/_expo/static/
   ```

5. **Stage affected services in the same private host shell as step 3.** Supply `DEV_API_IP` from the verified private gateway mapping. Create stopped candidates using the checked image ID. Check the private network, trust mounts, API-only integration settings and read-only delivery controls before switching. For a web-only release skip backend steps.

   ```bash
   docker create --name "ta-api-next-$RELEASE_SHA" --restart unless-stopped \
     --ip "${DEV_API_IP:?}" "${api[@]}" "$EXPECTED_IMAGE_ID"
   docker create --name "ta-dev-market-next-$RELEASE_SHA" --restart unless-stopped \
     "${worker[@]}" "${market[@]}" "$EXPECTED_IMAGE_ID" python -m services.market_queue
   docker create --name "ta-dev-notifications-next-$RELEASE_SHA" --restart unless-stopped \
     "${worker[@]}" "${message[@]}" "$EXPECTED_IMAGE_ID" python -m notification_worker
   ```

6. **Promote during an approved quiet window.** Drain work and prevent new writes. For each affected role, first verify the stopped candidate. Retain the prior container, start its replacement and confirm health before continuing. Keep one writer, scheduler and worker of each type. Use `ta-api`, `ta-dev-market` and `ta-dev-notifications` in that order for a coordinated release. Never start a duplicate to test it against the shared database.

   ```bash
   case "${role:?}" in ta-api|ta-dev-market|ta-dev-notifications) ;; *) exit 1 ;; esac
   next="$role-next-$RELEASE_SHA"
   test "$(docker inspect -f '{{.State.Status}} {{.Image}}' "$next")" = "created $EXPECTED_IMAGE_ID"
   docker stop --time 60 "$role"
   docker rename "$role" "$role-prev-$RELEASE_SHA"
   docker rename "$next" "$role"
   docker start "$role"
   ```

7. **Verify before restoring traffic.** For the first release of this monitor, obtain the owner’s approval for the exact commit. Release the reviewed API, workers and observer to AWS development and verify the header through the gateway before merging the uptime change into main. The existing deployment lacks that header. Check `ta-development-evidence.timer` and the backup timer. Confirm the API is ready and worker heartbeats are fresh. Promote only the verified public export at `/srv/ta`, retain referenced hashed bundles for open tabs and switch entry points last. Confirm the served assets match the staged manifest. Leave R2 primary. Use this read-only check and the list below.

   ```bash
   systemctl is-active ta-gateway.service ta-development-evidence.timer ta-cape-dev-backup.timer
   url=https://dev.tradeapp.co.za
   curl -fsS -D - -o /dev/null "$url/api/operations/live" | grep -Ei '^x-tradeapp-dev-check:[[:space:]]*ok[[:space:]]*$'
   curl -fsS "$url/api/operations/ready" >/dev/null
   docker exec -i ta-api python <work/parity/heartbeat.py
   ```

8. **If a check fails**, pause writes and jobs, stop replacements and restore the retained containers to their original names with the previous configuration. Restore the prior web tree and observer together where affected. Recheck health and record SAST times, version and checks. Do not reverse a database migration blindly or switch to Railway automatically. A rollback to a release without the health header raises a monitoring incident.

### Acceptance checks

- Expect HTTP 200 on the home page, login, onboarding and Helpdesk. The signed-out session and administrative panel probes should be denied. Readiness must report a writable database, schema present and coordination available.
- Run the [redirect tests](../../infrastructure/aws-development/redirect.test.mjs) with Node and [development boundary tests](../../backend/tests_docstore/test_aws_development.py) with a disposable test database. Verify desktop and phone login forms, service worker registration and Turnstile loading without submitting credentials.
- Treat a provider's TLS handshake and local client configuration as separate from a valid commercial transaction. Test with a pre-approved account before promising end-to-end results. No paid integration, live payment or production trial transfer forms part of these checks.

## Revision history

| Date | Version | Change |
| --- | --- | --- |
| 2026-12-31 | 1.0 | Initial Cape Town development and recovery reference (#1653). |
