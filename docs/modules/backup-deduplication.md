# Backup deduplication and restore safety

## Identity and scope

TradeAPP Engineering owns `backup-deduplication`. Format 2 in #1162 extends [development recovery](development-recovery.md) at `5a9d267371b8ced3a9117db023e281ff25b9b3c4`. This is a branch design and local test record. Hosted performance and deployment remain unverified. No application table, database privilege, production route or provider setting changes on checkout.

## Architecture

A point describes every byte needed for one logical database export and one private object inventory. Identical bytes have the same address within the development vault. Each restore reads one manifest and its blocks directly, regardless of which run first uploaded a block.

```mermaid
flowchart TD
  D["PostgreSQL directory export"] --> B["Split each member at 1 MiB"]
  B --> H["SHA-256 of exact bytes"]
  L["Source inventory"] --> I{"Confirmed identity and block present?"}
  I -->|No| R["Conditional source read"]
  R --> H
  H --> E{"Stored address?"}
  E -->|No| N["Encrypt and upload once"]
  E -->|Yes| P["Commit complete encrypted manifest"]
  N --> P
  I -->|Yes| P
  P --> V["Independent restore and comparison"]
  V -->|Pass| M["Verified membership and recovery point"]
  V -->|Fail| K["Preserve last successful point"]
```

## Implementation

[The writer](../../infrastructure/recovery/run.py) holds a conditional bucket lock. [The database capture](../../infrastructure/recovery/database.py) exports the same repeatable-read snapshot used for comparison. It still reads the full selected schemas. An uncompressed directory dump keeps each table's boundaries independent. Changes in row order, offsets or dump metadata can still change blocks. This is logical recovery. There is no disk image, WAL replay, transaction-level delta or database failover.

[Capture](../../infrastructure/recovery/incremental.py) hashes database blocks and whole media objects before backup encryption. Database blocks use compression only when smaller. Exact copies of an already sealed file share bytes. Re-encryption under another field key or nonce can make two visually identical images distinct. The worker never decrypts a file to find duplicates.

The verifier alone writes the advisory source catalogue. A hash of endpoint, bucket, key, length, ETag and modification time identifies a previously verified source object. The writer skips a download only if the identity matches and its block is still listed. An opaque ETag alone never serves as a content hash. New, missing and changed identities require a conditional read. A second complete inventory must agree. A source that changes content while preserving all those attributes is outside this optimisation's guarantees. Invalidate the catalogue for a full source reread.

## Data model

| Location | Purpose and ownership | Retention |
| --- | --- | --- |
| `chunks/<sha256>` | Writer creates one authenticated envelope per address. Each carries its original run and wrapped content key. | Shared while referenced |
| `points/<run>` | Writer commits a complete encrypted database fingerprint, ordered member block lists, media map and transfer counts last. | 30 days |
| `standby-objects/<sha256>` | Verifier places the original field-sealed photo or PDF here. Brand assets are excluded. | Shared while referenced |
| `standby-sets/<run>` | Verifier maps hashed source paths to addresses. The verified pointer carries the exact index digest. | 3 days |
| `catalog/confirmed.json` | Latest verifier cache of hashed identities, lengths, MIME types and addresses. Never needed to restore. | Replaced after verification |
| `state/` | Latest copy, restore attempt, verified generation and optional efficiency report. | Replaced per task |
| `locks/recovery-v2` | One conditional mutex for all jobs. The owner deletes it by matching ETag. | One-day lifecycle for abandonment |

These are configured expiry windows. Noncurrent versions remain eligible for two more days before lifecycle removal. Expiry is asynchronous. Existing `archives/` and `mirror/` keep their separate rules. A versioned bucket can still lose data through expiry or administrative action.

## API and events

The [status reader](../../backend/core/recovery_status.py) adds aggregate `transfer`, `storage_check` and optional `efficiency` fields to the existing operations topology backup node. The [Protection view](../../mobile/src/features/operations/views/ProtectionView.tsx) uses the existing permission boundary. No new client route or write action exists. Run identifiers, key names, digests and provider errors stay private.

On a permitted media fallback the API checks the latest successful pointer, the index digest, matching run and exact membership. It verifies the stored bytes against their address, authenticates the field and matches the original content name. An older retained object cannot be served merely because it is still present. The pointer is cached for up to 60 seconds. The underlying application permission check still precedes fallback.

## Configuration

The [stack](../../infrastructure/recovery/stack.yaml) defines three scheduled tasks in Cape Town. Copy, verify and collect run at 01:00, 01:30 and 02:00 SAST when enabled. `ScheduleState` defaults to `DISABLED`. `Reclaim` defaults to `report`, reflected in both the collector's role tag and `RECLAIM` environment. Only `apply` enables delete markers. A dry run still writes the efficiency report and takes the lock. Report mode has no shared-object deletion permission.

## Security and privacy

[The envelope implementation](../../infrastructure/recovery/vault.py) uses separate KMS-generated random AES-256 keys for content and manifests. Each encrypted item has a fresh 96-bit nonce. The authenticated data binds the header, context and path. A restore verifies the digest and declared size after bounded decompression. Retain the original encryption key and historical field key ring while any referenced data remains. A content key may outlive its first point.

The copy role has no decrypt permission. The verifier uses a separate credential set. The collector can open manifest envelopes, including private paths and fingerprints. It cannot unwrap content keys and has no source or field credentials. The API cannot read backup chunks or decrypt manifests. Hashes can reveal equality to identities with listing rights. Keep the pool private and scoped to a single development vault.

## Performance and scale

