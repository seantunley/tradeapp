# Deployment, CI/CD and release management

## Development hosting on 31 December 2026

The reviewed main branch remains the source for development. Deployment of the Cape Town application is an operator-controlled release. The three original Railway app services have GitHub auto-deploy disabled and no active deployment. The former Railway success event does not publish an AWS release. The [development build](../../.github/workflows/ci.yml) sets both Expo origins to the Cape Town site and uses `AWS_DEV_TURNSTILE_SITE_KEY`. Development economy mode is separate from the production configuration. The recovery candidate uses the separate legacy widget and origin only on an explicitly enabled manual main build. [Publication](../../.github/workflows/web-release.yml) requires another manual action. Keep production credentials, approvals and infrastructure separate. The prior pipeline below documents the previous topology.

[Current architecture, verification and recovery](../modules/aws-development.md) · [#1653](https://github.com/seantunley/tradeapp/issues/1653)

## Earlier reference and implementation details

> **Historical baseline — 9 December 2026; not yet re-verified against current main (12 December 2026).** Do not treat this reference as a current deployment or business-rule certification. Reconciliation is tracked in [#909](https://github.com/seantunley/tradeapp/issues/909).

**Living reference — v3.0 | 2026-12-09**  
**Inspected baseline:** [main @ 7f4dd8cc](https://github.com/seantunley/tradeapp/tree/7f4dd8cc5cb00583186e71567c43f6e9a03ce164). Code and repository evidence only; no live configuration or test certification. Proposed controls are explicitly identified. See [maintenance index](technical-reference.md).

## Recon release checks (#1414)

Before merge, follow #1103 to prepare the new recon collections and indexes with the database owner and run the restricted-role check. Release the API before the new clients. Smoke-test manual entry with suggestions off, then an authorised dealer estimate, manager correction and a denied cross-dealership read. Verify paid features only in configured development. See [recon estimates](../modules/recon-estimates.md).

## Delivery architecture

```mermaid
flowchart LR
  D[Branch and PR] --> C[CI and container checks]
  C --> R[Review and merge]
  R --> B[Provider builds]
  B --> W[Cloudflare Workers Static Assets]
  B --> A[Railway API]
  A --> H[Live and readiness]
  W --> T[Smoke checks]
  H --> T
  T -->|Failure| X[Controlled rollback]
```

Repository workflow files: [ci.yml](../../.github/workflows/ci.yml), [web-release.yml](../../.github/workflows/web-release.yml), [container.yml](../../.github/workflows/container.yml), [release-please.yml](../../.github/workflows/release-please.yml), [uptime.yml](../../.github/workflows/uptime.yml). Existing [deployment foundation](../deployment/development-foundation.md) and [hosted architecture](hosted-development-2026-12-04.md) contain environment details. Do not infer current branch protections or provider deployment triggers from names alone.

Release checklist: record reviewed commit and check results; identify migration ordering and rollback compatibility; confirm provider environment variable names without values; deploy in approved environment; inspect readiness, TLS, auth, one synthetic submission and media/report path; monitor error rates and latency; document deployment IDs and rollback decision. Frontend and backend compatibility must survive staggered release. Never run a destructive migration solely to roll back app code. Actual CI runs and live release configuration not checked for this reference.


## 2. Reproducible build and actual hosting state
| Layer | Repository evidence | Provider observation |
| --- | --- | --- |
| API | backend/Dockerfile Python 3.11 slim-bookworm, copies backend and image assets, uvicorn server:app --workers 1 --no-proxy-headers | Railway builder RAILPACK, V3 build environment; Dockerfile path variable present but value redacted |
| API resources | Admission default 200 and bounded DB pool | Actual sizing and region recorded privately |
| Health | /api/operations/live and /ready | readiness path, 300 s timeout |
| Web | GitHub Actions runs yarn build:web, checks WASM and measures dist | Cloudflare Workers Static Assets behind the development gateway |
| CI | Python 3.11, Node 22, yarn frozen lockfile | Actual PR checks not run by this docs commit |
| Release | release-please workflow | Confirm actual release/tag automation and provider Git deployment SHA |
[hosting snapshot](hosting-configuration-2026-12-09.md) records the public-safe architecture; exact deployment settings are private. Main HEAD differs from latest successful API commit. Do not assume merge means deploy. Backend Dockerfile includes make-logos and light logo; verify watch patterns include all build inputs. CI container validation builds image, verifies non-root Chromium, verified PostgreSQL TLS, boot in dev/prod, vulnerability scan.

## 3. Environment and release procedure
Backend variables belong to Railway and secrets are runtime. Frontend EXPO_PUBLIC_* variables belong to the GitHub Actions build and are public in output. Set APP_ENV=production for hosted secure runtime; APP_STAGE identifies commercial vs hosted development. Check MFA_TEST_OFF, economy mode, supplier callbacks, private media and cookie switch pairs. Do not copy development bypasses to commercial release. See [register](configuration-register.md).

```mermaid
sequenceDiagram
 participant G as GitHub
 participant C as CI
 participant R as Railway
 participant V as Cloudflare
 participant O as Operator
 G->>C: Reviewed PR
 C-->>G: Tests and container/security gates
 G->>R: Merge and matching watch paths
 C->>V: Publish validated main export when inputs change
 R-->>O: Deployment ID, readiness
 V-->>O: Deployment ID, assets
 O->>O: Compare actual SHA and smoke checks
```
Release gate: reviewed commit, CI green or documented accepted exception, migrations compatible with old and new builds, explicit dependency versions, provider config recorded, rollback revision, synthetic tests on actual URL, monitor logs. For schema changes use expand/backfill/contract, defer destructive steps until no old readers. If rollout fails, stop promotion, determine whether writes occurred and roll back only compatible code; if data changed use DR review. Record actual provider revisions and time. Verify build/runtime separately; no deployment was performed for this documentation PR.


### Protected data rollout and rollback (14 December 2026, #362)

1. Deploy the dual reader with the existing keys. The default `RECORD_ENCRYPTION_V2=off` keeps new writes compatible. Confirm every reader, including maintenance processes, is ready. Verify separate key custody and test an isolated restore before enabling the new format.
2. Explicitly set `RECORD_ENCRYPTION_V2=on` when ready. Format migration and changing keys are independent. To rotate a key, add an independent key last in its list, confirm every replica has both keys and then promote the new key to first position. Retain its predecessors and drain old writers. To roll back, keep the dual reader and put the previous key first with the new one still listed. Switching the flag off preserves upgraded records. An older single-key binary cannot read them.
3. From `backend`, run `python -m core.key_rotation` in the intended environment. It verifies without writing. Use `--kind field`, `--kind mfa`, `--kind credentials` or `--kind files` to narrow scope. Counts are before replacement, by position in each list, starting at one. Missing counters mean zero. It covers the record, authenticator and AI keys in every table that holds them: accounts, dealerships, helpdesk, supplier reports, dealer applications, external buyers' contacts, the notification keys installed in the cockpit, the cost book and copies of these in the trash. It also counts every file in private storage by the key its first bytes name (#1499). `not_checked` lists what that run could not look at. While more than one record key is listed, it also counts what is tied to an earlier one and can't be re-encrypted: external buyers' requests to receive nothing more, and messages still waiting to be sent, whose address is stored only as a code made with the key. Such a message would never go once that key is removed. A message queued since the change names the first key and isn't counted. One from before the key was noted counts until it has gone or expired. Review invalid records privately before making changes.
4. On an approved maintenance run, add `--apply --limit 250` to cap committed rows. The same limit caps the stored files moved in that run. The command refuses to change records unless version two is explicitly enabled; `--kind files` doesn't need it. Repeat until an unrestricted verification pass is clean. Exit 0 means that everything this run can reach was checked and only the first key is needed. Exit 1 means that changes were made or are needed, an earlier key is still in use, or something was not checked. Exit 2 indicates invalid records or conflicts. Treat any interrupted run as incomplete. The count of files and the move of files each keep their place, so the next run goes on from there. The move goes through private storage first and then the files kept in the database. Never reset a factor or blank data to force a clean result.
5. `--apply` also moves the stored files that name an earlier key to the first one (#1499). It used to count them only, so an earlier key could never be retired.
   - **Before the first pass.** Every server and the recovery verifier must already have the new key in their list, because a moved file opens with that key only. Finish any copy of files between Postgres and private storage first.
   - **When.** Away from the daily independent copy: a file that changes while it is copied makes that copy start again. Do it only to retire a key. Each file is read once and stored once, and the independent copy takes it again. For files alone, use `--kind files` with a larger `--limit`, such as 5000.
   - **What it does.** A file is replaced under its own name, and only while private storage still holds the copy that was read, so a file deleted or saved again meanwhile is never brought back. An ownership report file is named by its sealed bytes, so it becomes a new file, and the car, the VIN order and the trash entry naming it change in one transaction. The car's advert text stays current, also when the car is in the trash or is restored later, so it is not paid for again.
   - **A damaged file.** One that won't open is left as it is and passed by, so the others still move, also with a small `--limit`. Every later pass of that round reports it as `files_unreadable` and exits with 2. The next round tries it again. The earlier key can't be retired until that file is repaired from a copy or no longer used.
   - **Afterwards.** The replaced ownership report files go with the next clean-up of unused files, which runs when a server starts. Until then the check still counts them, so restart the server and check again.
6. Require zero old-key counts, zero legacy values and a clean full verification after writers drain. Three things can't be moved: external buyers' requests to receive nothing more, messages still waiting to be sent, and backups and independent copies made with the earlier key. Check separately for exports, retained backups, queued jobs and other copies: the command always says that it did not check these. Keep the decryption keys available for all retained copies. Retirement needs an independently verified inventory, owner approval and a tested recovery procedure. This command never withdraws keys.

For suspected compromise, restrict access, preserve incident evidence, involve the security owner and assess exposure of each affected credential. Re-encryption alone cannot revoke a credential or invalidate an existing session. Document replacement and containment decisions privately.

### Limiter preflight and staged rollout (14 December 2026, #361)

Run the [candidate binding check](../../infrastructure/cloudflare/README.md) before
switching Worker traffic. The ordinary CI fixtures exercise malformed bindings,
invalid decisions, exceptions, IPv6 and coarse shared-address behavior. Only the
private candidate check can compare the proposed version's binding metadata with
the reviewed limits. Treat a configuration failure as a release blocker.

Deploy the backend in observe mode. On staging verify two authenticated accounts
behind one address, grant downloads, a dealership aggregate and recovery at the
minute boundary. Review observed peaks before selecting limits. A rollback to
observe mode leaves the independent edge policy and hourly budgets in place.
The page for live and ready checks is insufficient evidence of a working limiter.

## 4. Build artefact and runtime contract

**Route chunks (#1385).** The production [web build](../../mobile/app.json) emits separate scripts for routes such as login, inspections and reports. Publish all files in the export together. When verifying a deployment, load `/login` in a fresh browser, navigate to Request dealer access, then test a sign-in and a direct authenticated link. Confirm each deferred script returns JavaScript, including after a refresh. If the shell points to missing scripts, restore the matching export as a unit. The [size report](../../mobile/scripts/measure-web-build.mjs) counts static entry tags separately from deferred scripts. Use a browser trace for the total downloaded by a specific route.

A release does not change a vehicle catalogue that is already loaded: start-up keeps the one its marker trusts. A new bundled file (such as the 20-year list, #1019) reaches an existing database only when an admin uploads the price file in the cockpit or calls `POST /api/admin/vehicle-specs/reseed`. An empty database loads the bundled file at first start.

[backend/Dockerfile](../../backend/Dockerfile) uses repository-root context, python:3.11-slim-bookworm pinned by digest (#1459), locked requirements, installs `libatomic1` first (Playwright 1.66's own driver needs it before it can install anything, #1256), installs Chromium with dependencies and apt upgrades, checks installed packages, removes pip/setuptools/wheel/bootstrap wheels. UID/GID 10001, non-root; code/assets root-owned non-writable. Mutable catalogue at /var/lib/tradeapp/vehicle_specs_kredo.json.gz (directory 0750, file 0640). Includes logo-tradeapp.png and logo-tradeapp-on-light.png, make-icons and make-logos; no .cors-origins in image. Entrypoint exec python -m uvicorn server:app --host 0.0.0.0 --port ${PORT:-8000} --workers 1 --no-proxy-headers. One Uvicorn worker per image, not a global replica configuration. Railway builder setting observed RAILPACK; Dockerfile path variable present but effective build mode not established from build log. No mounted volume observed; catalogue mutations on ephemeral disk require explicit persistence/recovery evidence. Watch patterns omitted light logo/make-logos in observed service: ensure relevant assets trigger deployment before release. Since #1441 the image installs FastAPI 0.168.3 and Uvicorn 0.58.0 (Dependabot's 21 December server group, #1428). Since #1443 it installs `zxing-cpp` 3.1.1, which reads licence discs on the server; 3.2.x stays held back (#1259). After deployment, scan a real disc once to confirm.

[mobile/package.json](../../mobile/package.json) version 1.0.7, Expo ~57.0.34, React 19.2.3, RN 0.86.3, Node engines 22.x, Yarn 1.22.22; web build expo export --platform web --output-dir dist --clear then verify dist/zxing_reader.wasm. Postinstall copies WASM from `barcode-detector`; since #976 that is 3.2.6, which brings zxing-wasm 3.1.9 with PDF417 and QR decoding fixes, so the copied `zxing_reader.wasm` changes with it. Since #1441 `lucide-react-native` is 1.94.0. `@react-native-async-storage/async-storage` stays at Expo 57's exact pin 2.2.0: [Dependabot](../../.github/dependabot.yml) now skips its patches too, and skips `expo-audio` minor and major updates, which move only with the SDK. The app's commands no longer include Expo's `reset-project`, which moved or deleted the `app` folder (#1499). GitHub builds the public assets separately from the Railway API runtime. Public EXPO variables embedded at build, not secrets; change requires rebuild.

### Measuring initial web scripts (#989)

The hosted web build adds an aggregate size report after export and the existing scanner asset check. Compare the script references in the generated index with the exported files. A missing or incomplete mapping yields a null entry measurement. Verify direct administration and operations links, retry after an interrupted import, a fresh dealer launch and normal native navigation before release.

## 5. Exact CI execution and gating

### Held mobile upgrades (#911 and #578)

[The SDK 57 reference](https://docs.expo.dev/versions/v57.0.0/sdk/svg/) recommends the installed SVG library 15.15.4.
Even [the newer parent manifest](https://github.com/software-mansion/react-native-svg/blob/main/package.json)
reviewed on 14 December 2026 still requests `css-select` 5.x. The 5.2.2 lock entry allows `css-what` 6.x.
[Selector 7](https://github.com/fb55/css-select/blob/master/package.json) requests
[the corrected 8.1 series](https://github.com/fb55/css-what/blob/master/package.json). Both newer packages declare
ES modules. Forcing those major versions would bypass the parent compatibility contract.

Keep the existing lock until a compatible parent resolves the corrected parser. The test tooling separately needs a
release that accepts the modern `glob` API. The callback-based 7.x consumers cannot assume compatibility with the
14.x exports. Check the frozen install, SDK compatibility, mobile tests including coverage startup, web export and QR
scanning on a phone before accepting an upgrade. Confirm resolution through the dependency update job. Review both
holds by 11 January 2027 or earlier on an SDK upgrade. The [security reference](security-architecture.md) identifies
the specific advisories and current mitigations.

```mermaid
flowchart TD
  P[PR or main push] --> D[changes job]
  D -->|backend needed| S[4 backend shards + latency shard, each isolated PG18]
  D -->|app-only except assets| B[Stable backend result]
  S --> B
  P --> M[Mobile checks]
  P --> G[Secrets scan]
  P --> A[Python and mobile audit]
  P --> C[Container validation]
  B --> R[Review and branch rules]
  M --> R
  G --> R
  A --> R
  C --> R
```

[CI workflow](../../.github/workflows/ci.yml) declares required checks backend, mobile, secrets, audit-python, audit-mobile in comments; actual branch ruleset not re-read here. Concurrency ci-ref cancels prior in-progress run. changes job computes PR diff, skips backend only if every changed file under mobile/ and none under mobile/assets/. A PR whose every changed file is under docs/, counting both the old and new path of a move, skips backend, mobile and web export ([ci-changes.sh](../../.github/scripts/ci-changes.sh) works out all three; [its tests](../../.github/scripts/ci-changes.test.mjs) cover moves both ways, deletions, mixed changes and failed comparisons); GitHub counts a required job skipped by its condition as passing, and the backend aggregate accepts the skip. Root files such as API_REFERENCE.md are not under docs/ and still run backend tests. [Container validation](../../.github/workflows/container.yml) ignores PRs that change only docs/. Main push, manual, unknown/empty diff fail closed to backend. Stable backend job requires changes successful and legitimate skip or all shards successful. 4 shards (0..3), each PostgreSQL18 service, Ubuntu, 30min job, pytest step 20min. Collect with pytest --collect-only; unique sorted file names, every fourth file to shard; empty shard/failed collection refuses. Each shard parallel tests via -n 4 --dist loadfile, serial test_ai_*.py plus test_log_scans.py, test_operations_store_checks.py, test_ops_alerts_hardening.py and test_raw_only.py run separately; both must pass. Compileall, pyflakes undefined names/crash check, app import with CI-only TLS/secret placeholders. Import does not establish DB connection. 300s faulthandler, durations list. Do not mistake app-only green aggregate for backend tests actually executed.

Mobile: Node22, frozen Yarn lock, Expo install --check offline, TypeScript noEmit ratchet against quality-baseline.json, Jest screen smoke, SAST boundary Jest under America/New_York, ESLint error ratchet. Its rules include one that refuses `onPress` on a `<Link asChild>`, which makes a browser reload the page (#949). Baseline thresholds not zero-error guarantee; lower when fixed. Secrets: full checkout, gitleaks PR scan and full history across refs with redaction; prohibit tracked vendor docs/PDFs, credential files, env and private key material. Audit gates use pip-audit/yarn audit with tests for failure semantics, high/critical accepted unexpired exceptions only. No provider secrets in CI fixtures.

Run by hand, not in CI: [check_vehicle_detail_mockup.py](../../scripts/check_vehicle_detail_mockup.py) drives the dealer's own vehicle page in a real browser against a local web build (its address is the argument; set `CHROMIUM_PATH` if Playwright has no browser). API replies are intercepted fixtures, so nothing reaches a live server. It covers the photo arrows, saving My offer to customer, contact and cover history, both outcomes, the estimate and empty states, and the layout from 960 to 1536 px wide. Since #1530 it checks that the page is one picture at 1280, 1440, 1536 and 1920 px: every block in the same place and the same size once the page's scale is taken out. It checks the values row and the bottom row in the owner's order, the 3 to 2 photo beside covers of the same height, and the small photos. It loads photos of three shapes with a colour on each edge and checks that all four edges show. It also checks the service history, identifiers and timeline with nothing behind a toggle, the mileage chart, and the Deal log row (managers only). It checks Share before the Trust Report in the header, and the phone page: no Deal log in its header (#1107), Share only while the car is live, and the Share this car sheet at 320 and 360 px wide and with enlarged text, with nothing past its edge (#1106). A cookie-session build needs the fixture token in session-reference form, which the script sets. The Trust Report check (#940) opens the options and verifies that the fixture has received no PDF request. It then presses Generate PDF and waits for the preview before checking the request. This checks the desktop interaction only. Use the seal tests to check document contents. Run it when a change alters that page.

[check_information_trading_desk.py](../../scripts/check_information_trading_desk.py) runs the same way for the Trading desk, on a build with `EXPO_PUBLIC_WEB_SESSION_COOKIE=true`. Since #1544 it checks the board: three covers drawn against trade, the highest cover, the last change and the closing time on one row, and no cover line on the Giving side. On 25 December 2026 it passed its desktop and tablet steps and the phone lists. It then stopped at the phone's Back button on the Give cover page, and stops at the same step without the board.

[Container workflow](../../.github/workflows/container.yml) builds repository-root Dockerfile, validates non-root/read-only files/no pip and Chromium, provisions disposable PG18 with temporary CI CA and DNS SAN certificate, boots both development and production with synthetic secrets and generated PDF seal; production verify-full; polls readiness and live; checks verified client TLS, catalogue read/write/backups, shipped logos/hash manifest, invalid make fallback and PDF generation (the Trust Report; the profit analysis PDF and its logo check were removed in #833). Container job 30min; inspect full workflow for scanner/artifact gate details. Test success is distinct from actual Railway image build evidence.

### The pinned base image (#1459)

The API image starts from one exact copy of `python:3.11-slim-bookworm`, so building the same commit twice starts from the same files. Before, a rebuild could pick up a new Python patch release without anyone choosing it. Debian's own security fixes still arrive with every build through `apt-get upgrade`. New Python 3.11 patches now arrive only when the digest changes. Dependabot proposes that once a month and never proposes Python 3.12 or later. For an urgent Python fix, update the digest by hand and let the container workflow build and scan it.

The [recovery image](../../infrastructure/recovery/Dockerfile) still follows `postgres:18-alpine`. It is deployed by its own digest after a scan.

### Actions used by the deployment jobs (#1442)

The web build moves from the `mobile` job to the publish and archive jobs through `upload-artifact` 7.0.2 and `download-artifact` 8.0.2. The upload is still a zip. The download now stops the job when the file's digest doesn't match, where version 7 only warned, so a damaged build can't be published. The archive job installs Python with `setup-python` 7.1.0 and signs in to AWS with `configure-aws-credentials` 6.3.3. All four run on Node 24, which GitHub's runners support.

These jobs run only on `main`, so a pull request can't test them. After merging a change to these actions:

1. Check that `cloudflare-web-dev` and `archive-web-dev` both passed on the merge commit, in the run called "Web release" (#1542). The archive job can fail without blocking the deployment, so read its own result.
2. Run [Development frontend recovery](../../.github/workflows/web-recovery.yml) on `main` in `verify` mode.

To roll back, restore the previous commit pins together.

### Desktop browser check (run by hand)

[check_dealer_desktop.py](../../scripts/check_dealer_desktop.py) drives the dealer screens in a real browser against a local web build. API replies are intercepted fixtures, so it sends no SMS and writes nothing to a live server. No CI workflow runs it. It covers the sidebar order and links (VIN reports through Settings, and Sign out beside it), a dealer group's full menu with the whole daily joke in a short window, the Get cover and Give cover tables (row and photo size, sorting, the grid view), saved drafts, My Valuations, and giving a cover. At phone widths it tabs through the filter strips and to the privacy link on Request access, and fails when a focused chip or its ring is cut off. It sets the window to 1600 px for the full-size My Valuations photo, which is smaller below 1536 px, and to 1920 by 940 px for the full vehicle detail. Run it when a change alters those screens.

### Home dashboard verification (#941)

The desktop fixture now enters through the monthly ring (`dashboard-deals`) and opens
`dashboard-worklist` before running the existing table, local scrolling and cover navigation
checks. See [the browser fixture](../../scripts/check_dealer_desktop.py) and the
[targeted component tests](../../mobile/__tests__/redesignHome.test.tsx). At phone width
check the two rows of counters and scroll to the activity strip. With a synthetic dealer
confirm the month total matches its outcome lists, opening a vehicle uses the right dealer
scope and returning to Worklist still exposes filters. Do not submit a paid lookup as a smoke test.

This frontend depends on the today-only ticker contract from #812. Integrate that change
first and recheck the combined revision. The dashboard adds no schema or environment
change. A frontend rollback to the ticker revision restores the worklist as the default.

### Advisory fixes in the native build tools (#1453)

`plist` 5.2.2, which `simple-plist` uses to write the iOS build settings, is an ES module. Expo's build tools load it through `require`, which needs Node 22.12 or later (or 20.19 or later). The app declares `>=22.12.0 <23`, CI uses the latest Node 22, and every EAS build profile pins Node 22.22.1 in [the build settings](../../mobile/eas.json). Web releases are unaffected.

`node-forge` is 1.5.0 (#1600, #1599). Only Expo's command line and its code-signing helper use it, so it runs when the app is built and never in the app or on the server. A native build after this update is its real test.

### ws and js-yaml moved in the lockfile (#1650)

The app's build tools use `ws` 7.5.16 and 8.23.4 and `js-yaml` 3.15.3 and 4.3.3. The app that dealers load doesn't change, and there is no setting or release order. A new high-severity advisory fails the package check on every pull request and on `main`, so fix the package before merging anything else.

## 6. Deployment verification, rollback, monitoring

1. Record approved main SHA, PRs, CI result/check URLs, changed migrations, build/runtime config diff; verify API and frontend deployments refer to intended revisions.
2. Verify Railway environment/service, region, builder and deployment logs, readiness and live. Check actual number of replicas and database TLS/role through safe ops evidence; readiness only validates minimum writable schema.
3. Verify the development Cloudflare gateway, WEB_DEV binding, static Worker release, rate limits and cache policy. Test login, app configuration and direct API denial except intended health endpoints.
4. Synthetic test login, scoped read/write, upload/read PDF, callbacks and version compatibility. Never send vendor-billable production request as a probe. Record actual runtime evidence, not just code presence.
5. Rollback app revision only if migration/data shape remains compatible. Revert Worker version if compatible with active secrets and origin state; never silently disable origin enforcement. Database restore only by explicit incident procedure after evaluating RPO and object consistency; do not run destructive scripts as deployment diagnostics.

[Uptime workflow](../../.github/workflows/uptime.yml) every 10min plus manual, concurrency group uptime no cancellation, 7min job. UPTIME_API_URL default Railway, UPTIME_WEB_URL defaults to the development Cloudflare gateway, optional UPTIME_EDGE_API_URL adds /api/app-config probe checking version strings in JSON. Each probe max20s ×3 attempts, 15s wait, HTTP200 required. Opens one outage issue assigned owner, comments/closes when all recover; scheduled GitHub delay possible, not sub-minute monitoring. Direct /live does not prove gated API access; actual repo variable values not inspected. Monitor separately readiness, provider errors and user-visible actions. See [hosting](hosting-configuration-2026-12-09.md), [edge](cloudflare-live-configuration-2026-12-09.md), [DR](disaster-recovery.md).

### Public website check (#1617)

[The website workflow](../../.github/workflows/website.yml) runs `node website/check.mjs` on a pull request that changes `website/` or an app file the website is built from: the logo, privacy policy, support content, inspection drawing, icons, fonts or Trust Report terms. It installs no packages, uses no secrets, deploys nothing and is not a required check. A draft skips it. Its output folder, `website/dist/`, is ignored by git. See [the website reference](../modules/public-website.md) for the publication process.

Changes to `infrastructure/ava-demo/`, `backend/routes/inspection.py` or `backend/services/inspection_languages.py` also trigger this workflow. It runs `python3 infrastructure/ava-demo/bundle.py` before checking the site so a change to the inspection guide cannot silently break [the voice preview](../modules/ava-voice-demo.md). The bundle goes to the null device. This check neither starts a call nor reads the preview credential.

Changes to `mobile/yarn.lock` also run the website workflow. The AWS packager checks that the locked ws 8.x version matches its pin before building. Run `python3 infrastructure/website-aws/voice/package.py --check-lock` to verify this without installing dependencies.

For the website voice supervisor, supply the monitored `OperatorTopicArn` on stack update. Keep the ledger and its current count. Validate the template, confirm the notification reaches the operator in isolation and rehearse [AWS reservation recovery](../modules/ava-voice-demo.md#aws-reservation-recovery) before opening admissions. Retain monitoring and the current ledger during rollback. Alarm state alone cannot confirm that a session ended.

For the interim AWS site, the workflow builds with `--aws-interim` alone and again with `--ava-demo`. It checks both outputs against the distribution rules and runs the admission and voice tests. A green run does not publish the site. Follow the [website release procedure](../modules/public-website.md) to publish assets before HTML, and the [voice handover](../modules/ava-voice-demo.md#aws-handover-1628) to update the function while preserving consumed starts. When replacing the fixed trial, set the SAST day on the existing counter under a version condition before deploying the daily build. Confirm readiness and the unchanged count, then publish the daily limit message. Do not redeploy the fixed trial template over the daily service.

### Backup NOC route check (#1185)

Verify the new API revision before opening the console. With collection off, an administrator should receive
HTTP 200 with `enabled: false` from the pulse. Check that the session remains usable and no new decoy finding
appears. A rollback to the affected middleware can reintroduce false alarms even with the collector off.
Pause console use on that revision and review earlier findings through the normal security process.
See the [regression tests](../../backend/tests_docstore/test_threat.py).

### Request size check (#1508)

After releasing the request limits, submit one car with photos and send one support ticket with a file. A 413 on an
endpoint that takes photos or files means it is missing from `UPLOADS` in `backend/core/body_limit.py`. Add it and
release again. No setting turns the limits off, and raising `MAX_REQUEST_BYTES` doesn't help an unlisted endpoint. Going
back to the previous API version is safe because nothing is stored.

## Vehicle condition release (#965, #1012, #1033)

Release the backend that recognises the Detailing service keys before clients submit them. Check a vehicle with a legacy Valet line, a new inspection with Other, and an edit with active covers. Preserve the expanded server validator while any saved inspections use these keys.

Deploy validation for all 52 part IDs and the updated report renderer before distributing the new app. The eight `inspection-*.webp` images ship in the client bundle only. Verify a wheel pair, a mechanical entry and a description-only edit. Keep the compatible server available if rolling the client back.

### Condition changes and app upgrades (#873)

Release clients that echo `cover_revision` from vehicle details before enabling condition editing for installed builds. A missing revision is treated as zero. After a material edit, even if the car had no covers, an older build receives HTTP 409 and needs an app update. A current client can reopen the vehicle to review the changes. Do not retry with a guessed revision.

On startup the existing batched backfill refreshes old `list_until` values under the new rule. Until it catches up, lists check dates for stale rows. Check the backfill log and watch read volume during rollout.

### Dealer startup verification (#990)

Deploy the API target list before activating client diagnostics. With sampling off, client requests carry no new reporting traffic. Exercise the Home worklist with a slow queue and a prompt owned list. A real background return, session change or dealership switch must start a fresh Trading Desk access decision, while duplicate active events during one check should share it.

### Database timing rollout (14 December 2026, #112 and #349)

Release the backend without a migration or extra environment variables. The ordinary
operations poll omits the new metrics. On a disposable system compare one request
after pool expiry with a repeat request using the [operator view](operations-control-centre.md).
Check that requests and readiness probes appear under separate labels. A rollback
removes the counters and restores the previous unbounded first table checkout outside
a transaction. Each restart clears all process readings.

[Operations TLS tests](../../backend/tests_docstore/test_ops_store_tls.py) present a
trusted certificate for the wrong host and an untrusted one for the expected host
to the real driver through a loopback listener. This exercises handshake rejection
without provisioning a separate store. Staging proxy and pooler verification remains
open under #129.

## Vehicle condition release (#965)

Ship the expanded server validation and report assets before enabling the new client. Build from the repository root. Check `condition-interior.webp` and `condition-dashboard.webp` alongside the exterior WebP and JSON in `/app/mobile/assets/images/`. Render a report with all three views and verify a second edit can add a private photo. Rolling back to a server with the old ID list can reject new findings.

## Sliding sessions (#714)

Before the release, remove `ADMIN_SESSION_SECONDS` from the API's variables if it still holds the old 43200: it now means
idle time, so it would allow 12 idle hours. The optional cookie transport has a separate [release check](../deployment/web-session-cookie.md).
Enable `WEB_SESSION_COOKIE` on the API before deploying the cookie-enabled web build. Verify the exact allowed origin and
that the proxy preserves both rotation cookies and expiry headers. Validate idle expiry, two tabs, a fresh browser launch,
logout retry and native bearer compatibility. Roll back the web build first. Activation requires separate environment evidence.
Everyone signs in once more after the release. Release the API and the web app together: an older web page does not renew
its session and is signed out one idle window after signing in.

## Regional access and directory reads

Run [the regional assignment tests](../../backend/tests_docstore/test_regional_managers.py) before enabling accounts. Retain the billing hold check, the startup photo option and the cover lookup index. Keep provisioning disabled until the standalone client is available. Revoke active grants before rolling back role support.

## Mixed-version image rollout (#609)

Deploy the [API](../../backend/routes/submissions.py) before enabling newly built clients so every serving instance can revalidate a recon photo. Test both a legacy inline read and an opted-in read with synthetic media. Restore the previous app and Worker independently if needed. An older API ignores the new parameter. Refresh a page that still holds new links after an API rollback. No grant rotation or image migration is required. The [Worker tests](../../infrastructure/cloudflare/worker.test.mjs) use a simulated origin and do not establish deployment status.

## Styles shipped in the page shell (#1003)

`mobile/public/index.html` is copied into the web export as it is, and the static Worker serves it for application navigation. Its
`web-polish` styles, which include the keyboard focus ring, therefore reach users with the next web deploy and need no
backend release, variable or migration. `mobile/__tests__/pwa.test.tsx` checks the ring and keeps the file under 10 000
bytes. To roll back, redeploy the previous web build.

The same stylesheet prevents text selection, image dragging and iOS callouts on the Give Cover bubble area and make rows (#1341). The selectors rely on the web render of `pick-area` and `make-row-*`. If those identifiers change, update the selectors and check a long press in the installed app and Safari.

## Content-hashed public media (#1109)

`mobile/public/media/` holds the shared page's introduction video, captions and poster. Each name ends in the first
eight hex characters of the file's SHA-256 (for example `tradeapp-intro.4c71da0f.mp4`), and the [Cloudflare publisher](../../infrastructure/cloudflare/web/publish.mjs) sets
`Cache-Control: public, max-age=31536000, immutable` for `/media/` names of exactly that shape (mp4, vtt, jpg). A browser
therefore keeps them for a year without revalidating. To replace a file, add it under its new hash name, point
`IntroVideo.tsx` at it and remove the old one in the same web deploy; `mobile/__tests__/pwa.test.tsx` fails if a name
does not match its content or the route. The service worker does not intercept `/media/`. No backend release, variable
or migration is involved. Rolling back the web build restores the previous names and files together; a browser that
cached a removed name simply never asks for it again.

## Role and audit rollout

Keep `DB_SCHEMA_MODE=manage` on an existing deployment until a separate owner job and a verification job using the actual restricted login have both succeeded. Follow the [role cutover procedure](database-architecture.md#separating-schema-ownership-from-runtime-access) before switching the service to `runtime`. Commission signing separately from [independent evidence storage](audit-and-logging.md#signing-an-existing-trail-and-retaining-evidence). For development only, install the five audit settings together after the [R2 commissioning checks](audit-and-logging.md#daily-fingerprints-in-development-641). Confirm publication and independent read-back before recording success. Remove the entire group to disable automatic transfer. Rolling back the application must preserve the keys required to verify signed history.

## Notification layer release (#866, stage 1)

- **Off by default.** `NOTIFICATIONS_ENABLED` is false. No existing sender has moved, so no dealer message changes. Only an admin's test message can be sent, and only after settings are installed and checked.
- **No migration.** The two new tables are created at start-up. The new B-trees are built concurrently in the background.
- **Hosting.** Email through the owner's mail server needs outbound SMTP. Railway's docs (14 December 2026) allow it on the Pro plan and above, after a redeploy. "Check connection" proves the route.
- **Rollback.** An older build has no `notify.v1` sender, so it would retry any queued test message as a failure until it is dead. Pause dispatch, or let pending test messages finish, before rolling back. Delivery rows and sealed settings are left untouched and are read again by the next build.

## Operations console rollout (#1043)

For installations with a dedicated Operations database, install the acknowledgement index there before enabling paged incident reads. Use the Operations migration role. Leave the business database untouched. A new store gets the index from [operations_schema.sql](../../backend/operations_schema.sql). For an existing version 5 store, reapply that script during a quiet period, or run the following standalone statement outside a transaction to keep writes available during the build.

```sql
CREATE INDEX CONCURRENTLY IF NOT EXISTS ops_actions_ack
    ON ops.actions (incident_id, id DESC) WHERE action = 'acknowledge';
```

Confirm `indisvalid` in `pg_index` for `'ops.ops_actions_ack'::regclass` and check the query plan on representative data. This additive index leaves the schema version at 5. It can remain during an application rollback. A deployment without a dedicated store skips this step.

Deploy the API before the UI. Check that an administrator can request a five-minute enriched snapshot, a dealer cannot, and the Worker panel says it is disconnected without server settings. The new UI recognises a legacy snapshot by the absence of `controls.can_acknowledge` and uses the standalone topology reads. No additional service or background schedule is required.

If analytics are enabled later, compare one completed 15-minute UTC window for the configured script with its provider totals. Check SAST labels, no-data handling and that closing the panel stops its requests. For a provider-specific rollback, remove the analytics token and restart only the backend. For a full rollback, restore the UI then the API. Restarting drops the local comparison windows. Do not change the edge routing, MFA exception or billing as part of this release.

## Regional managers open cars, view only (#1054)

[server.py](../../backend/server.py) loads one more router, [regional_cars.py](../../backend/routes/regional_cars.py). There is no migration, setting, secret or new package. Deploy the API before the web app: the web app's **View the cars** button needs the two new reads. Going back to the previous release removes the button and the reads; nothing is stored apart from audit entries.
## NOC wall rollout (#1050)

Deploy the compatible [API read options](api-architecture.md#operations-wall-read-contracts-1050) before releasing the console. Build web and both device bundles with the [Metro asset list](../../mobile/metro.config.js). The [wall](../../mobile/src/features/operations/wall/WallSurface.tsx) includes the existing logo and a local Schibsted Grotesk font with its [licence](../../mobile/assets/fonts/OFL-SchibstedGrotesk.txt). Native builds use the bundled Expo DOM view. No external font host, migration, new provider or new environment setting is required.

In an admin session check wide and narrow layouts, open a service and an incident, then exit to Operations. Confirm a hidden or paused wall stops recurring reads. In manual mode check that opening the wall leaves detailed database diagnostics idle until requested. Test unavailable shared history and unconfigured Worker analytics separately. Roll back the console first if necessary. The API continues to serve callers without the new flags. Release verification on real devices and hosted infrastructure is separate from local bundle checks.

## Days in the live feed (#1063)

No setting or migration. On the first start, the existing `list_until` backfill rewrites each car once under rule `r3`. Lists are right before it finishes. Check its log line once.

**Release the server first, on every instance.** Check that `GET /api/app-config` shows `features.feed_days: true` and that no older instance still answers. Then release the app. An app released early is safe: it hides the choice and says 14 days until the server reports the feature, and it asks again before it sends another number. A request that still reaches an older instance while the two swap is saved with 14 days, so let the old one stop first.

**Rolling back the app alone is safe.** An older app sends no number. New cars get 14 days, and cars already loaded keep their own.

**Don't roll the server back past this change while open cars have another number.** An older server would close a 21-day car early and keep a 7-day car open. Count them first, read only, in the `submissions` collection: `feed_days` is set and not 14, `deal.done` is empty and `retracted` is not true.

- None: an older server is safe. Roll the app back with it, or leave it: the choice hides itself.
- Some: fix forward, or deploy a release that keeps the server part of #1063. If neither works, keep the API stopped until one does.

The number stays on the car while an older server runs, unless the car is edited and re-submitted there: the new version of the car then gets 14. When this release returns, each car follows its own days again at once, including one the older server put back in the feed.
## Security NOC release (#1053)

Release the administrator API route before the matching web and native clients. Confirm that a signed-out read of both wall modes returns 401. Check application events with an authorised test administrator and confirm that the optional zone feed remains visibly disconnected when the three sample settings are empty. The sample environment file contains names only. Keep all credentials in the API host's secret store.

Follow the [separate activation checks](../modules/security-noc.md) for hostname coverage, permissions, query windows and hosted comparison. An interrupted local or zone read logs a fixed diagnostic without the provider response or query arguments. Roll back clients first if the route must be removed. Disconnecting only the zone connection leaves the Worker performance feed intact.

### Production launch checklist — switch back to zone analytics (#1155)

- [ ] Set the commercial API stage to `production`. Do not copy the development script selection or `TRADEAPP_DEV_SIGNALS` binding. Preserve the separate Operations Worker configuration for the intended environment.
- [ ] Under #1055, confirm that normal traffic actually reaches the approved production hostname through the intended Cloudflare zone. Obtain separate approval for any routing or DNS change.
- [ ] Under #1056, configure `OPS_CF_ZONE_ID`, `OPS_CF_SECURITY_HOST` and `OPS_CF_SECURITY_TOKEN` together on the API. Verify read-only permissions and plan coverage.
- [ ] Under #1057, compare the same hostname and completed minutes with Cloudflare. Check traffic, firewall and crawler panels, then confirm replay and fresh reads. A quiet sample is inconclusive. Confirm that the test Worker cards are absent.
- [ ] If activation fails, leave the gap visible and investigate the domain configuration. Never change production to development to recover a missing feed.
- [ ] Apply the #360 cache policy to production. Since #1265 the policy lives in the static web Worker ([publisher](../../infrastructure/cloudflare/web/publish.mjs) and [origin](../../infrastructure/cloudflare/web/origin.mjs)), not the gateway, which caches nothing and keeps `/api/*` at `no-store`. Hashed `/_expo/static/*` files get `public, max-age=31536000, immutable`; HTML and `sw.js` get `no-cache`. On the production host, check that a second request for a hashed file is an edge `HIT`, that a new release reaches a returning browser at once, and that no response with Set-Cookie, an error or a redirect is cached. If production serves from a custom domain, a zone Cache Rule may replace the Worker's own Cache API copy. Decide that at launch, and keep the same three-way policy whichever is chosen.

The development counter rollout is independent of the app PR. See the [Worker release notes](../../infrastructure/cloudflare/README.md) for binding checks and rollback. Release the administrator API before clients. A missing Worker dataset must leave sign-in, local security evidence and the existing zone path intact.

## Vehicle page pill wording (#1097)

The desktop vehicle page's green status pill reads "Open for covers" (it read "Live in feed") while the car can take covers. The rule behind it is unchanged. [check_vehicle_detail_mockup.py](../../scripts/check_vehicle_detail_mockup.py) now looks for the new words when it checks the header layout. It also checks that the explanations of trade and retail open in full with nothing drawn over them at seven widths (#1493). Nothing changes in the release steps.

## Shared links release (#1092)

Sharing needs no new setting. Links use the same public address as scan links (`routes/scan_links.base_url`). Its TTL index is registered in the process on first use, with no database work. The `share_links` table is new: a server in `DB_SCHEMA_MODE=manage` creates it at start-up, but a restricted (`runtime`) server cannot, so the owner job must run first (see Schema changes below). Development was missed: its first deploy of #1096 stopped at the pre-deploy check until the owner job ran on 15 December 2026 (#1103).

Release order: the server first, then the web app. An older app shows no Share button, so a server without the web change does nothing new. Rolling back the server ends every link at once: the web page then shows "This link has expired". No data needs moving either way.

Opening the car in the installed app from a link needs the app's associated domains (Apple team ID and the Android signing certificate). That is a later step; until then a link opens the web page on every device.

## TransUnion guide month release (#1593)

No owner job, new table or new credential. `TU_NEXT_GUIDE_FROM_DAY` can stay unset: it defaults to 20. The server and the
app may be released in either order: an app without the change ignores the new fields, and an admin's app with it shows no
guide in use until the server sends one.

After the release, open the admin Overview: it names the TransUnion guide in use. Between the 20th and the end of a month
the first paid lookup after the release tries the next month's guide, so the line may move on after that lookup. Cars
already loaded keep their figures; nothing is looked up again by the release.
To go back to the calendar month's guide without a new release, set `TU_NEXT_GUIDE_FROM_DAY` to 32. A guide already found
stays in use until its own month has passed.

## Schema changes and the owner job (#1103)

The Cape Town release operator must run `python -m scripts.database_roles check` in every candidate backend image with the restricted development login (`DB_SCHEMA_MODE=runtime`) before replacing a service. The [numbered release commands](../modules/aws-development.md#numbered-commands-for-an-aws-release) specify image, target and role verification. The runtime cannot create tables or indexes. If the check fails, keep the current release and investigate. A green CI database cannot establish the actual grants or schema of development. Keep the Railway pre-deploy check enabled for disaster recovery. It does not run for AWS releases.

**The shape.** From `backend`, run `python -m scripts.database_roles shape` to list the business tables and indexes and the independent Operations entry `operations:backup-v<version>:<hash>`. The `shape-hash` command and the top-level `shape` field in each restricted check give the same deployment fingerprint. The business database keeps its own migration record.

Increment `BACKUP_SCHEMA_VERSION` in `scripts/database_roles.py` whenever `backup_schema.sql` changes, even for a comment. A version bump lets the gate recognise a new script without weakening the index rule. Keep the SQL safe to repeat on an existing installation and preserve the journal.

**A changed index gets a new name.** The owner job never drops or rebuilds an index. A rebuild would race other jobs and the app's own index builds, and an older build rolled back to would lose its index, or a uniqueness rule, without warning. So a changed definition is additive: give it a new name, release it, and remove the old index in a later PR once no build in use needs it. The `schema-migration` check fails any PR that changes a definition under the same name, whatever its body says.

**Before merging a PR that adds or changes a table or an index:**

1. The `schema-migration` check runs `shape` on the PR head and on its base and lists the difference. Nothing listed means nothing to do. The check fails closed. If the head can't produce its shape, it fails. If the base has shape support but can't run it, it fails. Only a base from before #1103, with no shape support at all, is skipped as the one-time bootstrap.
2. Use the PR head in development. Prepare each store listed in the difference. Keep owner credentials out of the API, repository and logs. Use `sslmode=verify-full` on hosted connections.
   - For business changes, set the owner `DATABASE_URL`, `DB_NAME`, `AUDIT_APP_ROLE`, `DB_SCHEMA_MODE=manage`, `GIT_COMMIT` and `APP_ENV`. From `backend`, run `python -m scripts.database_roles prepare`.
   - For an Operations backup entry, set `OPS_DATABASE_URL` to the independent Operations owner connection. From `backend`, run `python -m scripts.database_roles prepare --backup`. See the [Backup NOC runbook](../modules/backup-noc.md) for prerequisites and grants.
3. Switch each affected connection to its restricted login. Run `python -m scripts.database_roles check` with `DB_SCHEMA_MODE=runtime` for business changes and `python -m scripts.database_roles check --backup` with the restricted `OPS_DATABASE_URL` for backup changes. If both stores changed, both checks must pass. Keep each complete JSON line including `shape` for review.
4. Confirm each reported `shape` matches `python -m scripts.database_roles shape-hash` and CI. Put `Owner job: done in development for shape <fingerprint>` alone in the PR body's "## Database migration" section. Only that exact line passes. Repeat the affected jobs and renew the declaration if the deployment fingerprint changes.
5. The reviewer confirms the declaration against the `check` output. Merge. The deploy's pre-deploy check passes.

**A declaration, not evidence.** CI holds no database credentials, so the `schema-migration` check can only confirm that the author declared the owner job for this exact shape. It cannot prove the job ran. The reviewer reads the restricted output for each affected store before merge. Railway repeats the business check before deployment. The separate Operations check requires the explicit `--backup` step above. Trusted, machine-checked evidence, such as a protected verification job with read-only access, is a later step. Until then this check is declaration-only. The owner adds `schema-migration` to the "Protect main" required checks after this change merges, and confirms that a PR cannot merge while it fails.

### Adding the light copy (#1459)

This change adds one generated column, `submissions.light`, with 19 indexes and statistics. Nothing is renamed, moved or removed.

1. Choose a quiet moment. Adding the column rewrites the cars table, and nobody can read or save a car while it runs. It took 5 seconds for 2,000 synthetic cars of 63 KB. The indexes are built afterwards without blocking anyone.
2. Run the owner job. If it stops with "The light copy could not be added", another session held the table. Nothing was recorded. Run it again.
3. Run the restricted check, then merge.

The running release ignores the new column and PostgreSQL keeps it filled, so the owner job can run before the release. Rolling the code back needs no database step. The indexes on `doc` stay for that older code. A later pull request removes them.

### Adding the index of open cars (#1444)

This change adds one index on the light copy of `submissions`: `submissions__l_open`, the cars that are still open. It is built without blocking anyone, so any moment will do. Run the owner job, run the restricted check, then merge. The running release ignores it, and rolling the code back needs no database step.

**Owner job results.**

For the development business schema, set `APP_STAGE=development` on both steps. The stage takes precedence over `APP_ENV`, which some hosted services set to production for safety checks. When stage is unset the jobs use `APP_ENV`. Confirm that the restricted result contains `backup_objects_checked` alongside the matching shape. This count covers tables and sequences, including retained objects. Missing access stops verification before it can mark the build checked. See [development recovery](../modules/development-recovery.md) for provisioning and recovery checks. The independent Operations job uses its existing checks.

- **One at a time.** `prepare` holds a lock on the schema (`owner_job:<schema>`) from its first change to its record. A second job finds the lock taken and stops before changing anything. Rights on the shared `docstore_internal` schema are granted under a lock of their own, so a job on another schema of the same database waits its turn (#1495).
- **Complete means checked.** `prepare` is complete only when every required object is in the catalogue, valid, and built as the code says.
  - If another build holds the query-index lock, or a build fails, the missing indexes are left out of the record. The record says `incomplete` and lists them, and the job exits with an error naming them, so it is run again.
  - Query indexes and statistics objects are compared with the code. Postgres builds each expected definition on an empty copy of its table, inside a transaction that is rolled back, then compares the two as it wrote them. One built differently under the same name is treated like a missing one, and left in place for a person to fix.
  - Unique indexes are compared by key and filter, in both modes. One built differently fails the job, naming it, before anything is recorded.
- This also holds for the first record, so an old definition already in the database is never recorded as prepared.

**The record.** `prepare` writes to the `migrations` table one current row, `owner_job`: the shape prepared so far, this build's fingerprint, the commit, environment, time, result and any missing items. The shape keeps what earlier jobs prepared, because nothing drops it. It also writes one small history row per run. `check` (restricted login) treats query indexes as required: any missing or invalid one stops the deploy. It then compares the build's shape with the record, and anything missing stops the deploy, naming the items and the last owner job's commit, environment, time and result. Only after all of that passes does `check` add its verification time and commit to the row. Owner preparation and runtime verification are separate fields. The record sits in a table the runtime login can write, so it is operational metadata, not tamper-proof evidence. The catalogue checks are what stop a bad deploy, and values read back from the record are validated before they are printed. A database prepared before #1103 has no record. The catalogue checks still apply, and the next owner job writes one.

**Messages.** The pre-deploy log prints a missing-migration reason in full, because it names only tables, indexes and validated record values. Every other failure still prints only its type, because connection errors can contain credentials.

**Rollback.** Redeploying an older build needs no owner job. Nothing it used has been dropped or redefined, because changed definitions get new names, and the record still lists its items. An old index is removed only by a later PR, after no build in use needs it.

**Cost.** One small row per owner job and an update per deploy check. The definition comparison runs only in the owner job: one statement per table builds its empty copy and expected definitions, all in one rolled-back transaction, and each side is read once. The job's time is set by round trips, because it may run far from the database. Measured on 15 Dec from South Africa to the EU development database (250 to 680 ms a round trip): one definition and its table at a time took 232 seconds; batched like this, 10 seconds. The unique-index step still takes about two minutes from there (a few round trips per index), and well under that when run near the database. At start-up in manage mode (local and CI), each unique index costs one more catalogue read. The CI check installs the backend packages and reads the code: no database, about a minute.

## Dealer application rollout (#968)

Deploy the API supporting draft commands before exposing the new registration link. Confirm the web site key, server secret and accepted hosts match the target environment. In staging, start a draft, resume it, submit with a fresh check and confirm one queue entry. The [module release gates](../modules/dealer-onboarding.md) remain open. If rollback is required, remove the entry point first and preserve the draft and retention handlers while existing drafts expire. A frontend rollback alone leaves direct links reachable.

Supporting documents (#728) need the R2 settings and FIELD_ENCRYPTION_KEY already used for media; without R2 the wizard's step stays informational. The CORS list now allows `X-Draft-Token`. No migration: the file lists are JSON fields on existing rows. Rolling back leaves sealed files in R2 that the older code never reads; the next release's retention job removes unnamed ones.

Needs information and the applicant emails (#724, #727): no migration (JSON fields on `access_requests`). The CORS list now also allows `X-Reply-Token`. Receipts, question emails and resume links go out only when notification email is ready and `APP_BASE_URL` is https; the web app must serve `/application-reply` and keep the URL fragment on `/onboarding`. `ONBOARDING_EMAIL_VERIFICATION` stays unset (off) until the owner asks; switch it on only with email working, and test a code end to end first.

## Postmark email rollout (#1127)

No migration: the email provider choice and the sealed server token are fields in the existing `notification_settings` row. A row without a stored choice keeps the mail server when one was already installed in the cockpit or set completely in Railway, so an upgrade never moves email to Postmark on its own; otherwise it reads as Postmark. The first settings change records the choice.

Steps: deploy the API, then in Cockpit, Notifications install the Postmark server token with "Check connection and save" (it reads the Postmark server and proves only the token), send a test email through Postmark (the only proof of the sender domain and stream), then switch to Postmark with "Use for email" if the mail server was in use, and switch email on. `NOTIFICATIONS_ENABLED` stays false until producers move over, so only test messages are sent. The `POSTMARK_*` Railway variables in [`.env.example`](../../backend/.env.example) are optional and used only when an admin switches to them.

Scope: every email uses the provider chosen in the cockpit: queued messages through `notify.v1`, and emails sent at once (outbox email, password resets, support and other producers) through `send_email_now` (#1297). Resend is removed.

Pausing and draining: switching email off holds optional messages only; required ones (today the cockpit test) still go. To stop every send, use "Pause all sending" (`dispatch_paused`). Test messages queued by an older build carry the old pin format (without the provider name) and are skipped as `settings_changed` after the deploy; send a new test.

Rollback: an older build has no Postmark adapter and sends email through the mail server regardless of the stored choice, which cannot connect on Railway below Pro. Pause all sending (or switch email off) before rolling back, and expect Postmark-pinned tests to be skipped.

## Focus ring on framed fields (#1132)

The keyboard focus ring (a white ring with a black edge) is set once for every screen in `mobile/public/index.html`. A text input that draws its own border carries the ring itself. Many fields are a bordered frame with a bare input inside, plus an icon, an eye button or an "R". For those, a focus listener installed once from the root layout (`src/utils/focusFrame.ts`) tags the frame `data-input-frame`: the input's direct parent, when the input has no border, the parent has one, and the parent is about the input's height. The same module adds a small style tag (`FRAME_CSS`, as `redesign/fonts.ts` adds its page styles; the policy allows inline styles) that rings the frame and not the input, so no second box shows inside it. The rule is not in index.html, whose loading page is kept under 10 KB (`pwa.test.tsx`), and no field can take focus before the app has loaded. This replaces the price-field-only rule from #940 (`data-money-field`). The page's security policy allows no inline script, so the listener lives in the app bundle. Speed and cost: one listener and a style read on each focus; no network.

## Secrets register rollout (#1163)

No migration and no new setting: the register's details use the existing `operations_settings` table, so the owner job is not needed and the `schema-migration` check lists nothing for it. No feature switch; the screen is admin only.

After a deploy, open Cockpit, System, Secrets register on that environment. Each setting shows whether that server has a value, which is a quick check of a new environment's variables against the catalogue without printing any of them. Owners and dates start blank until an admin records them. Rolling back the build removes the screen and leaves the stored details in place for the next deploy.

From this change on, a pull request that adds a secret must add its entry to [core/secrets_register.py](../../backend/core/secrets_register.py); the backend check fails otherwise. When a value is rotated on a host, record the new date on the screen: the server cannot see that a Railway variable changed.

## Cloudflare development web origin (#1174)

Development switched on 16 December 2026 (SAST). [GitHub Actions run 2843](https://github.com/seantunley/tradeapp/actions/runs/49668328073) published 188 assets from `d95678e` to the private web Worker. Gateway v14 sends all development web traffic through WEB_DEV and preserves v13 API routing and decision counts. [Gateway release and fallback](../../infrastructure/cloudflare/README.md#development-web-switch-16-december-2026) records the exact release boundary. The gateway and static origin are separate Workers. Deploying the origin does not switch traffic. The existing development URL stays the authority for sessions, passkeys and the Turnstile widget. No production routing, DNS or database change is part of this release.

```mermaid
flowchart LR
  G[GitHub main] --> C[CI mobile export and checks]
  C --> A[One-day web artifact]
  A --> D[Protected development publish job]
  D --> S[tradeapp-web-dev static origin]
  T[Installed PWA] --> W[tradeapp-test gateway]
  W -->|API| R[Railway]
  W -->|WEB_DEV bound| S
  D -->|Successful publication| B[Independent AWS archive]
```

The original address rendered sign-in and /why. The API reported alive and ready. A temporary service binding verified 19 asset, header, error and video range checks and was removed. Real-device sign-in, passkeys, scanner, offline updates, rollback rehearsal and regional timings remain open under #1174.

The [owner decision on 16 December 2026](https://github.com/seantunley/tradeapp/pull/1213) retired the development Vercel fallback immediately and superseded the proposed seven-day retention in #1174. Keep WEB_DEV attached. Earlier gateways without this binding can still select the legacy origin. This decision covers development only.

### Build and publish

[CI](../../.github/workflows/ci.yml) uses the web export already produced in the mobile job. It validates the [dist directory](../../infrastructure/cloudflare/web/validate.mjs) and checks the public API address and Turnstile site key in the actual JS before retaining a deployable build. The development URL defaults to `https://tradeapp-test.infrastructure-040.workers.dev`. Only trusted main pushes or manual main runs with `CLOUDFLARE_WEB_DEV_ENABLED=true` upload `tradeapp-web-${{ github.sha }}`. It contains the public contents of `mobile/dist` for **one day**, with no source checkout, server environment or deployment token. Never promote this development bundle to production. PR builds receive no deployment credentials and publish nothing.

[web-release.yml](../../.github/workflows/web-release.yml) takes the artifact from the commit's green CI run and publishes it with the [direct upload client](../../infrastructure/cloudflare/web/publish.mjs), once the API of the same commit is live ([The order of a release](#the-order-of-a-release-1542)). The [configuration register](configuration-register.md#development-web-deployment-1174) covers the protected environment and required variables. A fingerprint of the mobile tree, web publisher, workflow and public settings avoids a release for unchanged inputs. Running [web-release.yml](../../.github/workflows/web-release.yml) by hand on main forces a release. It needs a green CI run for that commit less than a day old; otherwise dispatch `ci.yml` on main first. A failed comparison must never authorize a stale release. The publisher checks the current main SHA immediately before attaching a completed asset session. The repository is private (owner, 17 Dec 2026, #1279), so it reads that SHA with the job's own `GITHUB_TOKEN` (the job has `contents: read`), passed to git through its environment config and never on a command line. An anonymous read fails. A failed publish leaves the earlier web app in place and no longer stops the API release. Uploads use SHA-256-derived file IDs and send only the buckets requested by Cloudflare. A failure before the script PUT leaves the current version intact. Check Cloudflare deployment history before retrying an ambiguous PUT timeout.

### The order of a release (#1542)

The API goes first and the web app follows, so a new screen never asks for an endpoint that isn't there yet. Until 25 December 2026 the web app went first: CI published it, and Railway starts the API only after CI has finished. On that day a phone got 404 from a new endpoint for about two minutes.

1. CI passes on `main`. Its web export is kept as an artifact and nothing is published.
2. Railway releases the API and marks the commit `success` under `tradeapp-dev - tradeapp-api`. It gives the same mark when the commit changes nothing the API uses ("No deployment needed"), within seconds and before CI has finished.
3. The mark starts [web-release.yml](../../.github/workflows/web-release.yml), which waits for the commit's CI run to finish, at most 20 minutes, then publishes the web app and archives it. After an API release CI is already done, so it waits only for a commit that changes the app or the documents alone. Without that wait such a commit was never published (#1573). The commit's newest CI run decides: if it failed, was cancelled or doesn't finish in time, nothing is published, even when an older run of the same commit is green. `test_web_release.py` runs the step for each case.

The publishing can't start before the mark and wait for it. Railway holds the API until every workflow run on the commit has finished, so each would wait for the other. After the mark Railway has decided, so waiting for CI is safe.

- **The API release fails or never finishes:** there is no `success` mark, so the web app stays on the version that matches the running API. The failed mark shows on the commit. Fix the release, or run the workflow by hand to publish anyway.
- **Railway shows the release as skipped:** a workflow run on that commit failed, even one that has nothing to do with the code, such as a scheduled one (#1598, 28 December 2026). When the code's own checks passed, release the same commit with `railway redeploy --service tradeapp-api --environment development --commit <sha>`; the web app follows.
- **A newer commit reached `main`:** the older commit's mark is ignored and the newer one brings its own.
- **The API restarts later for a changed setting:** Railway marks the commit again. The same web app is not published twice, and after a day, when the artifact is gone, the run says there is nothing to publish.
- **The Railway project or service is renamed:** the mark's name changes with it. Update the condition in the workflow, or the web app is no longer published.

The workflow is called `CI`, like `ci.yml`, because the AWS sign-in of the archive trusts only that name ([identity.yaml](../../infrastructure/web-recovery/identity.yaml)). Its runs are titled "Web release". Railway's other marks start runs too; those are skipped and cost no minutes.

### Activate and verify

1. Provision the protected environment and variables, merge after independent review and owner clearance, then verify the main export and deployment in GitHub. Test the candidate asset origin separately. Keep its direct public URL disabled and exercise the private service binding. The public API remains on the existing gateway.
2. Verify the active gateway against the reviewed [gateway change](../../infrastructure/cloudflare/worker.mjs). Preserve telemetry, origin settings, API rate limits, secrets, routes and any intervening deployed changes. **Do not publish a stale gateway snapshot.** Run the [limiter preflight](../../infrastructure/cloudflare/README.md) and record previous gateway and web version IDs.
3. Add a **service binding** named `WEB_DEV` on the development gateway pointing to `tradeapp-web-dev` with the reviewed gateway code. Check the same hostname, login and passkeys, deep links, scanner WASM, media seeking, offline, updates and rollback on real phones. Compare uncached load and warm navigation from Cape Town and Johannesburg. Confirm API traffic still reaches Railway and the gateway still records signals.
4. Verify the matching S3 archive by commit and digest. Test the restored export on an isolated origin before any approved switch.

### Binding and header checks before switching testers

The [publisher](../../infrastructure/cloudflare/web/publish.mjs) emits the asset rules and embeds the same policy in the uploaded [Worker module](../../infrastructure/cloudflare/web/origin.mjs). A script response sets CSP, frame, MIME sniffing, referrer, permissions and index controls independently of Cloudflare's static header processing. The existing public-page indexing exceptions apply only to successful responses. Verify both paths, including an installed phone's deep link.

```sh
base=https://tradeapp-test.infrastructure-040.workers.dev
curl -fsSI "$base/"
curl -fsSI "$base/login"
curl -fsSI "$base/sw.js"
curl -fsSI "$base/manifest.webmanifest"
curl -fsSI "$base/zxing_reader.wasm"
```

Check that both HTML responses include all six controls and revalidate. Fetch the exact hashed entry JS referenced by that release's HTML through WEB_DEV. Verify a 200 and JavaScript MIME with immutable caching, service worker revalidation, manifest MIME and application/wasm for the scanner. Compare body hashes with the exported files. A 200 HTML fallback is a failure. Confirm a missing JS path returns 404. The script can serve files from ASSETS directly when the service binding invokes it first.

The trial introduction MP4 measured 6,337,976 bytes. Check Safari playback and late seeks, 206 and 416 responses, and Workers CPU and memory for concurrent seeks before activation. Range delivery streams chunks and cancels the source at the requested end. Late seeks can still read and discard a prefix. For unchanged inputs confirm the deployed tag in the scripts list and the skip message after a backend-only merge. The account's list response included a tags array on 16 December. The new origin's tag round-trip still needs live verification.

### Rollback and cost

Disable further publication with the repository switch. Use a previous verified Cloudflare static Worker version when available. At v1 there is no previous version. Restore the matching [S3 archive](../modules/web-recovery.md) to an isolated origin, verify the commit and assets, and obtain approval before switching traffic. For a gateway or binding failure use a compatible gateway version with WEB_DEV intact. Verify login, service worker refresh, counters and API health. A broken binding returns 502.

The export runs once in the GitHub mobile job. Uploading the result uses no Workers Builds minutes. Active staging adds a short-lived artifact and a publish job. Script executions, including navigation and video ranges, count against Workers usage. Static files are served by the asset store. No supplier is called by the export.

## Development frontend recovery (#1176)

The development publisher sets its output only after Cloudflare accepts a release. The archive job in [web-release.yml](../../.github/workflows/web-release.yml) then downloads that exact candidate and verifies the S3 copy before rotation. The archive checks the current main ref before writing to S3. An archive failure posts an Actions warning; the API is already live by then. Retry only the current tip, or run [web-release.yml](../../.github/workflows/web-release.yml) by hand on main to publish again. The [independent recovery workflow](../modules/web-recovery.md) never edits DNS or the primary deployment.

For split web releases (#1401), check the archive receipt against the published commit and run the independent verification on that digest. During a recovery drill, confirm that the shared startup scripts pass their byte checks and open a vehicle detail route to exercise the renamed dynamic chunk. The recovery copy uses portable route filenames. The primary export stays unchanged.

## Recovery rollout order (#1158)

Publish the recovery image by reviewed digest and keep both schedules disabled. Prove a copy and an independent restore, then verify an older point without moving the pointer. Connect the Operations reader before enabling media fallback. Provision a restricted second service on the approved release and exercise the test Worker without a DNS change. On rollback, disable routing first, then media fallback and schedules. Retain encrypted data and the matching keys for the approved window. None of these steps belongs in the ordinary API pre-deploy command.

See [development recovery](../modules/development-recovery.md) for configuration, verification and rollback.

## Development Backup NOC rollout · #1168

Apply the standalone owner migration to the independent store and verify restricted grants first. Review the recovery worker, scoped log reader, optional account billing and separately scoped rehearsal launcher before activation. The dashboard defaults to off. Revert by disabling BACKUP_NOC and restarting the API. Keep the journal, retained objects and key history intact. The migration is not a business database shape change.

[Backup NOC implementation and activation](../modules/backup-noc.md) covers this change against the #1164 base. This is source evidence for the development PR only.

## Backup NOC release receipts (#1176)

Apply the web archive and identity stacks, attach WebReportsPolicy only to the dedicated reader and configure `BACKUP_WEB_BUCKET`. Deploy the collector after the Backup NOC dependencies. Verify the matching release and test digest under Frontend recovery. Remove the optional bucket mapping and grant to stop these reads without deleting evidence.

Archive failures don't block CI, which no longer holds the archive job. Check the archive job summary and the S3 receipt together, since a credentials failure may leave a previous successful receipt in place.

## Development billing backup rollout (#1227)

1. Release the reviewed backup map before the billing integration. Leave `BACKUP_BILLING_OFFSITE` off for a new installation. The [collector](../../backend/core/backup_billing.py) accepts the switch only when `APP_STAGE=development`. This release needs no database migration.
2. Provision the [Cape Town archive stack](../../infrastructure/billing-recovery/stack.py) with the verifier schedule disabled. Supply reviewed `PostgresDigest` and `RedisDigest` values for Linux amd64. Review the embedded wheel hashes. On upgrades, roll out support for unavailable test receipts to the collector first. Update the Railway capture script and verify a fresh UTC export against the new verifier. Configure the private Railway billing trial exporter with source references, the public wrapping key and a create-only deposit credential. Keep source credentials and archive access out of the dashboard. Run one export and one isolated verification. Check PostgreSQL and Redis independently before scheduling daily exports at 02:20 SAST and checks at 02:50 SAST.
3. Pass the recovery stack bucket and log group to the [identity stack](../../infrastructure/web-recovery/identity.yaml). Confirm `WebReportsPolicy` remains the reader's attached grant and permissions boundary. The two additional readable objects are `state/billing-offsite.json` and `state/redis-offsite.json`. Verify the reader still cannot fetch an archive. Set `BACKUP_BILLING_OFFSITE=enabled` on the development API and deploy the reviewed revision. The [configuration register](configuration-register.md) separates the job credentials from this switch.
4. After the next 15-minute collection cycle, check both routes in the Backup NOC. Match each capture to its own successful restore in Backup Logs. Confirm the point time is unchanged by a repeat test, native inventory is separate and native retry is unavailable. A missing receipt or failed restore needs investigation even if a Railway snapshot exists.

To revert the dashboard, unset the switch and redeploy the development API. Wait for fresh native inventory before assessing the Railway routes. This leaves both scheduled jobs running. Preserve the encrypted objects and their wrapping key. The [billing recovery runbook](../modules/backup-noc.md) covers failed checks, schedule suspension and manual recovery.

## Development cache release check (#1196)

The [web publisher](../../infrastructure/cloudflare/web/publish.mjs) reserves header rules for the shell, scripts, manifest and versioned media. Remaining rules go to the largest fingerprinted assets first: fonts, images, MP4 and WAV sounds (#1267). Each file type has its own MIME type, and WAV is sent as `audio/wav`. Inspect the generated rules before publishing. From the public host, check that a conditional navigation can return a bodyless 304 with the original policy, and that a changed release returns fresh HTML. An export only updates the web service. Review the gateway diff and bindings separately before releasing the private photo policy. A browser must still contact the API for each access decision.

## Web chunk continuity (#1201, #1202, #1284)

A page may load a second JavaScript file after a web release has replaced the first one. The [publisher](../../infrastructure/cloudflare/web/publish.mjs) includes earlier exports' exact hashed JavaScript and CSS paths when the corresponding bytes remain available. Each path in the public chunk index carries the time it was first published (`since`). A path stays in the index for 14 days (`KEEP_MS`), across any number of releases, and is dropped after that. An index written before #1284 has no times, so its paths count from the first publish that reads it. A first release seeds the index. Missing old bytes are removed and the upload session is retried once. Unknown file paths still return 404.

Until #1284 the index held only the current export, so each release kept exactly one earlier generation. On 16 December about ten releases went out, and a tab opened before the previous release failed to load its next screen ("Loading module … failed"). About 60 such crash reports were logged from 15 to 17 December.

If a code file is still missing (a tab older than 14 days, or a failed fetch), the app's [error boundary](../../mobile/src/components/feedback/ErrorBoundary.tsx) recognises the stale-code error, reports it, and reloads the page once onto the current version. A `sessionStorage` marker allows one such reload a minute, so a genuinely broken release shows the error screen instead of looping.

```mermaid
flowchart TD
  W[Last published web module] --> I[Read public chunk index with first-published times]
  I --> K[Keep paths published in the last 14 days]
  K --> M[Combine with current manifest]
  C[Checked current export] --> M
  M --> U[Request upload session]
  U -->|Old bytes unavailable| R[Drop missing old files and retry once]
  U -->|Available| F[Supply new bytes]
  R --> F
  F --> P[Publish with current and kept paths]
```

Verify using three successive builds. Leave a tab on the first build, publish the next two and open a previously unused lazy screen without reloading; it must load. Confirm that the prior shell and source maps are absent. The archive still contains the current export only. Cost: the index in the Worker module grows to the chunk paths of 14 days of releases; the file bytes were already stored, so no extra upload.

## Container rehearsal for a restricted login (#1103)

[Container validation](../../.github/workflows/container.yml) initializes an isolated database in production mode, prepares it using the owner login and runs the deployment prerequisite through an actual restricted login. The test removes one required query index from the disposable schema and requires the pre-deploy check to refuse it. After preparation restores the index, it boots the container as that restricted user and waits for readiness. The development owner-job declaration, independent review and Railway pre-deploy check remain required.

## Ownership re-order check job (#1114)

The API server starts one more tracked background job at start-up, `cartrust_reorder`, beside the report jobs (`routes/cartrust_reorder.start`, called from `server.py`). It is shown in the operations console like the others. Each pass reads the ownership reports whose hold is open and due, and the job sleeps until the earliest is due (in economy mode the database is not read while none is open). It adds no setting beyond `KREDO_AUTO_REORDER_PER_HOUR`, no table and no migration. A restart or a redeploy leaves nothing waiting for the next one: the job's first pass picks up every due hold.

## Configuration recovery gate (#1197)

The Python audit job in [CI](../../.github/workflows/ci.yml) runs the development kit tests and renders the verifier template with Node 22. It needs no provider access. A green check permits review of the artefacts. Activation still requires a private conditional-write rehearsal and isolated replay under the [development recovery procedure](../modules/development-recovery.md).

### Web build: no route list, branded not-found page (#415)

From #415 the web export has no `/_sitemap` page (`mobile/app.json`, expo-router `sitemap: false`), and an unknown address renders `mobile/app/+not-found.tsx` ("Page not found", with Go to Home and Help & support). Vercel's catch-all route to `index.html` is unchanged; the app decides what an unknown path shows.

## Independent development recovery gateway rollout (#1176)

After review, deploy the backend support for the separate recovery credential on the hosted development API (`APP_ENV=production`, `APP_STAGE=development`, `TRADEAPP_ORIGIN_MODE=enforce`), then update the isolated CloudFront site stack with the matching Secrets Manager name and permitted tester IPs. The existing [restore workflow](../modules/web-recovery.md#deployment-and-recovery) checks the CloudFront app-config endpoint before staging. The workflow archives retain their original format and select by archive digest. Confirm user authentication, media and the rollback receipt separately.

## Restart, rollback and kill switches from the console (#96)

The Operations console's Controls view links to this service's deployments and settings on Railway, built from Railway's own `RAILWAY_PROJECT_ID`, `RAILWAY_SERVICE_ID` and `RAILWAY_ENVIRONMENT_ID`. Restarts, rollbacks and scaling still happen on Railway; the API holds no token that could redeploy it. The rollback rules above apply unchanged. Kill switches pulled on the console are read from the database at start-up, so a restart or rollback keeps them. A rollback to a build from before #96 ignores them: release any pulled switch first, or set the matching Railway variable.

## Give cover picker (#1159)

Run the owner preparation and restricted verification for the new `cover_preferences` collection before merging #1159. The native clients include the [Expo Audio dependency](../../mobile/package.json) and [plugin configuration](../../mobile/app.json). Testers need a fresh iOS or Android EAS build with the new runtime fingerprint to receive updates built for that runtime. The browser uses local WAV assets and its own audio player. Deploy the API before the picker.

## Admission refusal code (#1023)

When the server is already handling its limit of requests (`MAX_CONCURRENT_REQUESTS`), a request that waits past `ADMISSION_WAIT` gets a 503 with `Retry-After: 5` and `"code": "NOT_ADMITTED"` ([server](../../backend/server.py)). The code marks a request turned away before any handler ran, so the app may send a photo upload again after the wait. A database timeout in the middle of a request (`_busy`) keeps its 503 with no code, because it may already have stored something. Releases that change admission must keep this difference.

## Release note: no write without the audit hook (#324)

No setting and no migration. The server installs the hook at start-up as before. A maintenance script that opens the database without `governance.run_script` now stops at its first write with `UnauditedWrite` instead of changing data unrecorded; run it through `run_script`. The owner job and `scripts/bench_queries.py` name their opt-out and run as before.

## Verifying response times after rollout (#1302)

Release the API before enabling the expanded client sample so the event validator recognises the new dimensions. Old clients can still request full VIN orders, listing rows and snapshot detail. The web bundle and API have separate opt-in switches. Deploy the reviewed gateway independently and check Server-Timing on one private API response. Confirm the session cookies, cache directives and response body are unchanged. Roll back each component independently if eligibility, rendering or transfer checks fail.

## Deploying independent processes (#1304)

Release compatible API and phone clients before activating queued reads. Drain old processes between local and shared admission modes. Start exactly one scheduler owner and verify its readiness before starting API replicas. The market and notification workers use separate commands. Follow the [capacity guide](../modules/capacity.md) for process counts, fault tests and reverse-order rollback.

### Redis TLS and browser verification (#1320)

Keep the combined public and cache certificate bundle while any process still relies on it. Confirm the API and each worker revision supports `CACHE_CERT_B64` directly before retiring that service’s shell wrapper. A worker can still run an older image even after an API release. Follow the [certificate rollout](../modules/capacity.md#redis-certificate-rollout-1320) one service at a time, then check both queue operation and password sign-in. Restore the combined trust bundle before rolling a service back to a version without per-pool trust.

Since #1441 the Redis client library is `redis` 8.2.1 (Dependabot #1429), and `async-timeout` is no longer installed. The client still talks protocol 2 to the server and keeps the same connection pools, TLS settings and change-event subscription. After deployment, check that a new cover still appears on an open car page without reloading (#1438).

## Cars.co.za worker rollout (#1677)

Stage the compatible clients, API and worker together. Drain all previous workers. Confirm [source rights and data handling](integrations-architecture.md) and follow the [market link procedure](../modules/aws-development.md#carscoza-market-worker-1677). Use [the settings](configuration-register.md) for the Cape Town development deployment. Only the worker receives the restricted token, the shared cost owner setting and the 10-start daily budget. The API and scheduler use the same provider selection. Keep the current Redis namespace. Verify the actor accepts the restricted credential and build 0.1.7.

Check both vehicles in development through a cold tile, the results sheet, an advert tap, and a repeat read. Compare the year, price and match counts to the source. Check for one start per distinct uncached criterion set. Verify that a refusal, depleted budget and disabled Market switch prevent further starts. Observe charges, response times, failures and queue delays before wider rollout. No database migration is required.

To stop paid searches, set the daily run limit to zero on all workers and restart them. Revoke the token for immediate credential withdrawal. Restore the previous reader with `CARSCOZA_PROVIDER=site` only where that reader is approved. Existing cached observations expire normally. No rollout is part of this change.

## Rolling out stored market comparisons (#1306)

Run the owner preparation and restricted check in development for this head before merge. Verify `market_snapshots` and its observation-time index, keep the switch off during mixed deployments, deploy the compatible clients, then follow the [activation and rollback procedure](../modules/capacity.md). The performance fixtures run only on disposable CI services.

## Startup and request performance (#1444)

The web export runs preload-layouts.mjs before checking the scanner asset. Verify that the script URLs in index.html point to the same release as the exported Expo chunks. Deploy or roll back the complete export together.

## Form verifier lifecycle (#1444)

API replicas and the scheduler process initialise the Turnstile connection pool at startup when configured. The read standby skips it. No verification is sent until a form arrives. Shutdown closes the loop’s pool.

## Cloudflare navigation hints (#1444)

At publish time the Cloudflare web origin derives navigation hints exclusively from the new build. It accepts one 32-hex hashed Metro script per listed route, limited to 160 KiB. Older retained chunks, ambiguous names, private paths and dynamic segments cannot supply a hint. A release with no matching file falls back to ordinary router loading.

## Sign-in and session restore (#1444)

Deploy the compatible API before updating clients. Keep both cookie flags coordinated as described in the [transport guide](../deployment/web-session-cookie.md). Verify sign-in, reload, renewal and remote logout in two browsers before rollout.

## Ownership service hours (#1449)

Deploy the calendar-aware API and worker together before checking the Operations editor. The first read uses built-in hours without a settings row. In development, save a closure, confirm a stale edit fails, then restore the previous hours. Check the queue before reverting worker code because older workers may act on pending checks outside service hours. See the [service calendar and checks](../modules/ownership-hours.md).

## Cover page checks (#1444)

The CI serial phase runs both cover page reuse files after the parallel workers on each assigned shard. Concurrent transactions on the same cluster can correctly invalidate the visibility stamp even when the writers use unrelated tables. The tests still run once each.

## Development verification (#1444)

After release, sum hits and divide by reads across completed `Cover page selections` log batches for the same build and period. Each loop reports every 100 eligible candidate selections. Partial batches are lost at restart. The count excludes transactions, unindexed reads and card hydration. Compare with response times under ordinary write traffic before deciding whether to keep reuse. No development hit rate is assumed.

## Helpdesk release (#1472)

Verify the new helpdesk tables and time indexes through the owner job and restricted check on the reviewed shape. Deploy the notification worker and API together before publishing the support client. Provision a dedicated user through a security operator and verify enrolment and receipt of a synthetic alert. Check optional engineering issue access separately. Before rollback disable support accounts and finish pending helpdesk_email rows with a compatible worker. Leave evidence and schema in place. See the [helpdesk reference](../modules/helpdesk.md).

## Releasing the NOC status page (#1468)

Release the API before the web app. This adds no table, index, setting or secret, so there is no owner job. The first check after the release sends one alert for each panel that is already red. Tell the administrators to expect it. To confirm delivery, open the status page and use **Send me a test**.

Browser push reaches a device only where the web push keys are set on the server. Without them the page says that push isn't set up, and email still works. A rollback leaves one unused `noc-alerts` row in `operations_settings`.

### Releasing the https-only gateway (#1503)

Both workers (`tradeapp-test` v18 and `tradeapp-outside-dev` v3) were released on development on 24 December 2026. Every row below was checked there, but for sign-in only that an empty one over https reaches the API (422). Production needs its own release; a GitHub web publish doesn't include the workers. Follow the release guardrails in [the gateway README](../../infrastructure/cloudflare/README.md). Then check both addresses:

| Request | `tradeapp-test` | `tradeapp-outside-dev` |
| --- | --- | --- |
| The page over `http:` | `GET /` gives 308 to https | `GET /api/outside-guest/` gives 308 to https |
| A call over `http:` | `GET /api/auth/me` gives 403 | `GET` and `POST /api/outside-guest/sms` give 403 |
| Over TLS 1.1 | `GET /` gives 403, or the connection is refused | `GET /api/outside-guest/` gives 403, or the connection is refused |
| Over https | Sign-in works | `GET /api/outside-guest/` gives 200 |

 To undo it, redeploy the previous worker version; there is no data to restore.

## Route benchmark (#1444)

The documentation map now covers [bench_routes](../../backend/scripts/bench_routes.py). It is a developer tool for a local database: no build, release or pre-deploy step runs it, and it refuses any other host. The work it measures changes no table, index or setting, so it needs no owner job and can be rolled back by deploying the earlier build.

## Releasing the report order fixes (#1499)

No table, index, setting or secret is added, so there is no owner job. New fields sit inside stored records, and records without them are read as before. The API can go out before the web app: older app versions keep working. An older version sends no year with a TransUnion lookup, so it is asked for one when the VIN can't settle it, and its user needs the update to give it.

After the release, open Operations, Ownership History once. Reports that matched no order before this change are listed there without a file, because none was kept then. Dismiss each one, or ask the supplier to send it again.

If the API is rolled back, an ownership order that was marked not confirmed stays as it is. The older code shows it as on its way. It also doesn't use an answer kept on an order that couldn't be saved. A VIN report or an accident lookup would then be paid for again, and a car's factory options or service history order in that state can't be placed again until the API is updated.

## After the UX check of 25 December 2026 (#1536)

The brand is spelled "TradeApp" in the web page shell, the offline page, the web manifest and `mobile/app.json`. The web app shows it after the next web deployment. The name under the icon on a phone changes only with a new native build. The app identity `za.co.tradeapp.app` is unchanged.

The app and the server can be released in either order. An older server ignores `finished` on the vehicle page and lists every car in Valuation History; it also leaves `saved_ids` out of the Give cover queue, and the page then hides Save for later.

`backend/scripts/bench_routes.py` measures Valuation History with `finished`, as the page now asks for it. There is no schema change and no new setting.

## Releasing the submission keys (#1499)

Two servers keep the same car under different keys while this version replaces an older one, and the database can't refuse the
second. The new server therefore saves no new car until the older one has stopped
([how it works](background-processing.md#cars-kept-under-their-drafts-key-1499)). Development and production each go
through this once.

1. **Before.** In Railway, check the API service's overlap and draining time under Deploy (`overlapSeconds` and `drainingSeconds`).
   Development had 0 and 45 on 25 December 2026, read by the reviewer. Together they must stay under 90 seconds. If they don't,
   raise `OUTGOING_S` in [submission_builder.py](../../backend/services/submission_builder.py) to twice their sum first.
2. **When.** Choose a quiet moment. For the first 90 seconds dealers can do everything except send a new car. They are told how many
   seconds are left, and their form stays as it is.
3. **Both orders, in development.** Send a car from a new form before its draft is saved, and start the release while it is being
   sent. Open the car again from Saved drafts and send it once more, also after the 90 seconds. My Valuations must show it once,
   whichever server saved it first.
4. **After ten minutes.** Read the row `submit-keys-by-draft` in `migrations`. `twice` counts cars that are in twice, also from
   before this release, and the log names each one. A car named there that was sent during the release means that 90 seconds
   were not enough.
5. **Going back.** An older server shows cars under the new keys as before. Delete that row before the newer version goes live again, so
   that the 90 seconds and the change run again.

## Where a car was loaded (#1563)

Any order is safe: an older server ignores the field and an older app doesn't send it. The web headers and the web app must come from the same release, or the browser refuses every position without asking and cars are saved as "denied". A release is checked by loading a car and reading "Loaded from" on its admin page. iOS and Android need a new store build, because `expo-location` is native code; the store privacy forms must then declare precise location.

To stop collecting, set `geolocation=()` in the web policy and publish the web app. Cars still load.

## The help desk's page in the web export (#1554)

The export has a second page, `helpdesk.html`, written after preload-layouts.mjs. The [origin](../../infrastructure/cloudflare/web/origin.mjs) serves it for `/helpdesk`, always revalidated, and `/helpdesk.webmanifest` is kept for an hour like the root manifest. No new Worker, address or setting is needed. After a release, check that `/helpdesk` returns the title "TradeApp Helpdesk" and links `/helpdesk.webmanifest`. The recovery site serves only `index.html`; there the app itself switches the page's title, manifest and icons.

## The BulkSMS token (#1610)

Install the BulkSMS token in Cockpit > Notifications and switch SMS on there. The scan link uses it too, so `BULKSMS_TOKEN_ID` and `BULKSMS_TOKEN_SECRET` are only a fallback when no token is installed in the cockpit. `NOTIFICATIONS_ENABLED` must be `true`, as for email.

## Revision history

| Date | Version | Change |
| --- | --- | --- |
| 2026-12-16 | #1103 | Add the restricted API boot rehearsal to container CI. |
| 2026-12-16 | #1159 | Recorded native audio build compatibility. |
| 2026-12-16 | 3.44.1 | Protect the latest release and isolate archive failures from Railway (#1176). |
| 2026-12-16 | 3.44.2 | Release notes for needs information and the applicant emails (#724, #727). Only that paragraph was checked. |
| 2026-12-09 | 1.0 | Initial living reference; refresh with relevant changes |
| 2026-12-09 | 2.0 | Engineering configuration, implementation and operational verification expanded |
| 2026-12-09 | 3.0 | Expanded source-level contracts, exact configuration, failure and validation details |
| 2026-12-12 | 3.1 | Added the vehicle page browser check (#884); only that paragraph was re-verified |
| 2026-12-12 | 3.2 | Added the desktop browser check (#891); only that section was re-verified |
| 2026-12-12 | 3.3 | Updated the vehicle browser check for deferred report generation in review (#940). Only that paragraph was checked. |
| 2026-12-12 | 3.4 | Added the dashboard entry path and verification steps (#941). No live deployment inspected. |
| 2026-12-12 | 3.5 | Added the lint rule for links to the mobile checks (#949); only that sentence was re-verified |
| 2026-12-12 | 3.6 | Added “Body panel assets” (#948). Only this section was checked. |
| 2026-12-13 | 3.7 | Added the release steps for sliding sessions (#714). Only that section was checked. |
| 2026-12-13 | 3.8 | Updated vehicle condition release for #965. Review limited to this section. |
| 2026-12-14 | 3.8.1 | Added rollout order and compatibility checks for cookie renewal (#71, #320). Source review limited to session handling. |
| 2026-12-14 | 3.8.2 | Added parent-version and release checks for the held mobile updates (#911, #578). Review limited to mobile dependency controls. |
| 2026-12-14 | 3.9 | The desktop browser check opens VIN reports through Settings and looks for Sign out (#974). Only that paragraph was checked. |
| 2026-12-14 | 3.10 | Added separate role and audit release steps for #325 and #641. Live activation remains unverified. |
| 2026-12-14 | 3.11 | Added how styles in the page shell are released (#1003). The desktop browser check also tabs at phone widths. Only those passages were checked. |
| 2026-12-14 | 3.12 | Dealer startup verification (#990). Reviewed the changed contract only. |
| 2026-12-14 | 3.13 | Measuring initial web scripts (#989). Reviewed the changed contract only. |
| 2026-12-14 | 3.14 | Mixed-version image rollout in review for #609. Scope limited to this change. |
| 2026-12-14 | 3.15 | Added the edge limiter preflight and staged rollout checks (#361). Review limited to this section. |
| 2026-12-14 | 3.16 | Updated vehicle condition release for wheel and mechanical findings (#1012). Only this section was checked. |
| 2026-12-14 | 3.17 | Added how a new vehicle list reaches an existing database (#1019). Only that passage was checked. |
| 2026-12-14 | 3.18 | Recorded client compatibility and list backfill for #873. Checked this rollout only. |
| 2026-12-14 | 3.19 | Documented Detailing in the vehicle condition section (#1033). Reviewed this section only. |
| 2026-12-14 | 3.20 | Added the notification layer release notes (#866, stage 1). Only this section was checked. |
| 2026-12-13 | 3.21 | Regional access and directory reads (#742). |
| 2026-12-14 | 3.22 | Operations index installation, console rollout and optional analytics rollback (#1043). Only this change was reviewed. |
| 2026-12-14 | 3.23 | NOC wall packaging, staged release and rollback (#1050). Only this change was reviewed. |
| 2026-12-14 | 3.24 | Security wall rollout, optional settings and safe failure checks (#1053). Review limited to this change. |
| 2026-12-14 | 3.25 | One-time backfill, server-first release and safe rollback (#1063). Only this change was reviewed. |
| 2026-12-15 | 3.26 | Shared links release and rollback (#1092). Only this change was reviewed. |
| 2026-12-15 | 3.27 | Vehicle page pill reads Open for covers; the mockup check follows (#1097). Only this change was reviewed. |
| 2026-12-15 | 3.28 | Schema changes need the owner job before merge: shape, record, named failures, schema-migration check; share_links note corrected (#1103). Only this change was reviewed. |
| 2026-12-15 | 3.29 | Review round: the check fails closed and needs an exact hashed declaration; the declaration is not evidence; owner job results, rebuilt changed indexes and the validated record (#1103 review). Only this change was reviewed. |
| 2026-12-15 | 3.30 | Second review round: one owner job at a time, no drops, a changed index gets a new name, definitions compared with the code, the record keeps earlier items for rollback (#1103 review). Only this change was reviewed. |
| 2026-12-15 | 3.31 | The vehicle page check covers the phone header without Deal log and the Share this car sheet on narrow phones (#1106, #1107). Only this change was reviewed. |
| 2026-12-15 | 3.32 | Content-hashed public media served with a year-long immutable cache from Vercel (#1109). Only this change was reviewed. |
| 2026-12-15 | 3.33 | Postmark email rollout: no migration, a legacy mail server stays the provider, check and test before switching, scope (notify.v1 only), pause and drain, rollback (#1127, #1128 review). Only this change was reviewed. |
| 2026-12-15 | 3.34 | Added development storage rollout (#641). Review limited to this change. |
| 2026-12-15 | 3.35 | Focus ring on framed fields (#1132). Only this section was reviewed. |
| 2026-12-15 | 3.36 | Framed-field focus rule added by the app, not the loading page (review of PR 1134). Only this section was reviewed. |
| 2026-12-15 | 3.37 | Owner job definition comparison batched per table; measured cost corrected (#1103). Only this change was reviewed. |
| 2026-12-15 | 3.38 | Secrets register rollout: no migration, no setting, what to check after a deploy (#1163). Only this change was reviewed. |
| 2026-12-16 | 3.39 | Vercel builds only `main`, and only when `mobile/` changed (#1171). Only this section was reviewed. |
| 2026-12-16 | 3.40 | Vercel build rule: web export proved in CI, unknown branch builds, how to force a build (review of PR 1172). Only this section was reviewed. |
| 2026-12-16 | 3.41 | Added the development artifact contract, service binding, release costs and version rollback (#1174). Review limited to this section. |
| 2026-12-16 | 3.42 | Added script response headers, asset routing, streaming seek and deployment tag checks after review (#1174). |
| 2026-12-16 | 3.43 | Recorded the development web switch, monitoring, fallback and production analytics checklist (#1155, #1174). |
| 2026-12-15 | 3.44 | Recovery rollout order for development (#1158). |
| 2026-12-15 | 3.45 | Development Backup NOC rollout (#1168, scoped review). |
| 2026-12-16 | 3.46 | Document the frontend report reader rollout (#1176). |
| 2026-12-16 | 3.47 | Add a Backup NOC route check and describe the risk of false alarms after rollback (#1185). |
| 2026-12-16 | 3.48 | Use System for the Secrets register deployment check after PR #1195. Only the menu path changed. |
| 2026-12-16 | 3.49 | Development cache release check (#1196, scoped review). |
| 2026-12-16 | 3.49.1 | Updated web release, monitoring and rollback for Cloudflare and the independent archive (#1174). |
| 2026-12-16 | 3.50 | Web chunk continuity (#1201, #1202, scoped review). |
| 2026-12-16 | 3.51 | Development kit verification gate (#1197). |
| 2026-12-16 | 3.52 | Web build without the route list, with a branded not-found page (#415). Only this paragraph was checked. |
| 2026-12-16 | 3.53 | The ownership re-order check job starts with the server (#1114, review). Only this change was reviewed. |
| 2026-12-14 | 3.54 | Added “Regional managers open cars, view only (#1054)”. Only this section was checked. |
| 2026-12-16 | 3.55 | The container PDF check no longer builds the profit analysis PDF (#833). Only this sentence was checked. |
| 2026-12-16 | 3.56 | Production launch checklist: apply the #360 cache policy to the production gateway (#611). Only this checklist item was checked. |
| 2026-12-16 | 3.57 | Railway links and kill switches across restarts and rollbacks (#96). Only this section was checked. |
| 2026-12-16 | 3.58 | Server dependency updates (#977): the image installs `libatomic1` before Playwright 1.66 installs Chromium; `zxing-cpp` stays at 3.1.0 (#1256). Only the Dockerfile paragraph was checked. |
| 2026-12-16 | 3.59 | App dependency updates (#976): `barcode-detector` 3.2.6 brings zxing-wasm 3.1.9, so the copied `zxing_reader.wasm` changes (#1256). Only the package.json paragraph was checked. |
| 2026-12-16 | 3.60 | Admission refusal code (#1023, review of #1260). Only this section was checked. |
| 2026-12-16 | 3.61 | WAV sounds served as `audio/wav` with the fingerprinted asset cache (#1267). Only the cache release check paragraph was checked. |
| 2026-12-16 | 3.62 | Release note for the audit hook refusal (#324). Only this section was checked. |
| 2026-12-17 | 3.63 | The web publisher reads main's tip with the job token now the repository is private (#1279). Only that paragraph was checked. |
| 2026-12-17 | 3.64 | Web chunk continuity keeps earlier screen files for 14 days and the app reloads once on a stale-code error (#1284). Only that section was checked. |
| 2026-12-17 | 3.65 | The buyer-confirmation Worker in development, deployed by hand, tested in CI (#991). Only the external dealer section was checked. |
| 2026-12-17 | 3.66 | Resend removed: emails sent at once go through the cockpit's email provider (#1297). Only this change was checked. |
| 2026-12-17 | 3.67 | Heavy CI jobs can run on the self-hosted runner (CI_RUNNER). Only the new section was checked. |


## Private cost dashboard · #1169

Deploy with the owner ID unset, then set it consistently across replicas once the operator role and field keys have been confirmed. Test a denied account, a verified settings write and a provider failure in development. Enable AWS separately only after confirming Cost Explorer access and the allocation tag. Unset the owner and restart to disable new collection and access. Preserve the sealed records and keys on rollback. There is no schema migration. See the [running costs reference](../modules/running-costs.md) for the data flow, controls and verification steps.

## External dealer confirmations (#991)

The API container includes routes/outside_guest.html alongside its Python router. Leave external invitations disabled until a dedicated HTTPS host routes the guest paths to the API with no PWA fallback. Verify sender configuration, secret provisioning and origin checks in an isolated test environment. Disabling dispatch leaves manager directory and record-only sales available.

In development that host is its own Cloudflare Worker, [`tradeapp-outside-dev`](../../infrastructure/cloudflare/outside-guest/wrangler.toml). It serves only the guest page, its two fonts and its five steps, adds the shared origin secret (set with `wrangler secret put`, never committed), and caches nothing. It is deployed by hand with Wrangler; no CI job publishes it. CI runs its tests with the other Worker tests. Sending needs both email and SMS ready in Cockpit > Notifications, so it stays off until BulkSMS is set up.

External covers (#1478) use the same switches, secrets and guest host, and need no table, index or owner job. While OUTSIDE_CONFIRMATION_ENABLED is off or email or SMS can't send, a manager can record a cover but not ask for its confirmation. The offer to apply for an account also needs OUTSIDE_REGISTRATION_ENABLED. Release the API before the app, because the vehicle page reads the new route.

See the [outside sales reference](../modules/outside-sales.md) for the state transitions, controls and test evidence.

## Releasing the audit's security changes (#1459)

- No table, index or stored data changes, so there is no owner job.
- `PUBLIC_VALUATION_ENABLED` is new and stays unset. The public valuation routes then answer 404. Set it to true only if that module is wanted again.
- Release the API and the web app in either order. An older web app shows "Confirm with your passkey or authenticator code" when an admin's last check is over 10 minutes old; signing in again gets past it. A newer web app on an older API asks for the check a little more often than it must.
- Both Cloudflare Workers changed. They take effect only when each is next released by hand, and the API's own limits do not wait for them.
- Rollback: redeploy the previous build. An older API ignores the short-lived VIN claims and reads a remembered "no data" as unknown.

## Releasing the endpoint sweep's small fixes (#1510)

No setting, table or index changes, and no order between the server and the app: the current app calls none of the six removed endpoints and already signs in before it reads the vehicle catalogue. After the release, a dealer who isn't a manager can no longer save a new address, email or invoice notes on Profile. Anyone calling the removed addresses directly gets a 404. To go back, redeploy the previous commit; nothing stored needs undoing.

## Releasing the dealer list pages (#1444)

- Release the API before the app. The new app reads Deal outcomes and Cover deadlines from addresses an older API doesn't have.
- The list pages themselves change no table, index, setting or stored data. The same pull request adds one index, so the owner job comes first: see [Adding the index of open cars](#adding-the-index-of-open-cars-1444).
- Installed older versions keep working: the addresses and parameters they use answer as before.
- Rollback: put the app back first, then the API.

## Development NOC review and rollout (#1287)

The example configuration leaves BACKUP_COPY_FUNCTION empty and BACKUP_REPAIR_REQUESTS off. Before enabling manual capture, drain outstanding manual tasks. The completion rule matches the deployed task revision. Update the development [recovery stack](../../infrastructure/recovery/stack.yaml) with the matching worker digest and preserve schedule and retention settings. Verify the copy-only and verify-only roles, the scoped stop rule and the recovery log group before granting optional invoke permission. An authorised rehearsal should show both launch records and both worker outcomes for the same request. Remove the optional permission and unset the settings to roll back. Leave the completion rule in place until the last active copy and verification finish.

## Self-hosted CI runner (owner, 17 December 2026)

The heavy CI jobs can run on the owner's PC instead of GitHub's runners, so they don't use paid Actions minutes. Those jobs are `backend-shards` and `mobile` in [ci.yml](../../.github/workflows/ci.yml), on pull requests only: about 22 of the roughly 33 billed minutes a pull request push uses. Both read `runs-on: ${{ github.event_name == 'pull_request' && vars.CI_RUNNER || 'ubuntu-latest' }}` (the backend shards add `matrix.shard != 'latency' &&` in front, so the speed-gate shard always runs on GitHub, #1324).

- **Switch:** the repository variable `CI_RUNNER`. Set to `tradeapp-pc`, the jobs go to the self-hosted runner. Unset or empty, they go back to GitHub's runners with no other change. Delete the variable whenever the PC will be off for long. A job waiting for an offline runner queues; it does not fail over by itself.
- **Drafts (#1310):** while a pull request is a draft, the CI, documentation, container, schema-migration and recovery-image jobs are skipped, so a draft batch PR never uses the runner: it runs only the secrets scan and the three required summary jobs, which fail on a draft so it can't pass. Marking it ready (`ready_for_review`) runs the full set once. See [testing](testing-and-quality.md#only-the-cheap-gates-on-a-draft-pull-request-1310).
- **Stay on GitHub:** every job of a `main` push or a dispatch, and on pull requests `changes`, the `backend` and `mobile` aggregates, the `latency` backend shard (the wall-clock speed gates, which a loaded PC fails with no code change, #1324), `secrets`, both audits, the deploy jobs, the documentation workflows and [container validation](../../.github/workflows/container.yml). Container validation runs the app on the host network under a fixed container name and port, so two at once on one machine would collide. Gating jobs never queue behind a long one. `main`'s results gate the deploys and its app build is the web release the publish job ships without rebuilding, so they come from clean GitHub runners, never from the PC that also runs pull request code. Jobs that install Python with `setup-python` keep the Ubuntu 24.04 builds that action provides.
- **The machine:** an i7-7700 (4 cores, 8 threads) with 32 GB, Windows 10 Pro. It runs Ubuntu 26.04 under WSL 2 on drive E: (`E:\wsl\Ubuntu`), with systemd and Docker Engine. Two runner slots, `tradeapp-pc` and `tradeapp-pc-2` (both with the label `tradeapp-pc`), are systemd services for the users `runner` and `runner2`, in each user's `actions-runner` folder. Separate users keep separate uv and Yarn caches, so two jobs never write one cache at once. `%USERPROFILE%\.wslconfig` gives Ubuntu 24 GB and sets `vmIdleTimeout=-1` and `instanceIdleTimeout=-1`, and a start-up task keeps Ubuntu running with no one signed in.
- **Two jobs at a time (owner, 17 December 2026):** each backend shard maps its Postgres service to a free host port on loopback only (`ports: ["127.0.0.1::5432"]`, so the test database is never reachable from outside the machine), and the test step reads it from `job.services.postgres.ports['5432']`. Each shard runs four pytest workers, so two at once use most of the PC's 8 threads; the owner's own work can feel slower during a run. The app tests run with three Jest workers (`--maxWorkers=3`, Jest's own choice on GitHub's 4-core runners): Jest's default on this machine, seven, beside a backend shard pushed a slow screen test past its 30-second limit.
- **Tools on the machine:** the jobs expect what GitHub's images ship. Ubuntu has Node 22 and Yarn 1.22.22 on the system path (the app job's `yarn install` uses it).
- **Cut off from Windows:** `/etc/wsl.conf` sets `[automount] enabled=false` and `mountFsTab=false` (no Windows drive is mounted, so jobs don't see the owner's files through WSL) and `[interop] enabled=false` with `appendWindowsPath=false` (jobs can't launch Windows programs through WSL interop). Check after any WSL change: `/mnt/c` is empty, `/proc/mounts` has no drvfs mount, and `cmd.exe` is not found.
- **Caches:** uv, Yarn and the `postgres:18` image stay on the machine between jobs, so installs after the first run are faster. `actions/checkout` still cleans the workspace on every job. The jobs don't use GitHub's cache service on the machine (`setup-node` caches Yarn only when `runner.environment` is `github-hosted`; `setup-uv` caches only on GitHub's runners by default): downloading GitHub's copy of the Yarn cache, several hundred MB, on every app job flooded the owner's home connection on 17 December 2026 (router ping 5 ms to about 1 s).
- **Bandwidth:** the machine shares the owner's home internet over Wi-Fi. If the connection slows during CI, pause the runners (`sudo systemctl stop actions.runner.seantunley-tradeapp.tradeapp-pc.service actions.runner.seantunley-tradeapp.tradeapp-pc-2.service`) or delete `CI_RUNNER`.
- **Failure:** a power cut or reboot fails the running job; re-run it. The PC lost power about five times between September and November 2026. Set "Restore on AC power loss" in the BIOS so it restarts by itself.
- **Security:** the machine may be used only while the repository is private and takes no fork pull requests, so that only its own branches run on it. The repository is public since 28 December 2026 and the runner is stopped and disabled. The runner holds no deployment secrets. Jobs get only the job token and the secrets their workflow passes. The machine is persistent: the two runner users share one Docker daemon (Docker access is root in the Ubuntu VM), the tool caches and the VM, so a malicious pull request could tamper with later pull request runs on it. That is accepted only because every branch is written by the owner's own sessions (trusted branches only); `main`'s results and release builds never run there, and the VM has no Windows drive mounts and no interop. These controls reduce exposure; a persistent runner is not a sandbox (it still shares the PC's network).
- **Rollback:** delete `CI_RUNNER`. That changes only runs that start afterwards: jobs already queued for the `tradeapp-pc` label keep waiting for it, so cancel those runs and re-run them to send them to GitHub.
- **Retiring the machine:** remove both registrations, `tradeapp-pc` and `tradeapp-pc-2`, under Settings, Actions, Runners. In Ubuntu, run `sudo ./svc.sh uninstall` in `/home/runner/actions-runner` and again in `/home/runner2/actions-runner`; that removes the services `actions.runner.seantunley-tradeapp.tradeapp-pc.service` and `actions.runner.seantunley-tradeapp.tradeapp-pc-2.service`. In Windows, delete the scheduled task "TradeAPP CI runner" (`Unregister-ScheduledTask -TaskName "TradeAPP CI runner"`, as administrator).

## Development market link renewal (#1672)

Ship the [observer](../../infrastructure/aws-development/observe.py) and [API monitor](../../backend/core/aws_development.py) together on the Cape Town development host. When the AutoTrader link has its read-only credential directory, check that both renewal flags are true in the private health evidence. After a fresh observer interval, check the public development status. Expect `ok` when healthy, `renew` for a certificate warning alone and `attention` for any other failure, even during renewal. A missing, unreadable or expiring leaf requires operator action even if both containers are up. Drain the worker and follow the [identity replacement and rollback steps](../modules/aws-development.md#deployment-and-rollback). The relay image has its own release. Verify the five-second handshake cutoff on the candidate before replacing the running instance. Rolling back the relay does not require another API build.

## Development inspection assistance (#1350)

PR #1349 introduces a development-only inspection beta and a separate Railway secret. No schema migration is added. After external approval and green CI on the reviewed head, deploy only through the existing development pipeline and verify the API capability, an authenticated phone WebRTC session, termination, provider usage, photo checks and manual fallback. A present credential alone does not prove entitlement. Roll back the release or remove the dedicated inspection key and redeploy to disable the provider path without changing the ordinary subscription. See [Inspection assistance](../modules/inspection-assistance.md).

### Inspection form and recording rollout (#1450)

Deploy the API before the browser client so the server recognises new Other marks, draft recording IDs and private media routes. No schema migration is required. In development, check Guided and Note-taker on supported phones, finish into Condition, reopen a draft, submit and replay from Recon. Verify denial under another dealership. On rollback preserve the media store and use a reader that understands saved Other marks and recording references before allowing affected records to be edited. Disabling provider access leaves existing playback available.

### Inspection microphone policy (#1352)
The development Cloudflare static origin now allows the microphone on the app's own origin (`microphone=(self)`) rather than blocking it everywhere. Browser permission remains mandatory; frames, other restricted permissions, and the CSP are unchanged. The frontend requests audio only on an explicit voice-start press. Production's web configuration is unchanged. After merge, verify the returned development HTML header, phone permission prompt, authenticated voice startup and finalization; a successful deploy does not establish provider entitlement.

### Ava rollout (#1639)

Roll out the [server controls](../modules/ava.md) and versioned audio reader before clients that upload indexed clips. Check the development camera and microphone policy on a real phone. Verify a denied camera leaves dictation available, cross-worker ticket acknowledgement succeeds and a stale ticket cannot release a new session. Keep live limits consistent across workers. The API flushes aggregate Ava counts on orderly shutdown. An abrupt exit may lose those readings and temporarily occupy a slot.

To withdraw a tool, switch it off in AVA with a reason and check the audit entry. Disabling Show Ava can end video-capable conversations within about 30 seconds. Drain sessions and stop indexed uploads before reverting to a server without the new reader. Keep historical audio, settings revisions and audit records intact.

The independent S3 static recovery copy intentionally retains `microphone=()` in `infrastructure/web-recovery/site.yaml`. In recovery mode the voice guide is unavailable, shows the microphone permission message, and the ordinary manual inspection remains available. Do not relax the recovery policy as part of this development-only fix.
