# Development frontend recovery

## Development hosting on 31 December 2026

The active development export is served from Cape Town. The former Worker asset archive describes the old origin. Its success cannot certify recovery of the current export. The development nightly job runs [webcopy.py](../../infrastructure/aws-development/webcopy.py) in capture mode against the installed public export. It excludes private configuration, links and unexpected types. Keep release identity and configuration separately.

The isolated drill retrieves the encrypted archive from Frankfurt, validates its checksum, decrypts it in isolation and runs the same helper in verify mode on the extracted data directory. On 31 December at 13:24 SAST, 359 restored files matched the active export. The backup dashboard reads the digest of that tested manifest through [observe.py](../../infrastructure/aws-development/observe.py). Recheck after a release and at least weekly. The signed-in journey and public recovery switch require separate tests.

Run `python3 -m unittest discover -s infrastructure/aws-development -p 'test_webcopy.py'` before changing capture or verification. Capture failure leaves a log warning and allows the rest of the encrypted data archive to proceed. Check for both the export and its manifest before relying on any particular archive.

[Current architecture, verification and recovery](aws-development.md) · [#1653](https://github.com/seantunley/tradeapp/issues/1653)

## Earlier reference and implementation details

## Identity and scope

`web-recovery` tracks [#1176](https://github.com/seantunley/tradeapp/issues/1176). It preserves the public Expo export independently of the development worker. The operator owns release selection and user cutover. Database, media, secret recovery, DNS, production and automated traffic switching are outside this job.

## Implementation and storage

The archive job in [web-release.yml](../../.github/workflows/web-release.yml) downloads the main candidate from CI again only when the [publisher](../../infrastructure/cloudflare/web/publish.mjs) reports a completed PUT. A skipped publication creates no release. Before writing anything, the archive checks that its revision is still the tip of `main`. The repository can be private (#1279; public since 28 December 2026), so that check reads GitHub with the job's `GITHUB_TOKEN`, passed to git through its environment config and never on a command line. Only the archive job uses `continue-on-error`. An AWS, credentials or upload failure leaves the published worker in place. The API is already live by then (#1542). A merge that leaves the API alone is archived too: its publication waits for the commit's CI run (#1573). Between 25 December 2026, when #1542 went live, and #1573, such a merge was neither published nor archived unless somebody ran the web release by hand. Inspect the Actions warning and job summary even if CI is green. If AWS access failed before a report could be written, the prior S3 report can still look healthy.

Before writing any receipt or release, the archive job resolves the current main ref from GitHub. An inaccessible ref or a different commit stops the attempt without touching S3. Retry the archive only for the current tip while its one-day candidate exists. For a superseded commit, missing artifact or uncertain result, dispatch CI on current main for a fresh export, then run the web release by hand to force publication. Confirm its commit and digest in the new receipt. A newer push can replace a pending run while a main run is active. Finish each merge run before starting the next.

Both the archive job and the recovery workflow sign in to AWS with `configure-aws-credentials` 6.3.3 and install Python with `setup-python` 7.1.0 (#1442). The archive job fetches its candidate with `download-artifact` 8.0.2, which fails on a digest mismatch before the packer runs. Pull request CI can't run either job. After changing one of these actions, read the archive job's own result on `main` and run the recovery workflow in `verify` mode.

[The packer](../../infrastructure/web-recovery/bundle.py) preserves `primary/` and derives a portable `recovery/` tree from the same files. It substitutes the development API origin with `https://tradeapp-api-development.up.railway.app`, rekeys affected Expo JS files and updates references. Unknown paths and file types (the allowlist is `EXT`), links, cycles, missing PWA assets, residual gateway references and oversized exports fail closed. Each tree is bounded to 3,000 files and 120 MiB with a 25 MiB file ceiling.

[The release job](../../infrastructure/web-recovery/release.py) uploads one ZIP to `releases/<commit>-<sha256>.zip`. The version 1 manifest includes the commit, alternate endpoint and SHA-256 per file. Readback checks the archive digest, every entry, both trees and the derivation before retirement. Retries reuse the same object. Keep the 30 most recent distinct current releases by S3 write time, with a seven-day lifecycle grace for noncurrent versions. Failed operations may temporarily leave extra objects. Preserve the known-good digest separately in the incident record. A checksum alone cannot establish authenticity if the writer is compromised.

For split Expo builds the shell must load a nonempty entry script. The expected API origin must occur in that script or the shared `__common` script the shell loads. An unrelated JS file cannot establish the origin. The packer checks direct hashed web chunk references in HTML and JS. The only bracketed path it accepts is `_expo/static/js/web/[id]-<32 lowercase hex digits>.js`. It preserves the original export in the ZIP. In the portable copy it maps the generated `[id]` and `+not-found` filenames to `route-id` and `route-not-found`, updates references and recalculates affected hashes. This keeps the existing recovery viewer path rules intact.

## Configuration and access

1. In af-south-1 provision [vault.yaml](../../infrastructure/web-recovery/vault.yaml) and [site.yaml](../../infrastructure/web-recovery/site.yaml) separately. Both block public S3 access. CloudFront can read only the dedicated site prefix. The distribution returns 503 until an active release is set.
2. Provision [identity.yaml](../../infrastructure/web-recovery/identity.yaml) using the three corresponding bucket and key-value store outputs plus `RecoveryBucket` and `RecoveryJobLogGroup` from the [recovery stack](../../infrastructure/recovery/stack.yaml). Pass the existing issuer ARN when GitHub federation already exists. Trust checks the audience, owner and repository IDs, exact environment subject, workflow name and main ref. Review changes to these names together. Only the archive role retires versions by adding delete markers. Only the restore role stages the site and changes the dedicated pointer.
3. On GitHub restrict both deployment environments to the main branch. Use the following Actions variables. Store no long-lived AWS credential in the repository.

| Scope | Variable | Value |
| --- | --- | --- |
| web-archive-dev | WEB_ARCHIVE_ROLE | WebArchiveRole output |
| web-archive-dev and web-recovery-dev | WEB_ARCHIVE_BUCKET | ArchiveBucket output |
| web-recovery-dev | WEB_RECOVERY_ROLE | WebRecoveryRole output |
| web-recovery-dev | WEB_HOST | WebHost output, hostname only |
| web-recovery-dev | WEB_SITE_BUCKET | WebSiteBucket output |
| web-recovery-dev | WEB_KVS_ARN | WebKvsArn output |
| Repository | WEB_RECOVERY_ENABLED | Set to `true` for automatic archive and weekly checks. Manual recovery remains separately available. |

The optional Backup NOC reader uses the [identity template](../../infrastructure/web-recovery/identity.yaml) managed policy `Reports`, exported as `WebReportsPolicy`. The existing development reader has that policy attached and uses the same ARN as its permissions boundary. The IAM user, its inline grants and boundary association are administered separately. Keep the policy ARN stable and confirm both associations before and after updates.

In `BACKUP_WEB_BUCKET` this allows the three frontend report objects and listing their prefix. In `RECOVERY_BUCKET` it allows seven named status objects including the two billing receipts, and listing the points and archives prefixes. The reader can also filter one recovery log group and read metric statistics in Cape Town. It cannot read a release ZIP or encrypted archive. See the [billing reader and rollback instructions](backup-noc.md#independent-billing-recovery-in-development-1227).

### Independent development API for the drill

The [site stack](../../infrastructure/web-recovery/site.yaml) can route the recovery site's own API path to Railway development over HTTPS. Existing stacks can leave the route off. To enable it for an approved drill, set `RecoveryApiSecretName` to a Secrets Manager entry containing a new dedicated value and `RecoveryTesterIps` to exact public egress IPs for the testers. Hold the matching value only in the development API's `TRADEAPP_RECOVERY_ORIGIN_SECRET` setting. Deploy the reviewed API before enabling this route. The [origin guard](../../backend/core/origin_guard.py) requires `APP_STAGE=development` and `TRADEAPP_ORIGIN_MODE=enforce`, with a strong secondary credential distinct from the primary one. Hosted development keeps `APP_ENV=production` for its safety checks. Rotation requires reapplying the CloudFront origin configuration because it resolves the secret during deployment.

CloudFront discards viewer-supplied origin proof, supplies the actual viewer address, and passes normal user authentication through to the API for allowed testers. It denies other callers before forwarding. The one public app-config preflight strips bearer credentials, cookies and query parameters. The API behaviour disables shared caching and substitutes the Railway host. [AWS cache policy](https://docs.aws.amazon.com/AmazonCloudFront/latest/DeveloperGuide/using-managed-cache-policies.html) · [AWS origin request policy](https://docs.aws.amazon.com/AmazonCloudFront/latest/DeveloperGuide/using-managed-origin-request-policies.html)

## Deployment and recovery

In GitHub Actions select [Development frontend recovery](../../.github/workflows/web-recovery.yml), **Run workflow**, branch **main**. Choose `latest`, an unambiguous full commit or a 64-character release digest. A weekly Monday 06:17 SAST run uses `verify` on latest. This reads and validates the ZIP in memory without publishing.

For a drill select `deploy`. The existing restore workflow reads the release by its archive digest, validates it and probes the approved distribution's own app-config route. It then rewrites the already verified recovery tree to the distribution's origin and rekeys any affected JS. The original ZIP format and digests remain usable. The authenticated application still needs the recovery origin in the applicable development session, passkey and challenge policies. Test media and any browser challenge independently during the drill.

After preflight, six concurrent uploads stage a prefix keyed by the digest of the served tree. The receipt keeps the selected archive digest. A conditional write changes the CloudFront key. The job checks the deep link, worker script, manifest, scanner and entry bytes plus response headers. It also checks the shared and runtime scripts when the shell loads them. Probe failure attempts to restore the prior pointer using the new ETag. If another writer won or a run was interrupted, inspect the active key and verify the prior digest manually. To roll back select a previous archive digest and deploy. On first deployment removing the key returns the site to 503. The 30-release rotation applies only to the archive. The restore role cannot delete staged site trees. Remove unused prefixes only after checking the active and rollback releases.

The probe also checks the bytes and response headers of the smallest renamed vehicle detail script, or the renamed fallback script if it is the only route available. Earlier builds without either file need no extra request. If the archive rejects an unsafe asset, the job log identifies its relative path with control characters escaped. Check the export against the path rules before retrying.

Before sending users to the isolated hostname, exercise sign-in, protected API calls, PWA updates and media in a clean browser. Recheck the primary site before directing users back. No production domain or DNS changes are automated. Recovery time and application availability require an end-to-end drill.

### Offline recovery

Retrieve the ZIP using authorised read access and confirm its commit and digest against a trusted release record. With Python 3.12 run the following from the repository root, using a fresh destination.

```sh
python infrastructure/web-recovery/bundle.py release.zip recovered "$COMMIT" "$SHA256"
```

Serve only the recovered directory over HTTPS. Use the site's security headers, SPA fallback for application routes, correct JS and WASM MIME types and no HTML fallback for missing assets or API paths. Discard incomplete output after any error. No SDK, package registry, rebuild or Cloudflare credential is required to extract it.

## Monitoring and tests

The jobs replace `reports/archive.json`, `reports/verify.json` or `reports/deploy.json`. Version 1 records action, status, Unix seconds and, once verified, commit, digest, files and release count. A started record without completion requires inspection. A failure before AWS login may leave the old receipt in place. Always reconcile with the last publication in Actions. Separate job evidence from a live availability test.

Run `python -m unittest discover -s infrastructure/web-recovery -v` for offline test coverage. Tests use fake AWS clients. A real S3 round trip and offline extraction are separate acceptance checks. The system incurs storage, request, build, transfer and edge usage charges without an always-running recovery server.

## Revision history

21 December 2026. Recorded the new action versions and the checks to run after merging them (#1442, #1452).

20 December 2026. Added split route recovery, startup script probes and regression tests for missing chunks, unsafe paths and incorrect origins (#1401).

17 December 2026. The repository is private, so the archive's main tip check reads it with the job's `GITHUB_TOKEN`, through git's environment config and never on a command line (#1279).

16 December 2026. Allowed WAV sounds in the archive and served them as `audio/wav` on the recovery site (#1267). The Give Cover sounds from #1161 had stopped every archive since b98f4f56.

16 December 2026. Added the independent, tester-restricted development API behaviour and same-origin deployment derivation. Hosted activation and the authenticated rollback drill require review and verification.

16 December 2026. Added the main tip check, non-blocking archive and operator failure procedure. Initial development implementation for #1176. Evidence from an S3 restore covers one development export. No production readiness or completed live failover is claimed.
