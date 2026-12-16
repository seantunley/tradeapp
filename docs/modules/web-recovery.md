# Development frontend recovery

## Identity and scope

`web-recovery` tracks [#1176](https://github.com/seantunley/tradeapp/issues/1176). It preserves the public Expo export independently of the development worker. The operator owns release selection and user cutover. Database, media, secret recovery, DNS, production and automated traffic switching are outside this job.

## Implementation and storage

[CI](../../.github/workflows/ci.yml) downloads the successful main candidate again only when the [publisher](../../infrastructure/cloudflare/web/publish.mjs) reports a completed PUT. A skipped publication creates no release. Only the archive job uses `continue-on-error`. An AWS, credentials or upload failure leaves the published worker in place and does not block Railway through the CI conclusion. Inspect the Actions warning and job summary even if CI is green. If AWS access failed before a report could be written, the prior S3 report can still look healthy.

Before writing any receipt or release, the archive job resolves the current main ref from GitHub. An inaccessible ref or a different commit stops the attempt without touching S3. Retry the archive only for the current tip while its one-day candidate exists. For a superseded commit, missing artifact or uncertain result, dispatch CI on current main to force publication and capture a fresh export. Confirm its commit and digest in the new receipt. A newer push can replace a pending run while a main run is active. Finish each merge run before starting the next.

[The packer](../../infrastructure/web-recovery/bundle.py) preserves `primary/` and derives a portable `recovery/` tree from the same files. It substitutes the development API origin with `https://tradeapp-api-development.up.railway.app`, rekeys affected Expo JS files and updates references. Unknown paths, links, cycles, missing PWA assets, residual gateway references and oversized exports fail closed. Each tree is bounded to 3,000 files and 120 MiB with a 25 MiB file ceiling.

[The release job](../../infrastructure/web-recovery/release.py) uploads one ZIP to `releases/<commit>-<sha256>.zip`. The version 1 manifest includes the commit, alternate endpoint and SHA-256 per file. Readback checks the archive digest, every entry, both trees and the derivation before retirement. Retries reuse the same object. Keep the 30 most recent distinct current releases by S3 write time, with a seven-day lifecycle grace for noncurrent versions. Failed operations may temporarily leave extra objects. Preserve the known-good digest separately in the incident record. A checksum alone cannot establish authenticity if the writer is compromised.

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

## Deployment and recovery

In GitHub Actions select [Development frontend recovery](../../.github/workflows/web-recovery.yml), **Run workflow**, branch **main**. Choose `latest`, an unambiguous full commit or a 64-character release digest. A weekly Monday 06:17 SAST run uses `verify` on latest. This reads and validates the ZIP in memory without publishing.

For a drill select `deploy`. The API must serve valid app configuration allowing the exact HTTPS recovery origin. If origin enforcement blocks direct Railway access, stop and provision a sanctioned, authenticated secondary API route. Never copy an origin credential into the browser bundle or turn off the guard. Review the alternate origin in both packer and CSP before changing it. Session cookies, passkeys, Turnstile and R2 may still depend on the primary origin or provider.

After preflight, six concurrent uploads stage a digest-specific prefix. A conditional write changes the CloudFront key. The job checks the deep link, worker script, manifest, scanner and entry bytes plus response headers. Probe failure attempts to restore the prior pointer using the new ETag. If another writer won or a run was interrupted, inspect the active key and verify the prior digest manually. To roll back select a previous digest and deploy. On first deployment removing the key returns the site to 503. The 30-release rotation applies only to the archive. The restore role cannot delete staged site trees, which accumulate under `site/<digest>/` and incur storage charges until manually cleaned up. Remove unused prefixes only after checking the active and rollback releases.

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

16 December 2026. Added the main tip check, non-blocking archive and operator failure procedure. Initial development implementation for #1176. Evidence from an S3 restore covers one development export. No production readiness or completed live failover is claimed.