Four workers handle source reads and media verification. Limits include 20,000 objects, 32 MiB per object, 1 GiB each for media and database export, a 32 MiB manifest and a 20-minute process alarm. A source over a file or size limit fails with that reason, which the Backup console and the status page show (#1499). Verification rereads and authenticates the full point. The collector's memory grows with the count of distinct retained addresses. Measure listing, verification, key operations, storage and task time together. A reduction in duplicate bytes alone does not predict the bill.

## Reliability and failure

[Collection](../../infrastructure/recovery/maintenance.py) validates a verified generation less than 26 hours old, active versioning, the complete version listings and both content pools before removing anything. It reconstructs expected standby membership from each authenticated backup manifest. Both current and noncurrent roots protect their addresses. Truncation, invalid keys, divergent membership, missing references and unreadable manifests abort the scan. Shared content has no age-only expiration.

```mermaid
flowchart TD
  P["All retained manifest versions"] --> X["Match both reference sets"]
  S["All standby set versions"] --> X
  X --> C{"Complete and verified?"}
  C -->|No| F["Stop and preserve both pools"]
  C -->|Yes| G["Exclude reachable objects and recent uploads"]
  G --> A{"Apply enabled?"}
  A -->|No| R["Report candidates"]
  A -->|Yes| D["Match ETag and place delete marker"]
  D --> R
```

A candidate must be unreachable and at least 48 hours old, measured from upload. Each delete is conditional and omits a version ID. The role has no permanent version deletion permission. The lifecycle later expires noncurrent data. A partial sweep can be rerun. An interrupted upload may leave unreferenced blocks, but no partial point can become verified. A lock collision exits with code 75. Check for an active task and retry later. Never force an overlapping run.

## Monitoring and operations

- The verified transfer reports new block uploads plus encrypted manifest bytes. Reused bytes compare the point's logical size with newly accepted uncompressed bytes. Database block and source download counts describe different operations.
- Logical bytes count each reference in every **current** format 2 point. Unique bytes count each distinct referenced address once before compression. The ratio is logical divided by unique. Deduplication savings are the difference divided by logical.
- Stored bytes include reachable encrypted chunks and current manifests. The separate mirror count includes the current standby pool and current membership indexes at scan time. Neither amount represents the whole bucket. Noncurrent versions, older formats, state, catalogue, orphan backup chunks and request costs are outside the backup figure.
- A scan for another generation cannot supply totals. After 90 minutes of missing evidence, inspect the collector independently of restore health. Preserve the last verified point and disable cleanup on integrity failures. A marked byte count is pending expiry, never confirmed physical deletion.

## Deployment and recovery

1. Follow the [development activation procedure](development-recovery.md). Use a reviewed image digest, a dual-format reader and the updated permissions before the first format 2 copy. Keep schedules off and reclamation in report mode.
2. Run copy, restore and collect serially. Capture an unchanged point and then a changed point. Rehearse each with `verify RUN` in a separate task. Compare aggregate counts and confirm the current pointer did not move. Check retained references and cost before enabling schedules. Review cleanup separately.
3. On failure, disable schedules, keep report mode and preserve keys, versions and both pools. Identify the affected addresses privately. A missing shared block can affect multiple points. Recover its exact version under a separately authorised procedure, verify all dependent points and investigate before resuming.
4. Roll back by stopping the new writer and retaining a dual-format verifier and reader. A legacy-only reader cannot restore the new format. Do not overwrite a working database or redirect traffic as part of a rehearsal.

## Testing

[Recovery tests](../../infrastructure/recovery/test_recovery.py) run disposable PostgreSQL 18 servers with local provider doubles. The three-point exercise removes the other manifests and the source before each restore. It covers duplicate uploads, an unchanged repeat, a changed file, a removed file, updated database content and the last reference expiring. Other cases cover a suspended versioned bucket, interrupted upload, corrupted content, interrupted pagination, lock contention and legacy recovery.

[API tests](../../backend/tests_docstore/test_development_recovery.py) check membership, corruption, stale metrics and redaction. [NOC tests](../../mobile/__tests__/operationsNoc.test.tsx) check the displayed calculations. The local three-point synthetic fixture measured about 2.54× logical to unique bytes, or 60.6% avoided before compression. It has repetitive rows. Real volumes, recovery times, production availability and provider-level savings remain unmeasured.

## Revision history

| Date | Version | Scope |
| --- | --- | --- |
| 2026-12-15 | 1.0 | Format 2, version-aware retention, NOC readings and isolated tests for #1162. Independent review pending. |

## Interruption and capacity checks · #1162

SIGALRM and SIGTERM unwind the exclusive section and conditionally release only its ETag. When a photo that was listed is replaced or deleted before it is read, the copy starts again from a new snapshot, at most three times, and blocks already stored are reused (#1499). Exit 75 means another task owns the lock. Check running tasks and their logs before retrying. Never force-delete a lock. A hard kill, failed delete or loss of a PUT acknowledgement can still require lifecycle cleanup.

The raw directory dump has a 1 GiB limit including metadata. Measure all member sizes on the first development copy. Record the verify duration and object count privately before setting schedules. Database restore fetches at most four blocks ahead in member order. Retain checksum checks on existing standby objects to catch wrong bytes of the right length. Never assume a deduplication ratio from synthetic data. Listing permissions can disclose the presence of predictable content by hash.

Before enabling collection, use an isolated disposable key to confirm that a mismatched conditional delete fails and that the exact ETag succeeds under the deployed policy. A report-only preview does not exercise deletion. Keep apply disabled until this passes. Rehearsal CI is tracked in #1179.
