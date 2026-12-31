# Development recovery and read continuity

## Development hosting on 31 December 2026

AWS is the development writer. Nightly encrypted snapshots in S3 and Frankfurt include business, operations, both billing databases, billing Redis and R2. The three Railway application deployments are offline with automatic deployment disabled. They remain available for manual restoration. Keep existing source snapshots separate from post-cutover writes. Use the current recovery steps before any failback.

[Current architecture, verification and recovery](aws-development.md) · [#1653](https://github.com/seantunley/tradeapp/issues/1653)

## Earlier reference and implementation details

This is the implementation for #1158 and the [deduplicated backup format](backup-deduplication.md) in #1162. Both are merged. Every feature is opt-in. The working application, DNS, recovery reader and AWS schedules require separately checked activation. No template or source inspection proves that a recovery point exists.

## What survives each failure

| Failure | Expected response | Residual exposure |
| --- | --- | --- |
| One API process or network path fails | The Worker can retry five authenticated dealer reads on a second application server. | Sessions, the writer database and the Worker remain dependencies. No form submission or login retries. |
| R2 has a transient service error | An authorised API GET can read the last verified, authenticated S3 mirror. | New files since the last verified point can be unavailable. Deletes, permission failures and failed authentication of bytes stay authoritative. |
| A database or file is lost | An operator can rehearse a retained point on a new, isolated PostgreSQL server using a separate verifier identity. | Recovery into a replacement service, application smoke testing and cutover still need an operator. There is no database election. |
| A copy or restore job fails | The previous verified pointer survives. The NOC reports the failed stage or age. | The mirror expires after three days, and the archive lifecycle continues even during an outage. Escalate failures promptly. |

## Copy and verification

Build from PostgreSQL 18 Alpine with upgraded system packages. The rehearsal stage tests the disposable cluster before the final image can build. Record the source revision, image digest and package scan privately for each run. A future rebuild can resolve different packages. Rehearse and scan that new digest before replacing an approved image. Keep the previous digest available for rollback.

```mermaid
flowchart TD
  N["Neon read role"] --> C["Snapshot task"]
  R["Private R2 reader"] --> C
  C --> A["Encrypted blocks and complete manifest"]
  A --> V["Independent verifier"]
  V --> P["Disposable PostgreSQL"]
  P --> Q{"All checks pass?"}
  Q -->|Yes| M["Publish mirror and verified point"]
  Q -->|No| F["Keep previous point"]
  F --> O["Operations NOC"]
  M --> O
  M --> S["Check retained references"]
  S --> O
```

The [task definitions](../../infrastructure/recovery/stack.yaml) run a reviewed ECR image digest on three separate Fargate tasks. The daily schedule uses 23:00 UTC for the writer and 23:30 UTC for the verifier, which are 01:00 and 01:30 the next morning in South Africa. At 00:00 UTC (02:00 SAST) the collector checks retention and reports storage efficiency. All tasks take the same conditional lock. A busy task exits with code 75. Each process exits after one run and has a 20-minute budget. The 26-hour stale rule allows a two-hour delay beyond one daily interval. This is a development target. A missed run increases potential data loss.

1. [database.py](../../infrastructure/recovery/database.py) opens a direct Neon connection with verified TLS. It strips URL options, enforces the dedicated login and refuses table or counter write permissions. A read-only repeatable-read transaction exports a snapshot for pg_dump. Both sides compare table counts, sorted row hashes, column and index definitions, constraints, triggers and sequence state. A changed sequence around the dump rejects the capture. Use a quiet interval if writes prevent a consistent dump.
2. [incremental.py](../../infrastructure/recovery/incremental.py) splits an uncompressed directory dump into 1 MiB blocks per member. It lists private media and branding once, after the database snapshot (#1499). A photo added later is not part of this backup and waits for the next one. A photo deleted after it was read stays in this one. A photo replaced or deleted before it was read starts the copy again from a new snapshot, at most three times. Four workers reuse confirmed identities when a matching block still exists and download other objects with an ETag precondition. Limits are 20,000 objects, 32 MiB each, 1 GiB of media and 1 GiB of exported database files. Names and sizes are validated. The database and R2 do not share a transaction. Verification checks the restored database references.
3. [vault.py](../../infrastructure/recovery/vault.py) encrypts new blocks and the complete manifest with separate data keys. The context binds the bucket, run and purpose. Each versioned conditional write requires a matching SHA-256 acknowledgement. [run.py](../../infrastructure/recovery/run.py) announces the copy only after committing the manifest. [archive.py](../../infrastructure/recovery/archive.py) retains the single-file reader for historical points. Logs contain stages and aggregate results only.
4. The verifier uses its own KMS decrypt permission and independent media key ring. It authenticates the manifest and each referenced block before using them, checks names, sizes and digests, restores the dump as a non-superuser in a loopback-only cluster protected by random SCRAM passwords and reruns the SQL comparisons. [The offline checker](../../backend/core/recovery_check.py) checks selected ownership links, media references, reports and stored PDFs. Restored SQL must be treated as untrusted. Never run it as a privileged user or against a working database.
5. Only authenticated, content-addressed media goes to the versioned mirror. Brand assets stay inside the archive. The verifier compares the checksum of each reused object and publishes a per-run membership index. The API checks the index against the verified digest before serving a member. The latest copy must still match before the verifier publishes the verified pointer and success report. A partial generation is never chosen. The verifier command `verify RUN` checks a historical archive directly without changing the current mirror or reports. Use the exact point or archive suffix obtained privately by the operator.

## Boundaries and retention

The writer can generate data keys, list block addresses, read the verified source catalogue and create blocks and manifests conditionally. It cannot decrypt archived content. The verifier decrypts archives and publishes authenticated media, the catalogue and verification reports. The API reader can read only status and mirror data. The collector can decrypt manifests alone and has no source credentials. The three Fargate tasks have distinct execution and runtime roles. The network permits outbound TLS and PostgreSQL traffic via a public subnet and has no inbound rules. Restrict egress further before commercial use.

S3 public access is blocked. TLS, versioning and server-side encryption protect the bucket. The development lifecycle expires current manifests and old archives after 30 days, mirror membership and old mirrors after three days and noncurrent versions after two days. Shared objects have no current-version age rule. Collection only reports candidates by default. This does not provide immutable retention. The key, bucket and TLS policy survive stack removal and can continue to cost money. Keep an independent escrow of all field key versions for the entire recovery period. Key rotation alone does not preserve lost key material. Commercial policy, offline escrow custody and customer erasure procedures require separate approval.

## Enable in a reviewed development environment

1. Confirm budget, Cape Town service access, MFA and the identities that may store or read private data. Use a dedicated bucket created by this stack. Never point it at a synthetic-only lab. The app schema and internal docstore functions are included. An external operations database, identity provider, source roles, grants, DNS and provider configuration have separate recovery procedures.
2. Provision a dedicated SQL login through a secure provider channel, without inherited roles or ownership. After explicit database approval, apply [access.sql](../../infrastructure/recovery/access.sql) as a provisioning administrator in the intended development database. Review all objects before initial provisioning. The development owner job maintains SELECT for registered tables and their sequences after schema changes. Do not relax the application login. Store BACKUP_DATABASE_URL, R2_ENDPOINT, R2_BUCKET, R2_ACCESS_KEY_ID and R2_SECRET_ACCESS_KEY in the development copy secret as JSON fields. Use an R2 read-only token scoped to the source bucket. Put only FIELD_ENCRYPTION_KEY with its historical versions in the verification secret. Use the service-managed Secrets Manager encryption key or supply reviewed decrypt rights for a customer-managed secret key.
3. Build the [recovery image](../../infrastructure/recovery/Dockerfile) with that Dockerfile and repository root as context. The build runs the disposable database test. Scan it, push it to private ECR in Cape Town and use the immutable digest. Supply Image, RepositoryArn, SourceSecret, VerifySecret, Vpc and PublicSubnet to the stack. Confirm that the subnet belongs to that VPC with Internet Gateway access. Keep ScheduleState disabled. Review the IAM change set before execution. Verify versioning has propagated.
4. Run CopyTask, VerifyTask and CollectTask in that order with the stack network and role settings. Leave Reclaim at report. Compare counts and storage readings with the intended test inventory. Change and remove test objects, repeat the run and perform independent historical verification of each point. Record aggregate results privately. After review, enable the schedules and check all three exits and the following day’s readings. A successful scheduler invocation alone does not prove container success.
5. Provision a distinct, rotated API reader with only ApiReaderPolicy. Configure RECOVERY_BUCKET, RECOVERY_ACCESS_KEY_ID and RECOVERY_SECRET_ACCESS_KEY as private Railway settings. Inspect Encryption & backups before enabling MEDIA_READ_FAILOVER. In the isolated test path simulate an outage, a 404, denied access and a corrupt copy. Verify the first successful read and recovery back to R2. Never take the real bucket offline for a routing exercise.
6. Start a separate Railway service on the same reviewed build with a distinct public hostname and enforced origin authentication. Use APP_ENV=production for the normal safety checks, APP_STAGE=development, DB_SCHEMA_MODE=runtime, AUDIT_GUARD_REQUIRED=true, MFA_TEST_OFF disabled and TRADEAPP_SERVER_ROLE=read-standby. Use the existing restricted application role, shared session verification material and the same deployment's existing schema check. Preserve the audit writer. Leave the primary as the only owner of startup migrations, delivery and periodic jobs.
7. Supply STANDBY_PROOF_KEY on the standby and Worker only. Set the standby's TRADEAPP_ORIGIN_SECRET to the Worker's separate STANDBY_ORIGIN_SECRET. Both standby secrets require independent 32-byte random values encoded as 64 lower-case hex digits. Set Worker STANDBY_HOST to the isolated Railway host alone, STANDBY_REVISION to its reviewed 40-character Git SHA, and READ_FAILOVER=enabled only on a test Worker. Confirm RAILWAY_PUBLIC_DOMAIN and RAILWAY_GIT_COMMIT_SHA on the standby. Do not change public DNS. Check the signed probe, an authenticated read and a denied read, then primary recovery. Repeat after every deployment and update the pinned revision.

## Diagnose and roll back

For database capture failures, check the development release record for `backup_objects_checked`. Repeat the restricted business check from the reviewed build if permissions may have changed. For missing registered grants, rerun owner preparation and the restricted check. Inspect unrelated objects or an unsafe login separately. Never give the API grant rights. A successful check verifies access only. Run a new copy, verify that exact point in isolation, then confirm both routes in the Backup NOC. The media pass starts after database capture. A failed database capture leaves the previous verified point in place.

Failed tasks write only a fixed stage code, success flag, report type, format version and timestamp, and for a failed copy a fixed reason: `media` (photos kept changing), `limit_files` or `limit_size` (#1499). The API maps recognised stages to operator actions locally. An unknown stage falls back to generic copy or verification guidance. If the task never starts or cannot write a report, age and absence still trigger the stale or missing checks.

The API treats storage transport, client, configuration and decoding errors as unavailable reports. Unexpected application exceptions still propagate. Only an explicit subset of storage SDK failures qualifies for a mirror read, so application or cryptographic errors cannot silently redirect the request.

[Recovery status](../../backend/core/recovery_status.py) shares one background read per API process for three minutes. Missing, malformed, expired and mismatched readings cannot report success. A new copy has 90 minutes to be verified. Confirmed failures use the existing P2 incident path. Independent alert delivery depends on a working operations store and delivery configuration. Check it separately with a test incident. The media counters cover this process since startup.

- A failed database snapshot needs current read grants, a direct verified TLS connection and stable counters. A failed media copy needs read access and available space. With reason `media`, run it again when fewer photos are being changed. With reason `limit_files` or `limit_size` the source is over a limit in `archive.py`: check task time, disk and memory before raising it. Re-run the writer after fixing the source.
- If archive authentication fails, preserve the object version, key and previous verified point. Check KMS context and the field key ring. Retry the verifier. A successful upload alone cannot remove a restore failure.
- Disable READ_FAILOVER first to keep the primary path, then stop the standby. Disable MEDIA_READ_FAILOVER independently to use R2 alone. Return Reclaim to report and set ScheduleState to DISABLED before retiring task or reader permissions. Disable the dedicated SQL login and revoke its grants through the provisioning administrator. Retain keys until all approved recovery points have expired. Never copy a test database over a working one.
- The [Worker](../../infrastructure/cloudflare/worker.mjs) always tries the primary first. The selected GETs have a 3.5-second response-header deadline, a two-second signed readiness challenge and one 3.5-second standby attempt. A timeout after response headers does not cause replay. A failed challenge, unreachable database or incorrect build leaves the primary error in place. All other methods and routes use the existing path.

## Tests and limits

The [database exercise](../../infrastructure/recovery/test_recovery.py) starts separate PostgreSQL clusters, provisions the restricted login and rejects altered ciphertext and wrong field keys. The [API tests](../../backend/tests_docstore/test_development_recovery.py) use two local S3-compatible HTTP endpoints. The [edge tests](../../infrastructure/cloudflare/failover.test.mjs) use two HTTP servers and synthetic requests. These exercises do not certify hosted transfer, cross-dealer authorisation, end-to-end dealer access, a recovery time objective or database failover.

## Monitoring and isolated verification · #1168

Each task writes structured start and outcome events with an attempt identifier. The CloudWatch reader keeps these separately from the latest state pointers. The optional launcher accepts a retained point and invokes only historical verification in the existing isolated network. Keep the action grant separate from the reader. S3 inventory is bounded to the two recovery prefixes. Task acceptance is never proof of a completed restore.

[Backup NOC implementation and activation](backup-noc.md) covers this change against the #1164 base. This is source evidence for the development PR only.

## Development configuration recovery · #1197

The [private Railway writer](../../infrastructure/recovery/kit/capture.mjs) uses explicit references to
19 development app settings, including the active field key ring, MFA and token encryption keys,
audit and document signing material, and the media and identity settings listed in the source.
It excludes account passwords, session credentials, provider access tokens and database URLs.
It does not capture provider settings, previous audit key variables, the database itself or an entire environment. Keep every earlier audit seal key in the offline escrow yourself: without them the part of the trail that they sealed cannot be checked (#1499).
Keep an independent record of the missing provider setup and offline key custody.

The job has no listener. At 23:15 UTC it encrypts the selected JSON with a random AES-256-GCM key.
The bucket, format, stage and point are authenticated. The writer wraps the random key with the
dedicated KMS RSA-3072 public key using OAEP SHA-256. Its only cloud permission is a conditional
new-object upload under sealed/. Encrypted kits expire after 30 days with two days for noncurrent
versions. This is separate from database recovery and from the public web build.

Run `node --test infrastructure/recovery/kit/test.mjs` then render the separate CloudFormation template
using `node infrastructure/recovery/kit/template.cjs`. Review the generated policy and use a dedicated
development stack with ReportBucket set to the recovery vault and ScheduleState initially DISABLED.
The key and bucket are retained on stack deletion. Deploy capture.mjs as a scheduled Bun function.
Use KIT_BUCKET and KIT_PUBLIC_DER (base64 SPKI), the dedicated deposit credentials in the register
and service references for the listed settings. Never supply the full environment. On key rotation
keep the matching historical verifier and key until dependent kits expire.

The writer signs a single conditional S3 PUT using built-in cryptography and fetch. It loads no packages at runtime. The signature test uses a fixed botocore reference. Before enabling either schedule, confirm all 19 references resolve on the writer. Use a disposable encrypted point and record three results privately with the deposit credential. Creation with both required headers must succeed, writing the same key again must fail, and creating another key without If-None-Match must fail. Stop on any other outcome. No remote check runs in CI.

At 23:45 UTC the [verifier](../../infrastructure/recovery/kit/verify.cjs) decrypts the latest kit in memory and
validates the exact field set, stage, timing and selected formats. Only that path publishes state/kit.json.
For an isolated replay, invoke the verifier with a JSON object containing just run and the chosen
point from sealed/. It returns only aggregate evidence. A replay cannot refresh the receipt, write
settings, or promote a system. A failed check leaves the previous receipt to age. Check job exits
separately from the hourly NOC reading. Never log restored settings. A successful drill confirms
decryption and structural validity. It does not start a new app or validate every signing key.
A live recovery still requires operator-controlled reprovisioning and a separate application test.

Enable the two schedules only after a successful capture, latest test and historical replay.
Disable both schedules to pause. Review key custody, bucket size, Railway usage and invocation
costs periodically. The job uses one short writer run, one verifier invocation and one encrypted
object per day. No dashboard request triggers a provider job.

On failure, check the verifier's private log for the last fixed stage. Check bucket access for inventory or download errors, KMS authority for unwrap errors and the capture time for freshness errors. Never paste provider messages or settings. The bucket removes expired delete markers after noncurrent versions expire.

## Public chunk retention during recovery (#1201, #1202)

A recovery archive contains the files in that checkout. Only the normal development publisher may additionally carry forward a previous release’s available public chunks. A restored site cannot assume those extra objects exist. Verify the restored entry script and lazy screens in a fresh tab. A previous tab with unsaved work should be kept open until the user has saved it. No API or private photo data belongs in the web archive.

## Vercel removed (#1265)

The Cloudflare gateway source sends a web request only to the bound static web Worker (`WEB_DEV`), or answers 503 when none is bound; it no longer has a Vercel route or keeps a web copy in the shared cache. The live gateway changes at its next approved release. `mobile/vercel.json`, the ignored-build script and the uptime check's retired-address guard are gone. Recovery of the web app is the static web Worker's release or archive.

## Visitor limits on the recovery route (#1459)

The recovery route reaches the API without the Cloudflare gateway. The API counts an IPv6 visitor by their /64 network itself, so its limits hold there too. The gateway's own limits count the same way after its next release by hand.

## Interpreting upstream time on standby (#1302)

The gateway measures the interval from entering forward until the chosen upstream returns headers. Eligible reads can include the first attempt, standby verification and a second fetch in that number. Use the existing recovery evidence to identify a switch. The timing itself neither initiates failover nor makes any additional route eligible.

### Transport rules and failover (#1503)

The gateway refuses plain `http:` API calls and TLS older than 1.2 before it chooses an origin, so read failover never sees them. Its own calls to the primary and standby were already https only.

## Revision history

| Date | Version | Change |
| --- | --- | --- |
| 2026-12-15 | 1.0 | Added opt-in development recovery, restore monitoring and read continuity for #1158. |
| 2026-12-15 | 1.1 | Updated the format, three task roles and activation steps for #1162. In review. |
| 2026-12-15 | 1.2 | Monitoring and isolated verification (#1168, scoped review). |
| 2026-12-16 | 1.2.1 | Extended isolated verification to the development configuration kit (#1197). |
| 2026-12-16 | 1.3 | Public chunk retention during recovery (#1201, #1202, scoped review). |
| 2026-12-16 | 1.4 | PostgreSQL 18 Alpine recovery build and CI rehearsal (#1158, #1179). |
| 2026-12-16 | 1.5 | Gateway without the Vercel route (#1265). Only this section was checked. |

## Review checks for #1158

The [image rehearsal](../../.github/workflows/recovery-image.yml) builds the final image on PRs that change its inputs, once the PR is not a draft: a draft skips it, and marking the PR ready runs it (#1310). The Docker build runs the disposable PostgreSQL tests as the postgres user. A failing test blocks the final stage. Check the build log for the test count and the job summary for PostgreSQL, Alpine and Python versions. The runtime check disables networking. CI uses synthetic data and runner time, with no service credentials, image publication or hosted recovery run. Its checkout step is pinned to a commit (#1459). The database image it builds from is not, so compare the versions in the job summary before publishing.

The base tag and Alpine updates can change between builds. Re-scan the reviewed digest for the reported high-severity libxslt finding before promotion. Keep both recovery inputs mandatory and retain all seven status reads in the [existing reader](../../infrastructure/web-recovery/identity.yaml), including billing and Redis.

A transient R2 error gets one retry before a paid mirror read. S3 clients share the botocore model loader. An unreadable verified pointer is cached as unavailable for one minute independently of status counters. A successful Worker challenge may be reused for 30 seconds only on the same isolate with unchanged host, revision and credentials. Disable routing before moving a hostname. Negative challenges never authorise a read.

If the 23:00 UTC copy starts late, the 23:30 verifier can still see yesterday's point. Compare the run times. Once the copy finishes, rerun the verifier on the new point. Until it succeeds the previous proof remains in place and the 90-minute alert still applies. Keep schedules disabled pending approval of the retention period, privacy review, an isolated restore, operator sign-off and private evidence. CI coverage for the rehearsal and template is tracked in #1179.

## Run an approved development repair or capture (#1286)

The usual migration path remains owner preparation followed by the restricted login check. For drift between migrations, enable owner requests only when an operator can review them. Compare the complete object list and digest in the development NOC with Backup Logs. Independently inspect the intended development database and verify who requested the action. In a trusted offline job from the backend directory, set APP_STAGE to development, DB_NAME to tradeapp and DB_SCHEMA_MODE to manage. Use the schema owner's DATABASE_URL for tradeapp and the restricted tradeapp_ops_app OPS_DATABASE_URL for tradeapp_ops. Each URL must use verified TLS with only sslmode=verify-full. Never add owner credentials to the application.

Run `python -m scripts.backup_repair REQUEST_ID PLAN_DIGEST` once with the reviewed values. The [owner command](../../backend/scripts/backup_repair.py) checks the journal chain, claims the ten-minute request, verifies schema ownership, recomputes the plan and grants only SELECT on the corresponding registered tables or their seq sequences. Changes roll back on failed verification. A lost result after commit needs a fresh catalogue check. Stop and obtain a new review on any mismatch.

For manual copy, first roll out a reviewed worker digest supporting BACKUP_COPY_REQUEST and the [recovery stack](../../infrastructure/recovery/stack.yaml). Preserve the current schedule and retention settings. Check the development identity boundary and attach only the optional CopyInvokePolicy to the dedicated action principal. Set BACKUP_COPY_FUNCTION from CopyFunction. The launch function accepts a request ID and starts only the fixed copy task. The completion rule watches that revision and the manual group. A separate function starts the isolated verifier on a successful recovery container exit. Scheduled copies do not match. Drain manual jobs before changing the task revision. Check Backup Logs for copy_dispatch and restore_dispatch under the request ID. A blocked launch means no successful copy exit was observed. For missing or failed dispatches, inspect rule delivery, task exits and the role grants before retrying. Look for the same request suffix in the copy and restore point IDs. A timeout, superseding copy or failed launch requires investigation in task history. Remove invocation permission and unset both new options to disable manual actions. Retain existing points and logs.
