# Disaster recovery and restoration runbook

## Development hosting on 31 December 2026

The source of truth for development writes is Cape Town. The daily job keeps encrypted copies in AWS and Neon Frankfurt. A separate restore verifies four databases, Lago Redis and every file hash. Railway Amsterdam retains a cold copy and requires manual recovery. Restore recent data and fence the prior writer before routing dealers. Production failover and recovery time have not been demonstrated. Check weekly drill freshness separately from archive age. The [operator receipts](../modules/aws-development.md#independent-recovery-evidence) for key custody and cold recovery expire independently. A clean host rebuild remains open under [#1657](https://github.com/seantunley/tradeapp/issues/1657).

[Current architecture, verification and recovery](../modules/aws-development.md) · [#1653](https://github.com/seantunley/tradeapp/issues/1653)

## Development recovery during a renewal window (#1672)

On the Cape Town host, a renewal warning can remain open during a later backup or worker failure. The [development monitor](../../backend/core/aws_development.py) gives recovery failures precedence. If an issue changes from certificate renewal to a development check failure, inspect the private backup, restore and worker evidence first. Recover the affected service and verify fresh readback. A return to `renew` means the service checks have recovered but the operator still needs to check the two pinned identities. Follow the [rotation and rollback procedure](../modules/aws-development.md#deployment-and-rollback) and wait for a fresh observer report before confirming full recovery. Keep identities out of issues and logs.

## Earlier reference and implementation details

## Give Cover vehicle details (#1454)

The Give Cover change uses existing tables and requires no data migration. After rollback, older cards omit the opening revision and the phone waits for live detail. During recovery compare [the combined read and ordinary cursors](../../backend/tests_docstore/test_cover_opening.py) with synthetic data. Confirm that a withdrawn vehicle is refused, certificate access follows the current offer and repeated view writes leave a single audited record.

## Recovering recon costs (#1414)

Restore submissions, suppliers and `recon_costs` to the same recovery point. Compare a completed vehicle’s line revisions and actual costs with workshop invoices before relying on summary totals. Verify the review queue separately. Let expired research claims lapse and require a fresh request for missing work to avoid replaying a charge. See [recon estimates](../modules/recon-estimates.md).

## Verify monitoring settings after restoration (#1166)

On the isolated restored system compare the `operations_settings` document with id `thresholds` and its revision against the last expected change before the restore point. The desktop Thresholds page distinguishes custom workflow pairs from inherited API values. A missing override is valid. Check the operator's recent change history for deliberate resets before recreating a setting. A restored audit trail and working display do not prove that the independent incident store or webhook works. Verify those paths separately before relying on notifications. Do not send test alerts to a live receiver from a recovery exercise. The [Operations reference](operations-control-centre.md) describes the snapshot and audit contracts.

> **Historical baseline — 9 December 2026; not yet re-verified against current main (12 December 2026).** Do not treat this reference as a current deployment or business-rule certification. Reconciliation is tracked in [#909](https://github.com/seantunley/tradeapp/issues/909).

**Living reference — v3.0 | 2026-12-09**  
**Inspected baseline:** [main @ 7f4dd8cc](https://github.com/seantunley/tradeapp/tree/7f4dd8cc5cb00583186e71567c43f6e9a03ce164). Code and repository evidence only; no live configuration or test certification. Proposed controls are explicitly identified. See [maintenance index](technical-reference.md).

**Runbook draft — not a completed recovery drill.** Existing [HA plan](ha-plan.md) and [hosted record](hosted-development-2026-12-04.md) remain authoritative for known infrastructure.

```mermaid
flowchart TD
  I[Incident declared] --> C[Contain writes and preserve evidence]
  C --> P[Choose consistent recovery point]
  P --> D[Restore PostgreSQL]
  P --> R[Restore R2 objects]
  P --> K[Recover keys from protected escrow]
  D --> V[Isolated validation]
  R --> V
  K --> V
  V -->|Pass| S[Controlled cutover]
  V -->|Fail| P
  S --> M[Monitor and reconcile]
```

1. Identify affected service, timeline, owner and whether credentials are compromised. Keep production writes contained when consistency is uncertain.
2. Establish recovery point using DB history and object availability; preserve originals and restore into isolated infrastructure.
3. Recover key ring and signing credentials through authorized secret access, never from public Git. Revoke compromised keys as appropriate without losing decryption access.
4. Recreate service configuration from provider settings and [deployment foundation](../deployment/development-foundation.md); verify origins, TLS and application version.
5. Validate catalogue, record counts, constraints, manifests, sample decryption, audit integrity, tenant separation, health and synthetic end-to-end trading.
6. Approve cutover, reconcile transactions and queued notifications, monitor errors and record measured recovery times. Roll back if validation fails.

| Evidence required before claiming DR ready | Status |
| --- | --- |
| Provider backup retention, PITR and R2 recovery coverage | Retained history was inspected; detailed recovery settings private; independent backups and object coverage unverified |
| Offline key escrow and authorized recovery access | Unverified |
| Measured RPO/RTO and restore exercise | Unverified |
| Reconciliation of database and object recovery points | Unverified |
| Written incident owner and cutover authority | To confirm |

Update after topology, storage, key, backup or restore changes. No provider settings or real recovery operation changed by this document.


## 2. Recovery dependency and credential register
| Dependency | Recovery material (private escrow, not Git) | Verification |
| --- | --- | --- |
| GitHub | Repo, default branch, release commit, access recovery | Clone immutable revision, verify source/build integrity |
| Railway | Project/environment/service IDs, source/watch paths, CPU/memory, build/runtime, health path, variables | Recreate in isolated environment; compare hosting snapshot |
| Development web | GitHub export, Cloudflare gateway, static Worker, AWS S3 archive | Check matching digest, restore in isolation, test the API origin and login |
| Neon | Project, branch, region, version, endpoint type, roles and backups, DATABASE_URL/DB_NAME | Restore isolated branch, compare schema and roles |
| Cloudflare | Zone, DNS records, Worker source/routes, WAF/rate rules, bypass/origin secret | Recreate in isolated route, verify positive and negative routing |
| R2 | Private bucket, jurisdiction, object inventory, access token, lifecycle | Recover objects matching database recovery point |
| Keys | FIELD_ENCRYPTION_KEY ring, MFA_ENCRYPTION_KEY, JWT signing keys, the audit seal key and every earlier one, PDF signing material, public PDF secret | Validate decrypt/signature on synthetic samples; maintain key history. The [key check](deployment-and-release.md#protected-data-rollout-and-rollback-14-december-2026-362) shows which listed record keys the database and the stored files still need (#1499); it can't look inside backups. After files were moved to a new key, a recovery point from before still needs the earlier one, and one from after needs the new one: the recovery verifier's own copy of the key list must hold both |
| Suppliers | KREDO/OutVIN/other provider credentials, callback configuration, quotas | Verify with sandbox/approved test and reconciliation |
| Notifications | Web Push VAPID key/contact, APNs/FCM credentials, email/SMS provider config | Re-register/reconcile devices if keys changed |

Read [configuration register](configuration-register.md) for all names, [hosting snapshot](hosting-configuration-2026-12-09.md) for observed configuration. Actual secret recovery access must be tested through approved custody; public repo cannot be a recovery vault.

## 3. Recovery scenarios and sequencing
```mermaid
flowchart TD
 I[Incident] --> D{Affected dependency}
 D -->|Frontend| F[Verify archived export or roll back static Worker]
 D -->|API| A[Rollback compatible Railway revision]
 D -->|Database or media| B[Contain writes and isolate restore]
 D -->|Credentials| K[Revoke and rotate compromised access]
 B --> R[Reconcile DB and R2 and key versions]
 F --> V[Validate]
 A --> V
 R --> V
 K --> V
 V -->|Pass| C[Owner-approved cutover]
 V -->|Fail| H[Keep isolated and investigate]
```
- For a frontend failure, compare the Cloudflare release with the last known good export. Roll back the static Worker or test the [AWS copy](../modules/web-recovery.md) in isolation. Confirm API compatibility, service worker updates and cache behaviour.
- API failure: compare actual deploy SHA, logs and readiness (a `readiness` log line names the check that failed, #1576); rollback only if previous app supports current schema and media flags. Do not change data as part of a code rollback.
- Database loss/corruption: suspend writes, establish last known-good time and suspected bad transactions, restore branch separately, preserve damaged branch for evidence. Reconcile objects and outbox before enabling writes; avoid duplicate external charges.
- R2 loss: restore object inventory or retained DB copies only after manifest reconciliation. Missing objects cannot be repaired by PostgreSQL PITR alone.
- Account/secret loss: recover provider access and protected escrow, revoke compromised sessions and credentials, preserve old decryption capability under controlled access.
- Edge failure: verify origin route and protection, restore Worker version and rules; bypassing Cloudflare is a security decision requiring owner approval.

### Checking an isolated media copy (#277, 14 December 2026)

Recovery remains a go-live prerequisite. The development deferral stands. The following check works entirely on an existing local copy. It cannot create a backup, restore a service, send messages, change a store or authorise cutover. Synthetic test results do not establish actual recovery times or backup coverage.

For an authorised exercise, prepare a private, read-only directory outside the source tree. Use one consistent recovery point. Provide one file per collection, including empty collections, with an independent trusted JSON object of expected counts. Its keys must exactly match the collection names below and each value must be a non-negative integer. Do not derive the expected counts from the copy under test.

| Collections | Minimum information to retain privately for this check |
| --- | --- |
| `dealerships`, `users`, `submissions` | Record ids, `dealership_id` and `dealer_id` where present, user role, optional `dealership_ids` and submission report file references |
| `submission_media`, `user_media`, `photo_uploads` | Ids, nested manifest entries and pending thumbnail keys |
| `submission_drafts`, `advertising_slots`, `vin_report_orders` | Ids, server-managed media fields and all `result_data` file references, including orders without a report type |
| `stored_documents`, `trash`, `photo_blobs` | Stored PDF descriptors, sizes, hashes and owner references, recoverable bundles, and local blob bytes if present |

Use `<collection>.jsonl` with one raw document per line or one `<collection>.json` array. Each line or complete array is limited to 128 MiB. Choose the line format for large collections. Omit unrelated personal fields. For private object copies retain the exact relative names under `objects/photos/` and `objects/documents/`. Individual object files are limited to 32 MiB. Symbolic links are refused. The checker reads `FIELD_ENCRYPTION_KEY` only from the process environment. Supply historical keys through approved secret handling when the copy includes encrypted files.

From `backend`, run `python -m core.recovery_check COPY --counts COUNTS --media postgres` to verify the database media copy. Choose `--media objects` to verify local encrypted photo objects independently. Check both when both are required. Stored PDF pointers always require their matching local object, even in database mode.

Review the aggregate `observations` separately. A former loader, a move between dealerships or an older submission without a dealership can prevent a historical comparison. Current group membership may also be missing from a raw export. None of these observations proves damage or grants access. Unknown explicit dealerships, missing document parents and conflicting document ownership still count as `problems`.

Exit 0 covers only the selected counts, references, file authentication and hashes. Exit 1 reports mismatches or missing evidence. Exit 2 indicates an incomplete check, including unreadable input. Keep the aggregate result, source revision, chosen recovery point, measured times and remediation decisions in the private drill record. Investigate failures in isolation and repeat from the original evidence. The checker cannot establish database constraints, full application access, unreferenced object coverage, inline legacy content, signature trust, historical key custody or continuity of pending work. Complete the remaining acceptance checks below.

### Observing sign-in after recovery (#962)

Use a dedicated test identity to complete sign-in and inspect the returned province and available dealerships. When comparing the first request with later attempts, treat local counters as empty after a restart. Compare a successful sign-in with an independent audit event and verify that operator-only timings contain no account data.

## 4. Recovery acceptance and drill record
| Test | Pass criterion |
| --- | --- |
| Schema/indexes | Physical catalog and required unique rules match expected revision |
| Data | Aggregate counts, reference uniqueness/counter continuity, tenant ownership checks |
| Media | Manifest-to-object reconciliation, synthetic original/display/PDF decrypt |
| Authentication | Active/inactive account and MFA/passkey recovery, cross-tenant denied |
| Business | Synthetic submit, cover, deal, stock and document workflow |
| Outbox | Pending/dead events reconciled; prevent unwanted real messages |
| Audit | Historical seal verification and new change records |
| Edge | Direct-origin denial where configured; valid health/public routes |
| Cutover | Confirm DNS/Worker routes, provider IDs and rollback plan |

Record incident/drill date, start/restore/cutover times, chosen recovery point, actual data-loss interval, measured RTO, RPO, owner, failed checks and corrective issue. Define RPO/RTO with owner before commercial launch; no values are measured here. No destructive restore or credential rotation performed. Neon history and deployed Worker source inspected; independent backup, direct bucket configuration and runtime origin enforcement remain unverified.


### Loss of database timing evidence (14 December 2026, #112)

`DatabaseMeter` belongs to one API process. A replacement server starts with empty
histograms and empty recent connection and acquisition failure lists. The operations
collector never persists them, so a database restore cannot recover them. Record the
observation and process start times privately before a planned restart. During an
outage the operator endpoint may itself lose authentication. Use external probes and
the readiness checks in the recovery drill to establish the time service returned. In economy mode (development) a good readiness answer is reused for six hours (#1577), so restart the API or open the Operations diagnostics for a fresh one.

### Market checks after a restart (#982)

The list of active catalogue queries and fifteen minutes of phase timings live only in process memory. Expect both to start empty. Use a synthetic submission in an isolated test and keep external retrieval disabled. Check the link response, refusal for another dealership, and absence of catalogue work on the disabled path. Do not replay searches to rebuild a timing history.

## Cover Certificate recovery (#1379)

Private certificates are not stored or restored as personalised PDF objects. Recover the underlying submission, active cover, dealer identity, report inputs and media, then verify an authenticated download on the restored environment. Confirm that an ineligible or revoked cover cannot download and that the authorised download audit is recorded. Do not create a new supplier order to regenerate the certificate. Owner stored documents retain their existing backup and recovery procedure.

## R2 recovery dependency

EU-jurisdiction destination historically corroborated; details private. Recover bucket in appropriate jurisdiction, restore encrypted bytes and object names, coordinate field encryption key restoration and PostgreSQL references, then verify hashes/decryptability. Provider lifecycle and lock rules, current object inventory and independent backups remain unknown; no recovery drill performed. Do not create replacement bucket merely because default-jurisdiction API returns 404.

### Recovering interrupted media writes (#923 and #925)

After an interrupted batch, restore database references and sealed objects together. [Photo writes](../../backend/core/photo_store.py) for uploads, submissions and re-submissions first record a short-lived hold row in `photo_uploads` (id `hold-…`) under the sweep lock, then store the files with no lock held, then take the lock again only to swap the references and delete the hold (#923). Every sweep keeps the keys a hold names, so files written during an interruption survive until the hold expires. A failed write releases its hold. If a hold has expired before the swap, the write stores its files under the lock as before. Recovery checks and the R2 certification snapshot skip hold rows, so a restore taken mid-write may contain a hold that simply expires. A database rollback can still leave unreferenced physical objects in private storage. Use the existing reference-aware sweep after reconciliation. A key may also belong to another record, a staged upload or a trashed car.

Verify both a fresh build and a stored download against synthetic media. A stored PDF can pass its integrity check without reading any source images. A download can serve any kept version whose fingerprint matches, not only the latest, so check the older versions of a car too (#1649). A fresh build on the manifest path also checks the referenced originals. Investigate a missing or mismatched original before treating the recovery as complete. The profit analysis PDF is gone (#833), but stored copies of it that already exist stay in `stored_documents` rows, and nothing serves them.

## Restoring an independently anchored trail

Isolate the restored database from production writers. Restore the owner and application grants, run the [restricted login check](database-architecture.md#separating-schema-ownership-from-runtime-access) and retain every signing key needed to verify history. Compare against an anchor obtained independently before recovery. Never overwrite the independent evidence or publish a head from the recovery copy. Exclude all five `AUDIT_R2_*` settings from recovery copies before startup. Inspect the [retained history](audit-and-logging.md#daily-fingerprints-in-development-641) separately using read-only access. A valid but older chain can still lack signed history. If the restored head is behind the latest retained seal, preserve both copies and reconcile the missing interval before switching traffic.

## Provider evidence boundary

Dated provider observations are summarized in the [database](neon-live-catalog-2026-12-09.md), [edge](cloudflare-live-configuration-2026-12-09.md) and [hosting](hosting-configuration-2026-12-09.md) public-safe summaries. Actual settings and identifiers belong in private evidence; current verification is outstanding.

## Restoring inspection evidence (#965, #1012, #1033)

Include a vehicle with a Detailing mark and a saved service photo in the existing isolated restore check. Verify that the restored service key still matches its photo slots and priced recon row and that a manual Valet charge is counted once.

After restoring a newer inspection, confirm that tyre and rim slot IDs resolve separately, the tread and Other descriptions survived and the mechanical cost appears once. Use a server that understands all 52 part IDs. Restore the eight selector illustrations with the client release.

Restore the matching server, the map JSON and all three WebP illustrations. Restore the submission, its `submission_media` manifest and the private objects together. Compare `panel_photo_ids` against the manifest and retrieve an original and a later addition through the owner account. Confirm a new report shows the findings while leaving the photos private.

## Sessions after a restore (#714)

Every request checks the sign-in's row in `session_families`. After a restore to an earlier point, anyone who signed in
after that point has no row and must sign in again. A sign-out made after that point is lost too, so its token could work
until that row's own end, at most one idle window after the recovery point (up to 12 hours for a phone, #1553). If the restore follows a stolen account or
key, also end all sessions: set a new `JWT_SECRET` and do not keep the old one in
`JWT_PREVIOUS_SECRETS`.

## Regional invitation storage at startup

After restoring regional accounts, verify that [startup](../../backend/core/startup.py) can initialise password_resets before testing invitation recovery. A manager whose link expired can request password recovery for the original account. Check that the account remains unassigned until an administrator confirms access.

Before testing invitation or password recovery after a restore, check the email provider under Notifications in the cockpit: every email goes through it ([#1297](https://github.com/seantunley/tradeapp/issues/1297)), and nothing is sent while the layer is off, sending is paused or email is switched off.

## Recon link recovery (#609)

Recover the original bytes, display objects, manifest line stamps and corresponding submission together. A client link is a temporary session grant. Obtain fresh links after recovery and test the authorized image and its conditional GET. A line moved to a different position or carrying inline replacement photos must not resolve its displaced image. [Binding tests](../../backend/tests_docstore/test_recon_photos.py) cover the fallback and revocation cases.

## Notification settings after a restore (#866, stage 1)

Cockpit-installed mail and SMS credentials are sealed with `FIELD_ENCRYPTION_KEY`. Restore that key ring with the database, or the provider shows `unreadable` and is paused; it never falls back to the Railway variables on its own. Pause dispatch before releasing a restored queue. Then compare `uncertain` deliveries with the mail server's log (by `Message-ID`) and the SMS account, before any admin action. The outbox row and its delivery share one attempt count, and an outbox row marked `dead` has closed its delivery (#1038). So after a restore, an open delivery whose outbox row is dead or missing (or a count that differs) means the two tables came back from different points: settle it by hand.

## Recon photo uploads (#1029)

A recon photo added but not yet submitted exists as a `photo_uploads` row and its stored copies. Restoring to a point before the upload loses that row. The server then refuses the submission with a message to add the photo again, and the app sends the photo itself once. Nothing is saved with a missing photo. After submission the manifest names the copies, as for any recon photo.

## Rebuilding the Operations view (#1043)

After failover, expect a new process identity, partial chart windows and no comparison until enough complete minutes accumulate. Workflow and file storage counters, console transfer estimates and the Worker response cache live only in memory. They need no restore. Recover the independent operations store through its existing procedure and reconcile incident acknowledgements there before retiring a stopped server.

A configured backup reporting address only proves that a setting exists. Confirm a successful restore separately. If the Worker panel is blank after a recovery, verify its three backend settings against the target account. Missing analytics must never block readiness, logins, storage reads or the incident collector.

## Interpreting the wall during recovery (#1050)

Check the timestamp and server identity before using a [wall reading](../../mobile/src/features/operations/wall/readings.ts) as incident evidence. A failed refresh preserves the last reading. Pausing the display stops polling. Both conditions prevent acknowledgement from that display. Resume and obtain a fresh snapshot before acting. A missing operations store means shared incident history and actions are unavailable, even if this API instance is still returning local readings.

Verify the affected dealer journey from outside the affected service and confirm the shared incident state separately when the store is available. An empty interval, an acknowledgement, an unavailable analytics feed or a change of API instance cannot establish recovery. No restore, failover or backup operation runs from the wall.

## Restoring development Worker monitoring (#1155)

After replacing a development API, confirm the intended stage before restoring the test script and read-only analytics configuration. Compare one completed minute of traffic and screening decisions after benign activity. Early gaps may reflect reporting delay or the restart. These optional counters carry no customer state and require no database restore. If a release affects traffic, roll back the Worker separately using its deployment history and check both health responses. Record the time range of any gap.

For commercial recovery, keep the development binding out of the replacement. Restore the approved hostname and verify zone analytics through the [production checklist](deployment-and-release.md). Never treat the test counters as proof that firewall protection recovered.

## Recovering security monitoring (#1053)

Restore access to the original application audit, threat and finding tables before relying on the security wall. Replay has no independent store and cannot recover deleted events. Check read status, clock and retention in the restored environment. Confirm the zone and hostname separately before restoring optional credentials. Keep cloud signals disconnected if the restored hostname differs. Correlation aliases can change after recovery. Confirm outstanding work against the register and test delivery through approved channels before trusting notice status.

See the [Security NOC implementation and activation guide](../modules/security-noc.md). Hosted verification remains open under #1057.

## Checking the NOC after API replacement (#1060)

The [provider timestamps](../../backend/core/ops_telemetry.py) and [web route peaks](../../backend/core/ops_inbound.py) live in each API process. Restarting, rolling back or switching replicas can clear or change the displayed history. Restoring a database backup does not recover these readings. There is no replay step.

Check the instance identifier and window completeness before comparing readings. Confirm that an ordinary web request appears on the same instance, then check the next authorised supplier transaction for a new last-success time. Avoid placing a paid report order to populate a quiet row. Verify outstanding CarTrust delivery separately through the callback records. An HTTP success for the order alone cannot establish that the report arrived.

## Recovery of billing monitoring (#1066)

Recover the business ledger through the existing recovery process. Compare an invoice total, a part payment and a held group with the source records before relying on the display. Worker status is local to the responding API instance. The wall has no durable state to restore. An unavailable reading must never prompt automatic charge replay. See the [Billing NOC reference](../modules/billing-noc.md) for the detailed contract.

## Postmark after a restart (#1141)

Check the responding instance and wait for its next authorised send. The local Email counters and last acceptance start empty. A successful connection check verifies server access only. Compare any unconfirmed attempts with the notification log and provider activity before considering a resend. A lost reply can follow a successful submission. Restoring or refreshing the wall must never replay a send. This is a recovery procedure based on source at `4490e8f` plus #1141, not a hosted recovery test.

## Development frontend recovery (#1176)

For a development web outage, [select and test a retained export](../modules/web-recovery.md) by digest. Check the independent API path, allowed web origin, cookies, challenge and media before moving users. A successful ZIP check only proves recoverability of static assets. Restore a previous release through the same workflow if the new site fails acceptance. Keep the original gateway intact for failback.

## Rehearsal of an encrypted recovery point (#1158)

The daily task packages the application schema, internal document functions and private object inventory in an authenticated archive. The separate verifier opens that archive and compares SQL counts, row fingerprints, sequence states, column definitions, indexes, constraints and triggers in an isolated PostgreSQL instance. It checks restored references and media before selecting a generation for fallback. The old recovery point remains available when verification fails, subject to expiry. An externally hosted operations database, external configuration and access roles have separate recovery requirements.

The second storage format in #1162 keeps a complete encrypted manifest for every logical dump. Verification needs that manifest, its referenced data and the relevant keys. Earlier manifests and the source inventory cache are unnecessary. Losing a shared block can affect multiple points. Suspend cleanup on an integrity error, preserve version history and identify affected points before recovery. Rehearse an older point with the same verifier. Only the current successful restore may select a media generation. The old single-archive reader stays available during the transition.

See [development recovery](../modules/development-recovery.md) and [backup deduplication](../modules/backup-deduplication.md) for configuration, verification and rollback.

## Historical restore control · #1168

The Backup NOC offers only currently listed points from a fresh scan. An operator can request historical verification through a fixed launcher. It cannot inject a command or change the active standby pointer. Check task logs and the isolated comparison before considering recovery. A failed attempt stays visible after a retry. An earlier web deployment is separate evidence and carries no database or file recovery assurance.

[Backup NOC implementation and activation](../modules/backup-noc.md) covers this change against the #1164 base. This is source evidence for the development PR only.

## Backup NOC release receipts (#1176)

Use the Backup NOC frontend details to compare the latest reported archive with its independent test and the last deployment attempt. A missing or older receipt requires reconciliation in GitHub Actions. A passed archive test confirms file integrity only. Validate login, media and the approved API origin before moving development users.

Prioritise archive and verification failures over an isolated deployment failure. The latter warrants a warning and a separate drill retry. It cannot by itself open an Operations incident.

For a recovered archive with a test still due (#1294), keep the last tested release as the recovery candidate. A cleared archive incident confirms only that the copy was readable. Choose **verify** for the new build, then compare its commit and digest against the archive before relying on it. Check the gateway separately if customers report availability problems.

## Verifying jobs on replacement hosts (#1192)

After replacing a container, verify that the outgoing API handed over its open incidents. Compare the incoming job’s last success to the handover time. A sole replacement may confirm recovery for an unassigned handover on another host. Where another report remains, confirm ownership and inspect the old instance before considering manual retirement. A missing heartbeat by itself proves neither successful transfer nor recovery. Preserve incident history and check the once-only resolution event in the Operations store.

## Recovery with cold display caches (#1196)

After restoring or switching object stores, start a fresh API process for the recovery drill. The in-process display cache can otherwise mask missing objects. Use an authorised, uncached full request and compare its bytes with the expected display digest. A conditional 304 checks access but never reads the restored object. Overlapping readers can share a single read, so repeat the check after clearing the drill process between independent store tests.

## Verifying a restored schema with the restricted login (#1103)

For the database portion of a rehearsal, verify the restored schema using the same owner prepare and restricted pre-deploy sequence as [container CI](../../.github/workflows/container.yml). The test repairs a deliberately missing index in a disposable database before checking API readiness. A successful container exercise is schema compatibility evidence and does not verify any archived backup.

## Restoring the light copy of a car (#1459)

A dump holds the definition of `submissions.light`, not its values. PostgreSQL works them out again as the rows are restored, so there is nothing extra to back up or to compare. A database restored from before this change has no such column. Run the owner job on it before a restricted server starts, or the server refuses with "The light copy is missing". An older release runs on a restored database either way, because it ignores the column.

## API handover during recovery (#1255)

An unresolved API incident with `handed_over_at` identifies an earlier server. Compare its last observation in SAST with the replacement server’s first complete minute. In `mobile/src/features/operations/model.ts` a current observation stays visible even when the previous server recorded the same message. A restart or a quiet minute does not prove recovery. After a clean shutdown the only server still reporting may close the incident on its own good readings, from five minutes after the hand-over (#1499). After a crash it stays open for an operator. Retain the original history until recovery is confirmed. The balance estimate snapshot is disposable and can be rebuilt from Lago after restore. When a server takes long to stop, look for "Still running, asked to stop again" in its console log: it names the background tasks it is waiting for (#1539).

## Containment from the Operations console (#96)

During an incident an operator can contain without a deploy: pull a kill switch (listing reads, threat enforcement), cancel a runaway statement or end its connection, or block an abusive address for up to a day. Each needs a recent strong sign-in and a reason, and is audited. An address block survives a restart for the time it has left (#1499); after a restore from an earlier point, check Blocked addresses. These actions change no dealer data. A restore, failover or code rollback stays with the procedures above and is done on the provider, not from the console.

## Vercel removed (#1265)

The Cloudflare gateway source sends a web request only to the bound static web Worker (`WEB_DEV`), or answers 503 when none is bound; it no longer has a Vercel route or keeps a web copy in the shared cache. The live gateway changes at its next approved release. `mobile/vercel.json`, the ignored-build script and the uptime check's retired-address guard are gone. A web restore therefore means restoring the static web Worker (an earlier verified release or the archive), never re-pointing the gateway at another host.

## Alert centre and a switch for every push (#449, #1282)

A restored database needs the `alerts` table from the owner job before the API serves (it is in the runtime list). Losing `alerts` loses only the list in the app: pushes and emails do not depend on it, and nothing is replayed. Rows older than 90 days are removed in process once the API runs. The [start-up](../../backend/core/startup.py) copy of `cover_outcome` only fills unset switches, so it is safe on a restored database. [notify_outbox](../../backend/core/notify_outbox.py) rows restored as pending write no second alert when sent, because the alert was written with the row. Details: [notifications](notifications-architecture.md#alert-centre-built-449).
## Give cover make discovery (#1280)

The [daily make order](../../backend/core/make_popularity.py) is disposable. A restart uses the familiar opening list until the background query succeeds. Restore the existing cover_preferences collection with the account data to preserve deliberate choices. A missing popularity result does not prevent search, setup or a saved preference from being used.

## List photo and sign-in tab order (#1275, #1276)

A database restored from before #1275 has no `list-photo-front-quarter` row, so the next start refreshes those cars' list photos again from the stored display copies. It is safe to repeat.

## Restoring report inputs and monitoring (#1302)

After a restore, open one saved dealer copy and one changed vehicle. The rebuild requires the display objects referenced by the restored manifest, including repair photos. An empty process cache is valid. A corrupt object must fail verification. The new covering fingerprint may cause a rebuild after rollback as well. Use a full Performance snapshot for client detail, since wall and compact snapshots intentionally return an empty timing list.

## Restoring coordinated services (#1304)

Keep outbound reads paused after lost admission state until all outstanding provider restrictions have been honoured. Restore the authoritative database and private files first. Fence old schedulers and senders, reconcile leased and uncertain deliveries, then restore coordination before adding replicas. Discard untrusted result caches. Verify a protected report and a changed list after restoring service.

## Restoring comparison availability (#1306)

Treat stored comparisons as disposable public observations. Keep local reads disabled while restoring and verifying database permissions. Recovered rows must still match the exact source and criteria and satisfy the original observation-age rules. Access checks and provider budgets remain in force. Avoid a bulk cache refill after an outage.

## Read and display performance (#1444)

The Operations remediation picker fetches up to 50 eligible operators in email order using a bounded cursor. Recovery assignments still require their own server-side checks. A missing picker entry cannot grant recovery authority.

After restoring media, check a standard display photo with its submission and manifest from the same recovery point. Verify that a revoked viewer cannot revalidate the URL. The combined lookup adds no durable state.

## Ownership service hours (#1449)

Compare the restored calendar revision and closed dates with the latest approved hours. Inspect open holds and dispatch records before resuming the worker. A missing acknowledgement can mean a paid request already went through. Operations, Ownership History lists those orders with their references (#1499). Ask the supplier about each one before releasing it, because a restored database may lack an order or a report that did arrive. Preserve notification keys to prevent duplicate alerts. See the [service calendar and checks](../modules/ownership-hours.md).

## Support recovery (#1472)

Recover helpdesk_tickets, helpdesk_events and helpdesk_images from the same point as users, the notification outbox and the audit trail. Restore the referenced R2 screenshots and retain all required field encryption keys. Verify a known synthetic conversation, a protected attachment and denial to a second dealership before reopening support. Reconcile pending issue claims against the repository before taking any further outbound action. A database restore cannot undo an issue that was already created. See the [helpdesk reference](../modules/helpdesk.md).

Notices waiting for staff devices (`helpdesk_push`, #1562) are rows in the same outbox and come back with it. Each names a ticket, so restore the tickets first or a tap finds nothing. Registered devices older than 30 days get no pushes; staff devices register again at the next sign-in or start.

## Fewer database round trips (#1444)

A draft save that brings no new photo bytes no longer waits for the photo store's sweep lock ([photo_store](../../backend/core/photo_store.py)). The photos it keeps are named by the row it replaces, and the save only succeeds while that row is unchanged, so a sweep sees them named before and after. New bytes are still stored under the lock with the row that names them. An outbox row still commits with the change it announces, so a restore returns both or neither.

The admin's Home totals, the outcome counts and the [reward balances](../../backend/routes/rewards.py) are added up from the records on every read. No total is stored, so a restored database needs no summary rebuilt and can't show a total that disagrees with its records. They do rely on the indexes the owner job builds. Without them the answers are the same but slower.

## Restored covers and first reports (#1499)

[Storing](../../backend/core/stored_documents.py) a car's first Trust Report also writes one outbox row. The document and the row commit together or not at all. After a restore to a time before that report, building it again queues the scan again, so a dealer can be told of the car once more.

Restoring a removed dealer from the trash restores the account only. Covers that closed with the account stay closed. A database restored to a time before the removal has them open again: delete the account again to close them. In the same way, a restore to a time before a recon approval was withdrawn brings back the approval and its shared copy, so withdraw it again (#1614).

## After the UX check of 25 December 2026 (#1536)

Alert and undelivered-notice emails spell the brand "TradeApp". [Request counting](../../backend/core/ops_inbound.py) recognises the phone app by both spellings of its name, so older installed apps are still told apart after a restore or a rollback.

## Photos of a car completed after its deal (#1533)

Completing a car loaded unseen adds no store and no new kind of reference. The [photo store](../../backend/core/photo_store.py) writes the car's manifest once, with the saved and the new recon and inspection photos, in the same transaction as the record. After a restore the two therefore agree, and the offline checker finds these photos as it finds any other. A save that fails leaves its new files unnamed, for the sweep to remove.

## Revision history

| Date | Version | Change |
| --- | --- | --- |
| 2026-12-16 | #1255 | Clarify API handover evidence and disposable billing estimates. |
| 2026-12-16 | 3.23.1 | Add the independent development frontend recovery procedure (#1176). |
| 2026-12-14 | 3.5 | Recon link recovery in review for #609. Scope limited to this change. |
| 2026-12-09 | 1.0 | Initial living reference; refresh with relevant changes |
| 2026-12-09 | 2.0 | Engineering configuration, implementation and operational verification expanded |
| 2026-12-09 | 2.1 | Added dated Neon/Cloudflare verification and remaining gaps |
| 2026-12-09 | 2.2 | Rechecked Cloudflare source and corroborated EU R2 destination; documented remaining permission and runtime gaps |
| 2026-12-09 | 3.0 | Added source-grounded implementation, operational verification and recovery contracts |
| 2026-12-12 | 3.1 | Added “Restoring panel illustrations” (#948). Only this section was checked. |
| 2026-12-13 | 3.2 | Added what a restore does to sessions (#714). Only that section was checked. |
| 2026-12-13 | 3.3 | Updated restoring inspection evidence for #965. Review limited to this section. |
| 2026-12-14 | 3.4 | Added recovery checks for #325 and #641. The procedure requires a separate rehearsal. |
| 2026-12-14 | 3.5 | Added interrupted media recovery and original verification in review for #923 and #925. |
| 2026-12-14 | #982 | Market checks after a restart. Reviewed the changed contract only. |
| 2026-12-14 | 3.6 | Observing sign-in after recovery (#962). Reviewed the changed contract only. |
| 2026-12-14 | 3.7 | Added the local export contract, isolated media checks and informational loader checks for #277. Operational proof remains outstanding. |
| 2026-12-14 | 3.8 | Updated restoring inspection evidence for wheel and mechanical findings (#1012). Only this section was checked. |
| 2026-12-14 | 3.9 | Added “Recon photo uploads” (#1029). Only this section was checked. |
| 2026-12-14 | 3.10 | Documented Detailing in the vehicle condition section (#1033). Reviewed this section only. |
| 2026-12-14 | 3.11 | Added notification settings after a restore (#866, stage 1). Only this section was checked. |
| 2026-12-13 | 3.12 | Regional invitation storage at startup (#748). |
| 2026-12-14 | 3.13 | Reconciling deliveries with the outbox after a restore (#1038). Only this section was checked. |
| 2026-12-14 | 3.14 | Recovery boundaries for Operations readings (#1043). Only this change was reviewed. |
| 2026-12-14 | 3.15 | Last readings and independent recovery checks on the NOC wall (#1050). Only this change was reviewed. |
| 2026-12-14 | 3.16 | Recovering security monitoring (#1053). Review limited to this change. |
| 2026-12-14 | 3.17 | Recovery checks for local route and supplier history (#1060). Review limited to this change. |
| 2026-12-14 | 3.18 | Recovery of billing monitoring (#1066). Review limited to this change. |
| 2026-12-15 | 3.19 | Isolated restored databases from automatic publication (#641). Review limited to this change. |
| 2026-12-15 | 3.20 | Reconcile Email readings with delivery records after a restart (#1141). Scoped review. |
| 2026-12-15 | 3.21 | Added Worker monitoring recovery and isolation (#1155). |
| 2026-12-15 | 3.22 | Rehearsal of an encrypted recovery point for development (#1158). |
| 2026-12-15 | 3.23 | Added shared-block dependencies and the historical verification procedure (#1162, in review). |
| 2026-12-15 | 3.24 | Historical restore control (#1168, scoped review). |
| 2026-12-16 | 3.25 | Separate archive recovery from drill warnings (#1176). |
| 2026-12-16 | 3.26 | Added the job handover check for replacement hosts (#1192). |
| 2026-12-16 | 3.27 | Recovery with cold display caches (#1196, scoped review). |
| 2026-12-16 | 3.28 | Aligned development recovery with the active frontend (#1174). |
| 2026-12-16 | 3.29 | Stored profit PDF rows stay and nothing serves them (#833). Only this sentence was checked. |
| 2026-12-16 | 3.30 | Interrupted media writes: photo files are stored outside the sweep lock behind a hold row that sweeps and recovery checks respect (#923). Only this section was checked. |
| 2026-12-16 | 3.31 | Containment from the Operations console (#96). Only this section was checked. |
| 2026-12-16 | 3.32 | Web recovery without the Vercel route (#1265). Only this section was checked. |
| 2026-12-17 | 3.33 | List photo refresh after a restore (#1275). Only this section was checked. |
| 2026-12-17 | 3.34 | A recovered frontend archive clears separately from a pending restore test (#1294). Only this section was checked. |
| 2026-12-17 | 3.35 | Alert centre and a switch for every push (#449, #1282). Only this section was checked. |
| 2026-12-17 | 3.36 | Resend removed: emails sent at once go through the cockpit's email provider (#1297). Only this change was checked. |


## Private cost dashboard · #1169

Restore the two owner-scoped `operations_settings` rows and the matching field encryption keyring together. Keep the collector disabled during restore to avoid live supplier reads. In isolation, verify that the original operator can decrypt saved preferences and usage groups. Check the last daily claim and monthly history before restarting. Missing SDK counters cannot be reconstructed from request quotas. Reconcile gaps with supplier bills and retain the partial status. A restored book also carries each service's last good reading (#1465). It counts for seven days after its own date, so amounts from an older backup leave the total until the next daily pass. Supplier calls made after the backup are missing from the restored count: compare that month with the supplier invoices. A restored database without `security_events__at_second` works, only slower, until the owner job runs. A restored billing sync time comes from `billing_state` in the same way: check it against the invoices before trusting it. See the [running costs reference](../modules/running-costs.md) for the data flow, controls and verification steps.

## Development capture failure handling (#1286)

The [capture worker](../../infrastructure/recovery/run.py) discards an incomplete local dump and retries twice only when counters move during a snapshot. Delays are two and four seconds. Access failures, ambiguous publication and failed verification never trigger that retry. Reports expose an allowlisted stage and a bounded failure category. When the source supplies no reliable cause the operator must investigate the stage.

A manual capture shares the existing exclusive vault lock. A completion rule forwards STOPPED events for the development cluster, copy revision and manual task group to a separate verify-only function. It checks the recovery container exit code and starts a verifier pinned to the request suffix. The copy can outlive its launch function. Redeliveries use the same ECS client token. The journal distinguishes submitted, blocked and failed dispatches from worker outcomes. If a newer capture has replaced it, verification stops. A missing verified receipt remains unresolved. See the [development runbook](../modules/development-recovery.md) and [dispatcher tests](../../infrastructure/recovery/test_manual_copy.py).
