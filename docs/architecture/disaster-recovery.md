# Disaster recovery and restoration runbook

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
| Provider backup retention, PITR and R2 recovery coverage | Neon 6 h history observed; independent backups and R2 coverage unverified |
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
| Vercel | Project, team access, build settings, domains, protection, env target scope | Build matching frontend revision, verify assets/worker |
| Neon | Project, branch, region, version, endpoint type, roles and backups, DATABASE_URL/DB_NAME | Restore isolated branch, compare schema and roles |
| Cloudflare | Zone, DNS records, Worker source/routes, WAF/rate rules, bypass/origin secret | Recreate in isolated route, verify positive and negative routing |
| R2 | Private bucket, jurisdiction, object inventory, access token, lifecycle | Recover objects matching database recovery point |
| Keys | FIELD_ENCRYPTION_KEY ring, MFA_ENCRYPTION_KEY, JWT signing keys, audit seal keys, PDF signing material, public PDF secret | Validate decrypt/signature on synthetic samples; maintain key history |
| Suppliers | KREDO/OutVIN/other provider credentials, callback configuration, quotas | Verify with sandbox/approved test and reconciliation |
| Notifications | Web Push VAPID key/contact, APNs/FCM credentials, email/SMS provider config | Re-register/reconcile devices if keys changed |

Read [configuration register](configuration-register.md) for all names, [hosting snapshot](hosting-configuration-2026-12-09.md) for observed configuration. Actual secret recovery access must be tested through approved custody; public repo cannot be a recovery vault.

## 3. Recovery scenarios and sequencing
```mermaid
flowchart TD
 I[Incident] --> D{Affected dependency}
 D -->|Frontend| F[Restore known-good Vercel build]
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
- Frontend-only failure: inspect Vercel build and deployment protection, retain known-good API compatibility; test service worker update and cache invalidation.
- API failure: compare actual deploy SHA, logs and readiness; rollback only if previous app supports current schema and media flags. Do not change data as part of a code rollback.
- Database loss/corruption: suspend writes, establish last known-good time and suspected bad transactions, restore branch separately, preserve damaged branch for evidence. Reconcile objects and outbox before enabling writes; avoid duplicate external charges.
- R2 loss: restore object inventory or retained DB copies only after manifest reconciliation. Missing objects cannot be repaired by PostgreSQL PITR alone.
- Account/secret loss: recover provider access and protected escrow, revoke compromised sessions and credentials, preserve old decryption capability under controlled access.
- Edge failure: verify origin route and protection, restore Worker version and rules; bypassing Cloudflare is a security decision requiring owner approval.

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


## R2 recovery dependency

EU-jurisdiction destination corroborated by 11 sealed migration verification records. Recover bucket in appropriate jurisdiction, restore encrypted bytes and object names, coordinate field encryption key restoration and PostgreSQL references, then verify hashes/decryptability. Provider lifecycle and lock rules, current object inventory and independent backups remain unknown; no recovery drill performed. Do not create replacement bucket merely because default-jurisdiction API returns 404.

## Live provider evidence — 2026-12-09

See [Neon catalog and recovery configuration](neon-live-catalog-2026-12-09.md) and [Cloudflare Worker and R2 verification](cloudflare-live-configuration-2026-12-09.md). These dated observations supplement the code baseline; R2 migration verification records corroborate the operator-confirmed EU-jurisdiction bucket in the connected account; direct provider bucket/lifecycle inspection remains blocked by the jurisdiction-header limitation, runtime TLS/roles and actual application variable values remain unverified. No restore test or provider configuration change was performed.

## 5. Observed recovery starting point and explicit gaps

| Component | 2026-12-09 observation | Recovery consequence |
| --- | --- | --- |
| Neon development | PG18.7, Frankfurt, one writer, history 21,600 s, no scheduled snapshots returned | 6 hours of retained history is not independent backup; earlier loss or provider account loss may be unrecoverable |
| Application schema | 77 tables, 342 valid indexes, 84 noninternal triggers | Restore all tables, functions, sequences, trigger and privilege state; not only documents |
| R2 | tradeapp-dev-media EU destination corroborated by 11 sealed copy verification marks | Current full coverage, lifecycle, access and recoverable versions unknown; database and object rollback must be coordinated |
| Railway | one API replica, Amsterdam; deployment environment configuration names observed | No demonstrated regional failover or alternate running origin |
| Vercel / Worker | frontend and actual Worker v12 inspected | Preserve matched application version, bindings, origin protection and caches |
| Ops database | separate store supported; not present in inspected business schema | Independent operations storage/backup not demonstrated |
| Keys | environment names observed only | Escrow and recovery not demonstrated; losing encryption keys can defeat otherwise successful restore |

Replace earlier generic statements about unverified Neon retention with this dated evidence, not a claim of measured RPO. See [Neon catalog](neon-live-catalog-2026-12-09.md), [Worker and R2](cloudflare-live-configuration-2026-12-09.md), [hosting](hosting-configuration-2026-12-09.md).

## 6. Isolated recovery drill: dependency order and verification

```mermaid
flowchart TD
 F[Freeze incident evidence and write boundary] --> R[Select timestamp and restore into isolated DB]
 R --> K[Restore matching private key generations]
 R --> M[Enumerate referenced media and report keys]
 M --> O[Recover corresponding encrypted objects]
 K --> V[Validate decryption and audit anchor]
 O --> V
 R --> V
 V --> A[Deploy compatible API with external effects disabled]
 A --> T[Synthetic tenant and workflow tests]
 T --> G{Approve measured loss and downtime}
 G -->|Yes| C[Controlled cutover and monitor]
 G -->|No| I[Keep isolated and choose another point]
