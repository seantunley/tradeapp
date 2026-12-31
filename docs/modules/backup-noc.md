# Backup NOC

## Development hosting on 31 December 2026

The Cape Town deployment reads a one-minute host observation through [the development boundary](../../backend/core/aws_development.py). [The collector](../../backend/core/aws_backup.py) records separate copy and restore times in the independent operations journal. It checks the 03:15 SAST timer, S3 and Neon readbacks, age and drill outcome. No AWS or Neon backup tokens enter the dashboard. During a normal copy, [the observer](../../infrastructure/aws-development/observe.py) can reuse the previous matching receipt for up to 30 minutes per active stage, retaining its actual age. A failed or stalled copy loses that protection. A restored web manifest must match the active export and the receipt must be less than seven days old. An explicit failed restore or a missing or week-old restore is critical. A newer archive alone does not expire a successful drill. The UI distinguishes the current copy, weekly exercise and private kit and Railway attestations. [Receipt rules](aws-development.md#independent-recovery-evidence) require separate, recent proof for each. Stale evidence cannot establish a successful exercise. The former provider diagram below describes the fallback implementation.

[Current architecture, verification and recovery](aws-development.md) · [#1653](https://github.com/seantunley/tradeapp/issues/1653)

### Cape Town overview

On desktop, open **Backup NOC → Overview**. The [Cape Town route adapter](../../mobile/src/features/backups/CapeMap.tsx) supplies the existing [interactive map](../../mobile/src/features/backups/BackupMap.tsx) with the same receipt used by the status page. Select a route for its evidence or use **Needs attention** to narrow the map. In manual mode, use **Refresh**. No provider requests are made by opening a route.

The first six paths describe parts or destinations of one combined archive. **Captured** means the archive passed readback on both sides within the warning limit. It does not prove an individual file can be restored. The web release and key kit have independent checks. Railway in Amsterdam requires a separate manual rehearsal. Expired observations and failed reads remove current indicators. A weekly drill can precede a newer archive. Confirm the exact recovery point before use.

**Status** lists the underlying services. **Recovery points** distinguishes the last recorded copy from the isolated drill. The 14-day strip uses SAST dates from recorded successful Cape Town copy and restore events. Missing receipts appear in grey. A day can have a successful receipt and a subsequent failure. Always inspect current alerts and the logs. The inherited copy, retry, repair and restore actions target the former deployment and remain unavailable in this view. Use the [recovery procedure](aws-development.md#recovery-procedure).

If a failed job removes the latest timestamp, the [receipt reader](../../mobile/src/features/backups/capeReceipts.ts) looks for the newest successful Cape Town record of that kind in the loaded history. It ignores future dates and older deployments’ run IDs. The console keeps the failure visible. A prior receipt can provide a time and a recorded file count. It cannot prove current availability, readback or a successful drill for a later copy. A limited history can omit the last pass.

Manual refresh keeps the map as it was at the displayed time. Controls expire after four minutes. A failed read or an observation already older than three minutes at refresh leaves the route count unconfirmed. Alerts take their check time from the Cape Town observer. Red indicates critical risk, amber calls for review and blue identifies a monitoring gap. On a wall display, expand **Backup coverage** to see both receipt rows.

## Earlier reference and implementation details

Version 1.0 · 15 December 2026 · [#1168](https://github.com/seantunley/tradeapp/issues/1168) · Development implementation under review. The base is #1164 on top of #1160. The dashboard ships disabled. There is no claim of a deployed schedule, provisioned reader or retained point.

## Architecture

The administrator route `/backups`, drawn inside the cockpit menu and header except in wall mode and full screen (#1536), owns the overview, provider status, wall mode, points, journal and alerts. The wide admin shell links directly to it. Compact Operations navigation links to the same route on supported devices. The [layout check](../../mobile/src/features/admin-shell/nocLayout.ts) hides both routes on phones. A direct phone visit returns an administrator to Home before the backup host mounts or reads the pulse. The existing team receives incident delivery through the established outbox. No observer needs access to cloud credentials.

```mermaid
flowchart TD
    A[Recovery tasks] --> B[CloudWatch Logs]
    A --> C[Versioned S3 vault]
    C --> D[S3 daily metrics]
    B --> E[Backup collector]
    C --> E
    D --> E
    F[Neon branches] --> E
    G[Railway volumes] --> E
    W[Frontend archive reports] --> E
    E --> I[Backup journal and state]
    I --> J[Admin API]
    I --> K[Redacted outage status]
    J --> L[Backup NOC]
    E --> M[Incident delivery]
```

## Implementation

[Collector](../../backend/core/backup_monitor.py) runs on the Railway API event loop, independently of requests. A committed PostgreSQL claim limits each source across replicas. Network operations run outside a transaction with at most two concurrent collectors per elected cycle. Blocking SDK calls run in worker threads. A source read has a 45-second budget. The committed claim suppresses bursts after failure. A process crash can defer the next check for one interval. A separate heartbeat becomes stale after four minutes. Economy mode stops dashboard polling. It does not suspend an explicitly enabled collector.

| Input | Interval | Evidence and interpretation |
| --- | --- | --- |
| Cape Town recovery | 5 min | [Existing verifier checks](../../backend/core/recovery_status.py) compare the copy, restore and last verified pointer, including media membership. Missing or mismatched reports cannot clear a failed restore. R2 is the source. Its row shares the encrypted copy and restore evidence. |
| Workload events | 5 min | The [worker](../../infrastructure/recovery/run.py) emits bounded lifecycle JSON. [Reader](../../backend/core/backup_aws.py) filters one configured group. Initial import covers up to 14 days, then one hour of overlap. A truncated read fails closed after twelve pages of 300. |
| Vault inventory | 15 min | Only point and legacy archive prefixes. No body reads. The newest 90 points are shown. Continuation pages are read with at most 90 retained candidates between pages. Inventory alone proves no successful restore. |
| CloudWatch storage | 6 h | Daily Average for BucketSizeBytes with StandardStorage and NumberOfObjects with AllStorageTypes. Standard storage is only one class. Date labels come from AWS. |
| Optional S3 request filter | 5 min | Two hours of five-minute sums for uploads, downloads, requests, 4xx and 5xx. Best effort and separately billed. Unreported buckets stay blank. |
| Optional AWS spend | 6 h | USD account estimate using AWS/Billing EstimatedCharges in us-east-1. This is distinct from backup cost and remaining credits. |
| Neon | 15 min | Separate project and branch for the application and monitoring database. The project history window and non-expired native branch snapshots are independent. Unknown schedules remain unconfirmed. |
| Railway | 15 min | [Read-only inventory](../../backend/core/backup_providers.py) checks two named volume instances for retained snapshots and schedules. A stateless API needs deployment configuration and source control, not a volume snapshot. |
| Frontend | 15 min | Read the archive, verification and isolated deployment receipts separately. Compare both commit and digest before showing a test result. |
| Recovery kit | 1 h | An optional external configuration backup writer can provide a sealed-copy receipt. Without a writer there is no configuration backup claim. |

## Data model

The [independent configuration verifier](../../infrastructure/recovery/kit/verify.cjs) writes the sealed-copy receipt after it decrypts and checks the package in memory. The timestamp records capture time. Replaying an older package cannot refresh the current receipt.

[Owner SQL](../../backend/backup_schema.sql) installs a **separate** schema in the independent operations database. No startup DDL. [Store](../../backend/core/backup_store.py) materialises one current reading per source in `backup.state`, including the timestamp of the last successful query. Failed readings retain earlier evidence with an explicit non-current status. No payload contains provider errors, deployment URLs, secret values, database rows, object paths or resource names. The application keeps bounded counts, task identifiers, deployment revisions, safe stages and event times.

`backup.journal` is dedicated to backups. A stable event key suppresses redelivery, while distinct attempts retain separate entries. Cursor order is descending provider time and sequence. Chain order is append sequence. The writer acquires a transaction lock before allocating sequence numbers. The trigger computes a SHA-256 link. Hourly validation covers up to 501 recent records. This detects recent inconsistencies, with no guarantee against a privileged owner rewriting the chain. Export digests independently before trusting it for adversarial audit. The journal has no automatic deletion. The owner must decide retention and archival before a production rollout. The CloudWatch group has its own 14-day lifecycle. Logs may miss events after a longer outage.

## API and events

[Routes](../../backend/routes/backup_noc.py) use the current administrator session and private no-store responses. The independent outage token receives only overall status, time and issue count in the `backups` field. The dealer API and public readiness response gain no backup data.

| Method and path | Contract |
| --- | --- |
| GET /api/backups/pulse | Enabled flag, heartbeat, compact revision and, for each source, when it was last checked and last answered (`checks`, #1499). A visible console checks every 30 seconds unless manual monitoring is enabled. |
| GET /api/backups/overview | Stored evidence, limits, active findings, recent feed and at most 750 events over 30 days. A truncation indicator accompanies a full window. |
| GET /api/backups/logs | Pages of 20, exact source, kind, outcome, run and time filter. A point also finds its earlier task starts. An attempt finds the matching outcome. Follow the returned cursor. |
| POST /api/backups/export | Filtered CSV up to 2,000 records. Oversized requests must be narrowed. Timestamps are UTC. The request is journalled before delivery. |
| POST /api/backups/controls | Recent strong authentication, administrator and security-operator grant, confirmed again under a user row lock. Reasons are a fixed vocabulary. Stale revisions and duplicate acknowledgements fail with conflict. |

## Security and recovery workflow

```mermaid
sequenceDiagram
    participant A as Operator
    participant B as TradeApp API
    participant C as Backup store
    participant D as Fixed verifier
    A->>B: Confirm a listed point
    B->>B: Lock and recheck identity and MFA
    B->>C: Check inventory, claim and record request
    C-->>B: Commit requested
    B->>D: Invoke one historical test
    D-->>B: Task accepted or uncertain
    B->>C: Append submission outcome
    D-->>C: Worker result through log collector
    A->>B: Review the run timeline
```

AWS permission for the optional operator is restricted to a single Lambda invocation. Its fixed task definition, network, container and historical verify command are supplied by the stack. The worker authenticates and restores into a disposable cluster. It cannot publish a new standby pointer in this mode. Railway snapshot creation has a distinct optional credential and is limited to missing or overdue configured volumes. There are no delete, in-place restore, rollback, cleanup or failover actions. Only the two explicit external actions may incur compute or storage charges. Throttles apply for 30 minutes after a committed request. Verify a timeout or ambiguous submission at the provider before another attempt. Background reads can also incur provider charges.

## Configuration and deployment

1. Land the recovery dependencies in order and review the [stack](../../infrastructure/recovery/stack.yaml). Deploy its worker image with structured logging. Keep schedules disabled until the recovery drill passes. No production rollout is implied.
2. After the normal operations schema, use the independent owner connection in OPS_DATABASE_URL to run `python -m scripts.database_roles prepare --backup` from backend. Switch to the runtime connection for `python -m scripts.database_roles check --backup`. The owner SQL grants the existing restricted API login USAGE on schema backup, SELECT, INSERT and UPDATE on backup.state and SELECT and INSERT on backup.journal only. Do not give it membership in an owner role. Run the restricted checks below. The deployment fingerprint includes the separate SQL file while the business migration record stays independent. Preserve the journal during rollback.
3. Provision explicitly scoped, server-side configuration. Keep action permissions separate. For a staged rollout start with controls disabled. Collector code only reads inventory, but Neon and Railway credentials may also allow deletion of branches, snapshots, volumes or backups. Keep separate Neon keys per project and restrict Railway tokens to development. A separate retry token does not narrow the inventory token’s powers. Set `APP_STAGE=development` and `BACKUP_NOC=enabled` only after grants are in place. Set the latter switch off and restart to stop the collector and its write endpoints.
4. Verify status, the heartbeat, collection gaps, timelines and the notification route on development. Match each reported point with provider history and confirm a controlled isolated restore. A failed run must remain in the journal after a retry. Repeat after broad role-grant changes.

| Server variables | Purpose |
| --- | --- |
| OPS_DATABASE_URL | Existing separate operations connection, with validated TLS and runtime grants. |
| RECOVERY_BUCKET, RECOVERY_ACCESS_KEY_ID, RECOVERY_SECRET_ACCESS_KEY | Existing development reader. Add the NocReaderPolicy output to the existing ApiReaderPolicy. CloudWatch metric reads are regional and cannot be scoped to just one bucket by that policy. |
| BACKUP_WEB_BUCKET | Development archive bucket for read-only frontend reports. |
| BACKUP_LOG_GROUP | RecoveryJobLogGroup output. |
| BACKUP_S3_FILTER_ID | Optional exact S3 request filter ID. The stack does not enable charged request metrics. |
| BACKUP_AWS_BILLING, BACKUP_SPEND_LIMIT_USD | Optional enabled switch and positive integer alert threshold. Requires billing alerts and OptionalBillingPolicy. Confirm account-wide visibility is appropriate first. |
| BACKUP_NEON_DB_PROJECT, BACKUP_NEON_DB_BRANCH, BACKUP_NEON_OPS_PROJECT, BACKUP_NEON_OPS_BRANCH | Explicit project and branch for each store. |
| BACKUP_NEON_DB_TOKEN, BACKUP_NEON_OPS_TOKEN | Prefer separate project keys. BACKUP_NEON_TOKEN is an optional common fallback. |
| BACKUP_RAILWAY_TOKEN, BACKUP_RAILWAY_BILLING_VOLUME, BACKUP_RAILWAY_REDIS_VOLUME | Project token and volume **instance** identifiers for the relevant environment. BACKUP_RAILWAY_RETRY_TOKEN enables the separately confirmed capture action. |
| BACKUP_DRILL_FUNCTION, BACKUP_DRILL_ACCESS_KEY_ID, BACKUP_DRILL_SECRET_ACCESS_KEY | Optional DrillFunction and dedicated principal with only DrillInvokePolicy. Never grant generic task launch or role passing to the API. |
| BACKUP_KIT_REPORT | Optional enabled switch. A separate writer supplies state/kit.json with version 1, kind kit, sealed true, at in Unix seconds and a normal recovery run identifier. |

Restricted runtime check, executed against the independent store after owner deployment. Expect true, true, true and false.

```sql
SELECT has_schema_privilege(current_user,'backup','USAGE'),
       has_table_privilege(current_user,'backup.state','UPDATE'),
       has_table_privilege(current_user,'backup.journal','INSERT'),
       has_table_privilege(current_user,'backup.journal','UPDATE,DELETE,TRUNCATE');
```

## Failure handling and operations

The [overview, total and progress ring](../../mobile/src/features/backups/Panels.tsx) share the same eight
[coverage rows](../../mobile/src/features/backups/model.ts). TradeApp database uses native Neon snapshots.
Offsite database copy and Photos & documents use the independent vault evidence. A native snapshot
cannot verify either offsite row. A fresh inventory with zero retained snapshots shows **No backups**.
**Off** means that the corresponding reader is disabled. The Neon status filter lists the two native databases.
AWS includes the offsite database copy and media. Frontend recovery uses the AWS archive of the Cloudflare release.

The [heartbeat](../../backend/routes/backup_noc.py) returns HTTP 200 with `enabled: false` for an administrator
when collection is off, without opening a database connection. A 404 on that request warrants checking the
deployed routes and [threat classification](../../backend/core/threat.py) before investigating storage (#1185).
A 503 with collection on warrants checking the independent database, schema and restricted grants.

The independent API cannot operate if its monitoring store is unavailable. Status isolates this failure from ordinary outage reporting. Acknowledgements do not clear evidence or suppress delivery. Critical conditions feed the existing incident path after distinct observations. Warnings remain visible. Inspect the provider timestamp and source status before using a cached reading. The check times on screen follow the pulse, so an unchanged source no longer looks unread. A missed reading keeps the alert-limits form open with what was typed; only Save waits (#1499). Do not treat deployment availability or a successful capture as restore evidence.

## Offsite diagnostics and recovery (#1286)

On desktop, open **Check now** next to the backup map or inside either Cape Town route. The application login inspects the PostgreSQL catalogue for the restricted backup role. The collector reads the copy, restore and verified receipts again. These checks cannot prove that the worker still holds working credentials or that a future upload will succeed. The last verified point and last verified restore stay visible if a later attempt fails. A database capture failure blocks the dependent media step. Reader and vault alerts stay separate even if the catalogue check times out. In Backup Logs, filter by Manual task launch and the request ID to check the copy and verifier launches. The collector reads those events from the recovery log group on its usual interval. A media failure after capture starts is a separate outcome.

**Review fix** shows the missing registered table or sequence grants and plan digest. A confirmed request records the actor and request ID in Backup Logs. An owner can approve that exact request outside the API for ten minutes using the [development runbook](development-recovery.md). Do not act on an expired request or a changed list. Check the journal for the outcome, run **Check now** again and confirm full read coverage and no writes. **Copy and verify** starts a paid development capture only after confirmation. Use **Test restore** to rehearse a retained point independently. A submission receipt alone never establishes recoverability.

The API retains the existing security operator check and recent authentication requirement. When the last passkey or authenticator code is over ten minutes old, the console asks for it on the spot and sends the change once more (#1499). It used to ask for a new sign-in. A cancelled check sends nothing and keeps the form as typed. A repair plan is shown only after the check: **Confirm it's you to review the fix** asks for it and reads the plan again. It rejects an invalid journal, stale heartbeat, unsupported action, unconfirmed plan or check older than two minutes. Repair requests and captures each have a 30-minute cooldown shared across replicas. A client losing its connection should inspect Backup Logs before trying again. The R2 simulation cannot submit either new action. See [diagnostic tests](../../backend/tests_docstore/test_noc_diagnostics.py).

## From a finding to verified recovery (#1289)

The [alert response](../../mobile/src/features/backups/response.ts) separates monitoring gaps, checks due, performance and recovery risks. Investigate shows what is affected, source evidence, first action and confirmation criteria even after acknowledgement. A change of problem invalidates the open action. The overview compares point age with the critical age limit and the last successful copy and scheduled restore durations with their own warning thresholds. These are worker timings, not an end-to-end service recovery promise.

Daily size and object counts each have a 72-hour window. A successful request read with a recent AllRequests sample covers request volume. Individual transfer and error series can be sparse and remain blank. A missing total for over 30 minutes prompts an activity and filter review. Missing chart data and chart access failures do not page Operations as failed copies. Vault failures and stale recovery evidence remain independently actionable.

Use the fixed source recheck for supported readers. Each read can incur provider request costs. The poll refreshes stored evidence, never the collector heartbeat. Research a stale collector independently. To check a newer frontend archive, open Development frontend recovery on main, choose verify and latest, then recheck web receipts. Match commit, digest and success before relying on the release. Deployment is separate. Only a recently authenticated security operator can see a registered reader repair plan. Reverting the client removes these controls. Revert the server only after removing source-specific clients to prevent a legacy general check being mistaken for a source refresh.

### Frontend archive and restore evidence (#1294)

A successful archive confirms that the release was copied and read back. It can clear an archive incident even while **Latest build awaits a restore test** remains visible. Only a passing test for the same commit and digest within eight days confirms recovery readiness. A missing, older or mismatched test cannot resolve a previous test failure. A failed isolated deployment stays a drill warning.

If Operations shows an earlier failure, compare **Last observed** with the archive time in Backup diagnostics. Recheck the web receipts. The collector normally checks every 15 minutes. Two distinct successful observations resolve the corresponding incident automatically. Refreshing the screen only retrieves the stored readings. Keep the last tested release available until verification succeeds.

## Reading the pulse (#1302)

One database statement reads the journal revision, latest non-claim state change and worker heartbeat from one snapshot. The heartbeat alone still leaves the revision unchanged. The disabled monitor skips the database. No backup or recovery action runs as part of the pulse.

## Verification and history

16 December 2026. Removed the retired deployment inventory from polling, status and alerts (#1174). The eight active coverage rows are unchanged. Photos and documents show the source and destination. The offsite archive includes brand assets, which are excluded from the standby mirror. While waiting for daily storage samples, the chart shows the last retention scan separately. Its archive and standby counts exclude some bucket overhead and must never fill missing CloudWatch samples.

[API and PostgreSQL tests](../../backend/tests_docstore/test_backup_noc.py) include access, source parsing, idempotent redelivery, alert lifecycle and CSV safety. Use BACKUP_TEST_PORT only on a disposable local cluster with the schema above and the restricted tradeapp_ops_app role. [UI tests](../../mobile/__tests__/backupNoc.test.ts) exercise SAST boundaries, freshness and retries. The [console](../../mobile/src/features/backups/BackupSurface.tsx) uses the dedicated React surface, account-scoped reads and no provider SDK on the device.

| Date | Change |
| --- | --- |
| 15 December 2026 | #1168 adds independent monitoring and operator evidence on the #1164 source base. Development activation remains separate. |
| 16 December 2026 | #1176 adds frontend report checks, incident timing and isolated drill warnings. |
| 16 December 2026 | #1185 distinguishes a disabled collector from a routing failure or an unavailable monitoring database. |
| 16 December 2026 | #1197 documents the sealed configuration receipt and its limits. |
| 16 December 2026 | #1190 separates Neon snapshots and offsite recovery in the coverage table, progress ring and provider filters. |
| 17 December 2026 | Separated monitoring gaps from recovery risks and documented source rechecks and timing targets (#1289, [PR #1291](https://github.com/seantunley/tradeapp/pull/1291)). |
| 17 December 2026 | A recovered archive clears its incident while a restore test for the new build stays visible (#1294, [PR #1295](https://github.com/seantunley/tradeapp/pull/1295)). |
| 24 December 2026 | The console asks for the passkey or code in place, also before it shows a repair plan (#1499). Only that paragraph was checked. |

## Review and operation · #1168

A malformed workload line counts as rejected and raises a warning. Other events and the completed cursor still commit. A failed final journal write after an external action leaves the initial request and logs its reference. Reconcile it with provider history before repeating any action. A dedicated 14-day log group captures Lambda failures. The first billing sample can be pending early on the first UTC day.

Restore time defaults to a warning at ten minutes and critical at eighteen minutes, below the twenty-minute job deadline. Tune these once development timings are available. Receipt-only timestamp changes do not advance the pulse revision. Privilege checks still run on acquisition so a grant change cannot silently weaken journal protection.

## Frontend archive collection and alerts (#1176)

The web collector reads a dedicated Cape Town S3 bucket every 15 minutes when `BACKUP_WEB_BUCKET` is set. The AWS archive is the frontend recovery row. Retired provider rows remain historical and cannot raise new incidents. The pinned overview includes the configuration kit and the new frontend row. No frontend action is sent to the database verifier.

Use the WebReportsPolicy output of the development web identity stack for the existing dedicated reader. In the frontend archive bucket it lists only `reports/` and gets only `archive.json`, `verify.json` and `deploy.json` under that prefix. The role needs no access to ZIP files, site assets, write operations or the release pointer. The provider reads at most ten listings and three 2 KiB receipts per poll. A truncated listing, unexpected action, invalid source time, oversized body, impossible count or malformed identifier leaves evidence unavailable.

The collector stores the last reported release count, commit, digest and file count with distinct test and deployment outcomes. Receipts are snapshots. Several runs between polls can replace one another. The journal records observed events with deterministic identity keys. The last deployment attempt may describe a failed candidate. It does not identify the current live site. Compare against GitHub job history after missing or cancelled workflows.

An archive or verification failure, or either job left started beyond 20 minutes, raises a critical alert. Two distinct failed polls within 30 minutes confirm the Operations incident. Two distinct good readings clear it. A failed or stalled drill on the isolated recovery site is a lower-priority warning. It neither obscures an archive or verification issue nor prevents confirmed recovery. Missing verification, a test older than eight days or a release mismatch generates a warning. An operator can open the fixed GitHub Actions workflow through frontend details, choose main and run verify on latest. GitHub separately enforces run permissions. Confirm a matching digest at the next poll. A passed archive test verifies files only. Test authentication and API access separately in the isolated site before directing users there.

## Interactive map of development backups (#1224)

16 December 2026. The [overview](../../mobile/src/features/backups/BackupMap.tsx) shows eight [routes](../../mobile/src/features/backups/routes.ts). The shared TradeApp database tile opens both options. Selecting a destination or its timestamp opens its evidence, provider details and logs. On a phone the two database routes have separate source tiles. Backup coverage opens the 14 or 30 day SAST journal. Gaps mean no recorded event in the returned history, which can be limited to 750 events.

The [overview layout](../../mobile/src/features/backups/BackupSurface.tsx) keeps Current backups, Last verified point, Restore test and Deduplication savings above the map. At 1240 CSS pixels and wider, Needs attention sits to the right of the map. On narrower screens it follows the map. It shows the first unacknowledged finding or the first acknowledged one when all are acknowledged. The recommendation, investigation and log controls are available without expanding the CloudWatch and recent activity panel. The [map styles](../../mobile/src/features/backups/mapStyles.ts) adapt the route columns to the space available inside the map.

```mermaid
flowchart LR
    A["TradeApp database"] --> N["Neon snapshots"]
    A --> C["Joint encrypted copy"]
    R["Cloudflare R2"] --> C
    C --> V["Cape Town archive"]
    V --> T["Isolated restore and mirror check"]
    O["Operations database"] --> P["Operations snapshots"]
    D["Billing PostgreSQL"] --> B["Railway database volume backups"]
    K["Billing Redis"] --> L["Railway cache volume backups"]
    F["Cloudflare frontend build"] --> W["Cape Town release archive"]
    S["Selected app settings"] --> E["Encrypted recovery kit"]
```

The admin overview and revision pulse remain the only data inputs. Each arrow shows successful capture time and age in SAST. For the joint copy, the protected point drives the age limit and the arrow shows completion. The database and media share restore proof. Media also requires archived and mirrored objects. Blue indicates a native capture. Green refers to the specific check shown, including a matching frontend test within eight days or a sealed kit receipt. A receipt alone cannot establish application recovery. The map separates missing snapshots, stale evidence, denied access and disabled collectors. Automatic monitoring marks the routes as last known when the heartbeat goes silent. A server pulse ahead of a slow display clock stays valid. Manual mode checks the heartbeat against the overview time and shows the snapshot age. The routes retain their recorded status while idle. Changes pause after four minutes without a current heartbeat. Failed reads and snapshots collected with a stale heartbeat still show last known. Current backups counts the same recorded routes as Backup coverage, using the latest heartbeat in automatic mode. During a pause, the card shows Unconfirmed in grey and withholds the count. The overview and wall show the leading finding outside the map in a banner unless Needs attention already displays it. In that case the panel retains the link to all findings. Both prefer unacknowledged findings and fall back to the first acknowledged one. Red indicates missed limits or critical findings. Amber requests review. The R2 simulation clears on refresh, navigation, loss of eligibility or a new overview reading. Only the operator can restart it. It never changes stored evidence, counts in the coverage menu, alerts or controls.

The [provider readers](../../backend/core/backup_providers.py) can add an optional `data.location` city to an existing reading. The source is Neon project `region_id` or the Railway volume instance region. These fields describe the running resource. The location of managed snapshot storage is unspecified. A single Neon branch schedule with whole-day retention supplies `data.retention_days` independently of point-in-time history. Unknown locations and ambiguous retention are omitted. If the optional Railway field is rejected the reader can fall back once to its original read. Capture mutations never use this fallback.

No new permissions, tables, jobs, device polling or provider keys are required. After deployment check the next provider readings, compare the two native databases with their branch schedules and confirm the volume locations against Railway. Older readings remain usable without a city. Reverting the overview and optional metadata restores the previous presentation without touching history or backups. See [region and fallback tests](../../backend/tests_docstore/test_backup_regions.py) and [route, threshold and simulation tests](../../mobile/__tests__/backupRoutes.test.ts).

## Independent billing recovery in development (#1227)

16 December 2026. The billing trial can protect PostgreSQL and Redis without native volume snapshots. Each engine has its own copy, clock, restore result and incident signal. The two captures are consecutive. They do not represent an atomic application checkpoint.

```mermaid
flowchart TD
    P["Billing PostgreSQL"] --> D["Logical database dump"]
    R["Billing Redis"] --> M["RDB snapshot"]
    D --> A["Seal each archive on the private network"]
    M --> A
    A --> S["Private Cape Town bucket"]
    S --> G["Disconnected PostgreSQL restore"]
    S --> K["Disconnected Redis restore"]
    G --> C["Compare table contents"]
    K --> L["Validate keys and expiry"]
    C --> V["Database receipt"]
    L --> W["Cache receipt"]
    V --> N["Backup NOC collector"]
    W --> N
```

### Deployment and access

- Generate the Cape Town stack with [stack.py](../../infrastructure/billing-recovery/stack.py). Provide the existing development recovery report bucket. CloudFormation creates a separate private, versioned archive bucket, a retained RSA wrapping key, a deposit identity with conditional create permission, and a single concurrent verifier. Start with the rule disabled. The stack contains no access keys.
- The isolated billing trial has a private one-shot Debian Bookworm service with no exposed port or shared data volume. Use [run.sh](../../infrastructure/billing-recovery/run.sh) as the start script and [capture.py](../../infrastructure/billing-recovery/capture.py) as the fixed script variable. Use service references for the Lago connection, the database private host and the Redis private host, port and password. Treat this job's edit access as sensitive. Source credentials can carry write privileges. The export uses read-only PostgreSQL transactions and a Redis replication snapshot. A snapshot can temporarily increase database memory and disk activity.
- Set the public wrapping key, dedicated archive bucket and create-only credential using the [configuration register](../architecture/configuration-register.md). Each run uploads two independently identified objects. Each object has a fresh AES-256-GCM key and nonce, RSA-OAEP-SHA256 key wrapping, and authenticated bucket and path. The uploader requires create-only writes, checks the server SHA-256 response and requests S3 encryption. The current object expiry rule is 30 days. Noncurrent versions expire after one more day. This is a lifecycle policy, not a legal hold.
- Run the export, then start the [verifier](../../infrastructure/billing-recovery/verify.py) on the new archives. After both tests pass enable the daily rule. Railway exports at 02:20 SAST and AWS verifies at 02:50 SAST. Both are UTC cron schedules. The verifier accepts a new object up to six hours old, limits each payload to 64 MiB and fails a truncated listing. Review this development size limit as usage grows. A daily full export incurs network, storage, encryption and build charges.
- Pass reviewed Linux amd64 manifest digests for `getlago/postgres-partman:15.0-alpine` and `redis:8.2` as `PostgresDigest` and `RedisDigest`. Both must be `sha256:` plus 64 lowercase hex characters. The [stack generator](../../infrastructure/billing-recovery/stack.py) embeds the [wheel lock](../../infrastructure/billing-recovery/requirements.txt) for Python 3.12 on Linux x86-64. Review every wheel hash against PyPI before updates. Both dump sessions force UTC. Update the private job's capture script as well as the verifier and use a fresh export for the first comparison.
- The verifier has no Railway credentials. It reads and decrypts billing archives and writes two receipts in the existing development recovery bucket. The [receipt reader](../../backend/core/recovery_status.py) uses `RECOVERY_BUCKET` and the recovery credential. The [recovery stack](../../infrastructure/recovery/stack.yaml) defines a broader `ApiReads` policy that already includes `state/*` and standby objects. Do not attach that policy to the dedicated console reader.
- In development the existing IAM user `tradeapp-dev-web-reports-reader` has the [web identity stack](../../infrastructure/web-recovery/identity.yaml) managed policy `Reports` both attached and set as its permissions boundary. The user and those associations are managed outside CloudFormation. The `tradeapp-dev-web-identity` output is `WebReportsPolicy`. The user's inline `TradeAppDevRecoveryEvidenceOnly` policy covers prior evidence and `TradeAppDevBillingReceipts` grants GetObject on exactly `state/billing-offsite.json` and `state/redis-offsite.json`. These redundant grants cannot exceed the boundary. The two billing object ARNs in `Reports` refer to the recovery bucket, separate from the frontend reports bucket. No archive read or decrypt grant is needed for the console.
- Supply the recovery stack outputs `RecoveryBucket` and `RecoveryJobLogGroup` on each identity stack update. Check that the boundary ARN is unchanged and simulate both receipt reads and denial on an encrypted archive before rollout. Enable `BACKUP_BILLING_OFFSITE=enabled` only in the development API. No schema change is required.

### Evidence and operation

Every 15 minutes the existing billing and redis source checks read [bounded status receipts](../../backend/core/backup_billing.py). The collector binds target, version, timestamp, stage and point before accepting results. The approved status projection includes the point time, copy time, restore time, opaque run reference, aggregate row or key counts, and optional native inventory and location. Provider responses, row values, queue contents and connection data stay out of the journal. The two paths replace the native destinations on the map in this mode. Volume counts remain visible separately. Native retry is disabled. The original Railway age limits still apply to the capture point. A new test of an older point never renews its age.

The verifier runs disposable database engines without a network, application processes or credential mounts. PostgreSQL restores the archive in one transaction, checks the application schema, then compares the multiset of row hashes for every exported COPY section with a new dump. Redis checks the RDB checksum, starts an isolated server and reconciles the loaded and expired counts against the snapshot. A healthy receipt requires a completed restore. This does not exercise invoices, connected applications, email delivery or queue replay.

If a pinned image cannot be pulled, the verifier reports `prepare` and `unavailable` for that engine before fetching or decrypting the payload. The copy remains captured. The console warns that the test could not start, and Operations receives neither a failure nor a recovery for that warning. The point still ages into a critical overdue alarm. Check the digest, registry availability and pull limits, then rerun verification. Each engine is handled independently.

No fresh archive produces a failed copy receipt. A failed decryption or reload preserves the capture entry and records a failed restore. Missing or malformed reports remain unavailable. A verifier that fails before reporting leaves the last point ageing towards the configured thresholds. Inspect the private export logs and AWS build status first. Preserve the previous verified point. To retest after the six-hour window, run a fresh export followed by the verifier. Check both journal entries and the incident lifecycle. See [collector tests](../../backend/tests_docstore/test_backup_billing.py) and [route tests](../../mobile/__tests__/backupRoutes.test.ts).

For manual recovery, fence the billing writers, workers and external integrations. Select each verified point separately. An authorised recovery operator must fetch the exact encrypted object and use its original bucket, path and wrapping key. Restore into disconnected replacement engines using the same versions and checks as the verifier. Restore roles, connection settings and application keys separately. Reconcile the invoice ledger, queued work, expired keys and already completed actions before any manual cutover. Never attach a restored queue to running workers automatically.

To roll back the display, unset the development switch and redeploy the reviewed API. To suspend protection, disable the two schedules, revoke the deposit credential and remove both billing object ARNs from the managed policy and the inline billing grant. Preserve the private bucket and key while any retained points are needed. Neither action changes a source volume.

## Read and display performance (#1444)

The backup timeline reuses separate day and minute formatters across refreshes. The existing two-hour shift and UTC display zone keep timestamps independent of the operator device. This display change leaves backup polling and retention unchanged.

## Revision history

| Date | Version | Change |
| --- | --- | --- |
| 2026-12-15 | 1.0 | Initial monitoring reference (#1168). Later unnumbered entries remain under [Verification and history](#verification-and-history). |