```

1. Incident commander records last healthy observation, suspected write boundary, actual service/deployment identifiers and operator approvals. Freeze application mutations and background side effects using an explicitly approved operational procedure; no blanket maintenance switch is assumed implemented. Preserve affected database and object inventory, do not overwrite evidence.
2. Choose a recovery timestamp within available retained history or verified independent backup. Restore into a new isolated project/branch, using authorized provider controls. Do not reset the live branch. Preserve schema owner, functions, triggers and audit bypass history. Confirm expected source version and migration flags before starting an API; startup can migrate data.
3. With a read-only role on restored DB, compare physical catalog, primary and unique indexes, raw/doc consistency, counter continuity, tenant ownership invariants and audit seal/checkpoint sequence. Use the dated inventory as reference, not a replayable SQL migration. Compare against the independently retained signed anchor, not a checkpoint trusted solely because it was restored with the same data.
4. Enumerate manifests for active and trash records, user photos, uploads and stored PDFs, obtain matching encrypted object inventory from EU backup or verified DB copies; confirm object name, size, digest, key generation and authenticated decrypt. Read-only validation first; missing objects must be recorded, not silently dropped. Treat R2 migration markers as historical checks, not evidence current objects exist.
5. Restore key material from private approved escrow. Use same necessary field/MFA/audit/PDF key generations for historical artifacts, but isolate environment credentials and rotate exposed signing/access credentials before any public cutover. Do not send restored notifications, paid supplier requests or AI jobs to real endpoints. Use synthetic identities or approved isolated fixtures; prevent outbound callbacks/real webhooks from reaching the drill.
6. Deploy exact compatible API and web revisions, validate readiness and health, auth and revoked-account behavior, tenant isolation, submission/cover/deal/stock state, report and PDF signature, object access and audit event/seal production. Reconcile all outbox and callback states against external evidence before replay. A restored event may already have caused an external side effect after the recovery timestamp; at-least-once semantics require investigation.
7. Record actual restore point, latest recoverable committed business write, incident start, containment, restore, test and cutover timestamps. RPO observed = elapsed time between disruption boundary and latest consistently recovered state; RTO observed = elapsed time from service disruption until approved service recovery. Include lost/unreconciled writes and objects explicitly; targets require owner approval. If any integrity or isolation check fails, keep recovery isolated.
8. Controlled cutover only after owner accepts loss interval and verification. Fence old writer and old background jobs, update origins/variables privately and test direct-origin refusal. Monitor success/error, lag and audit/ops state. Never run simultaneous independent writers against inconsistent databases.

Repository utilities [r2_copy](../../backend/scripts/r2_copy.py), [r2_back_to_postgres](../../backend/scripts/r2_back_to_postgres.py), [r2_drop_postgres_copies](../../backend/scripts/r2_drop_postgres_copies.py), [photos_cutover](../../backend/scripts/photos_cutover.py), [photos_back_on_records](../../backend/scripts/photos_back_on_records.py) are migration/reversal tools, not a certified backup system. Review source and dry-run/confirmation requirements before use. Do not execute deletion or reverse migration on live data to prove DR. [Media migration](media-architecture.md) defines proof and compatibility constraints.

## 7. Evidence packet and escalation criteria

Private drill record: source and destination IDs, timestamp/backup generation, approved credential custody, schema/index diff, count and invariant checks, manifest reconciliation counts (missing, mismatched, verified), key/decrypt coverage, independently verified audit anchor, synthetic workflow outcomes, external-side-effect reconciliation, elapsed RTO/RPO, failed checks and signed owner decision. Public architecture doc receives sanitized summary, not dump or secrets. Separate schedule for database/object copies and key escrow, retention and independent account/access boundary must be agreed and verified. No recovery drill, backup creation, provider setting changes or key retrieval performed here.

## Object restore correctness beyond PostgreSQL PITR

The source-level storage dependency reviewed at
`8d65a2cb55aa2265a755c1530d5de4ee97139d50` is explicit: R2 encrypted bytes are bound to
namespace/object name by [`field_crypto.open_bytes`](../../backend/core/field_crypto.py).
Restoring the bytes under a newly invented name fails authenticated opening. Preserve
manifest/pointer identity, exact key names and the corresponding encryption key ring.
PostgreSQL record counts and R2 object counts alone are insufficient acceptance evidence.

The [`Tiered`](../../backend/core/storage.py) adapter can read missing objects from its
secondary store, but that does not prove complete independent backup coverage. Determine
which objects were written after a cutover and whether PostgreSQL copies were dropped.
Do not run `r2_drop_postgres_copies.py` as part of recovery validation. Its purpose is
destructive cleanup after proof, not reconstruction of lost data.

Resolve stale wording in earlier evidence rows by consulting the dated
[Neon catalog](neon-live-catalog-2026-12-09.md): some backup configuration was observed
there, while recovery effectiveness, key escrow and an actual coordinated drill remain
unverified. Historical observation is not a new provider check. The recovery owner must
select an isolated target and explicit acceptance window before executing any restore.

## Revision history

| Date | Version | Change |
| --- | --- | --- |
| 2026-12-09 | 1.0 | Initial living reference; refresh with relevant changes |
| 2026-12-09 | 2.0 | Engineering configuration, implementation and operational verification expanded |
| 2026-12-09 | 2.1 | Added dated Neon/Cloudflare verification and remaining gaps |
| 2026-12-09 | 2.2 | Rechecked Cloudflare source and corroborated EU R2 destination; documented remaining permission and runtime gaps |
| 2026-12-09 | 3.0 | Added source-grounded implementation, operational verification and recovery contracts |
| 2026-12-09 | Governance review | Added source-specific execution/failure evidence; independent depth acceptance remains pending (#790) |
