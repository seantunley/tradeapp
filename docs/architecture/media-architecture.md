# File and media architecture

**Living reference — v3.0 | 2026-12-09**  
**Inspected baseline:** [main @ 7f4dd8cc](https://github.com/seantunley/tradeapp/tree/7f4dd8cc5cb00583186e71567c43f6e9a03ce164). Code and repository evidence only; no live configuration or test certification. Proposed controls are explicitly identified. See [maintenance index](technical-reference.md).

## Object flow

```mermaid
flowchart TD
  U[Authorized upload] --> M[Media validation and photo store]
  M --> O[Original content hash]
  M --> D[Re-encoded display variant]
  O --> B[Blob adapter]
  D --> B
  M --> P[(Submission media manifest)]
  B -->|Configured R2| E[AES-256-GCM seal]
  E --> R[(Private R2)]
  B -->|DB mode| DB[(PostgreSQL)]
  P --> A[Permission-checked read]
  A --> B
```

Submission media separates photo bytes from records. Original bytes preserve report/scan evidence; display WebP re-encoding removes image metadata. Manifest retains slots and legacy representations. R2 uses content-addressed names without personal data, SigV4 transport and object-name-bound AES-256-GCM; no public links in adapter design. Generated PDFs use a pointer or DB base64. Reads must enforce permission before media delivery and revalidation.

Migration sequence: copy using [r2_copy](../../backend/scripts/r2_copy.py), verify count/references and synthetic decrypt/read, only then consider [drop copies](../../backend/scripts/r2_drop_postgres_copies.py); [back to PostgreSQL](../../backend/scripts/r2_back_to_postgres.py) provides rollback tooling. Never remove old copies without an authorized verified recovery path. Actual migration completeness is unknown.

Sources: [photo store](../../backend/core/photo_store.py), [storage](../../backend/core/storage.py), [R2](../../backend/core/r2.py), [field crypto](../../backend/core/field_crypto.py), [stored documents](../../backend/core/stored_documents.py). Update media types, lifecycle, permissions, encryption and recovery together.


## 2. Storage formats and lifecycle
Original and display are separate content hashes; display re-encoded WebP, metadata removed. Original upload processing may resize above 2400 px; do not promise untouched camera original. Manifest preserves legacy text/URL and exact original representation used by PDFs. A staged upload is owned by user and dealership, then claimed during submission; do not trust client-supplied hash. The photo-blobs advisory sweep lock coordinates naming/deleting objects. Drafts, recon, profile and advertising references have separate holders; sweep must include all before deletion. PHOTOS_OFF_RECORD rollout is staged with cutover marker and compatibility reads; actual marker status is unknown.

```mermaid
sequenceDiagram
 participant C as Client
 participant A as Upload route
 participant M as Media store
 participant D as Docstore
 C->>A: Upload bytes
 A->>A: Bound and validate image
 A->>M: Prepare original and display
 A->>D: Store scoped upload claim
 C->>A: Submit with references
 A->>D: Validate claim and current scope
 A->>M: Store blobs under sweep protocol
 A->>D: Persist manifest and submission
```

## 3. Configuration and limits
| Variable / constant | Default or requirement |
| --- | --- |
| MEDIA_STORE | postgres; r2 with complete valid config; fallback logged |
| R2_ENDPOINT / R2_BUCKET | Cloudflare S3 HTTPS endpoint, private bucket |
| R2_ACCESS_KEY_ID / R2_SECRET_ACCESS_KEY | bucket-scoped Object Read & Write secret pair |
| FIELD_ENCRYPTION_KEY | AES-GCM object sealing, required production |
| PHOTOS_OFF_RECORD | staged cutover flag; confirm DB marker and compatible deployment |
| PHOTO_DISPLAY_EDGE / PHOTO_DISPLAY_QUALITY | 1000 px / 80 WebP |
| PHOTO_UPLOAD_MAX_MB / PHOTO_UPLOAD_SLOTS | 8 MiB / 2 |
| PHOTO_UPLOAD_HOURS | 24 h |
| PHOTO_CACHE_MB / PHOTO_GRANT_HOURS | See code and example; verify actual value |
| MAX_IMAGE_CHARS / MAX_REQUEST_BYTES | example single base64 photo 8 MB; request 48 MiB |
| IMAGE_URL_HOSTS | Approved image source policy |
| Original processing | long edge 2400 px; max decoded 40 million pixels |
| Thumbnail | 480 px |
| Upload wait/queue | 10 s / 16 |
| R2 concurrency | 8 per store, 5 s connect, 30 s read, 3 attempts |
| STORED_DOCUMENTS_ENABLED / limits | versioned PDFs; see reporting reference |

R2 object names contain namespace/kind/content hash, not customer names. AES-256-GCM associated data binds object name; access through API not public R2. Photo response private,no-cache and ETag/304 after permission revalidation. Railway names for R2 pair, endpoint, bucket, media mode and off-record flag returned; actual Railway values and Cloudflare bucket settings unknown. Aggregate r2_copies metadata corroborates 11 sealed verified-copy marks for tradeapp-dev-media in the EU jurisdiction, same connected account. This is historical copy evidence, not a live object inventory. See detailed Cloudflare reference for endpoint, checks and recovery.

## 4. Migration, reconciliation and failure tests
Before switching storage copy existing blobs/PDFs via r2_copy.py, compare referenced-object inventory and synthetic decrypt/byte hashes, confirm all workers support new mode, verify reads in both modes and hold rollback copy until owner accepts. Off-record conversion has scripts/photos_cutover.py and photos_back_on_records.py; do not run based solely on flag names. Dropping DB copies is destructive and requires independent recovery proof. Reconcile missing reference, orphan, expired staged upload, trash restore, duplicate hashes and old URL cases. Test test_r2_storage, test_photo_store_rows, test_photo_display_copy, test_photo_uploads, test_draft_photos, test_recon_photos, test_session_user_photos, test_stored_documents_bounds. Do not inspect real customer media for this docs task.


## Live provider evidence — 2026-12-09

See [Neon catalog and recovery configuration](neon-live-catalog-2026-12-09.md) and [Cloudflare Worker and R2 verification](cloudflare-live-configuration-2026-12-09.md). These dated observations supplement the code baseline; R2 migration verification records corroborate the operator-confirmed EU-jurisdiction bucket in the connected account; direct provider bucket/lifecycle inspection remains blocked by the jurisdiction-header limitation, runtime TLS/roles and actual application variable values remain unverified. No restore test or provider configuration change was performed.


## 4. Manifest, storage adapter and encryption contracts

[photo_store.py](../../backend/core/photo_store.py) is canonical for submission media. One submission_media row id=submission id; fields photos map slot->entry, license_disk_photo entry/null, recon manifests as staged capability. Entry original={key,prefix}, display={key,type,w,h}; legacy URL or text preserved in separate shape. original/<hash>, display/<hash>, thumb/<hash> content-addressed; user_media per user, pending photo_uploads scoped to user+dealer; draft media and ad image_ref fields named by server. Original rebuild used by PDF/disc reader and fingerprint, display re-encoded WebP strips metadata. Defaults PHOTO_DISPLAY_EDGE=1000 long side, QUALITY=80, MAX_PIXELS=40M, thumbnail edge480. Do not claim original always exact raw upload: new upload processing normalizes/resizes and strips JPEG metadata as appropriate; stored original is what later reconstruction uses. Existing inline and legacy data remain during compatible migration.

```mermaid
sequenceDiagram
 participant C as Dealer client
 participant U as Upload route
 participant P as Photo preparation
 participant B as Blob store
 participant D as Docstore
 C->>U: Raw image bytes
 U->>P: Bound size and admit processing
 P->>P: Prepare original, display, thumbnail
 P->>D: Transaction and photo-blobs lock
 P->>B: Put content-hash objects
 P->>D: Insert temporary upload manifest
 U-->>C: upload:id, width, height
 C->>D: Submission with upload refs
 D->>D: Validate owner/dealer and claim refs
 D->>D: Persist manifest under sweep lock
```

Upload max PHOTO_UPLOAD_MAX_MB=8 MiB, slots2, wait10s, waiting cap16, original edge2400. Empty400, oversize413, invalid image422, admission503. Worker thread remains counted until actual completion (shield task). upload.id hex UUID, user_id, dealership_id, created_at, thumb_key, entry; response ref upload:<id>, w,h. Unclaimed retention PHOTO_UPLOAD_HOURS=24. Claim validates current user/dealership and use; do not reuse ref from another attempt after consumed. Server-side sweep and claim ordering matters; test cancellation, expiry, race and invalid images. Source [storage.py](../../backend/core/storage.py) thumbnail slot priority front/front_quarter/driver_side/passenger_side/rear/interior.

Storage selector read at import: MEDIA_STORE postgres default/r2. PostgresBlobs fallback; when all R2 credentials and valid endpoint present, Tiered(first,then) writes preferred only, reads missing keys from secondary, exists either, delete/list both. In r2 mode with invalid config logs fallback to Postgres, not automatic fallback on any R2 network error. R2 store namespace photos or documents (supplier originals use appropriate storage helpers). Every R2 blob sealed AES-256-GCM: binary fe1:<8-hex-kid>: + 12-byte nonce + ciphertext/tag, AAD full object name. Field keys comma-separated, first encrypts, known key decrypts; wrong name/unknown key/tamper fails closed. S3 SigV4, bounded worker concurrency and retry in [edge/R2 reference](cloudflare-live-configuration-2026-12-09.md); effective MEDIA_STORE withheld. EU destination corroborated historical11 marks, not current object count.

## 5. Migration protocol and garbage collection

```mermaid
flowchart TD
 A[Compatible phase: inline plus manifest] --> B[Drain older servers]
 B --> C[Backup and rehearse rollback]
 C --> D[Record photo-cutover marker and sweep version]
 D --> E[Restart with PHOTOS_OFF_RECORD=1]
 E --> F[Move existing rows in batches]
 D --> G[Stage 2 refs only with sweep version >=2]
 G --> H[Drafts ads recon reference blobs]
 F --> I[Unified reference-aware sweep]
 H --> I
 E -->|Reviewed rollback| J[Restore inline before old release]
```

off_record() requires flag exactly1 and recorded sweep >=1. Marker migrations id=photo-cutover, confirmed, sweep version; missing legacy sweep=>1; startup reads into process state, unconfirmed defaults compatible except tests. refs_on() requires SWEEP_VERSION=2; stage2 destructive moves read recorded value every time. Old sweeper must never run while new holder references active. Flag alone changes nothing. [Cutover script](../../backend/scripts/photos_cutover.py) records confirmation of drained old builds, backup, rollback rehearsal; destructive steps guarded, never run as an inspection. Move batch20, reconstitution strict for original data/fingerprint; restore inline/trash and reconcile old compatibility before reverting old code. R2 copy marks verify destination, sealed bytes, SHA256, content type/ETag and size; removal of PG copies only after verified migration, recover via explicit back-to-Postgres script.

Sweep lock photo-blobs shared across manifest writes, temporary uploads, trash moves/restores and cleanup. Compute wanted from submission_media, user_media, photo_uploads, draft.media, advertising_slots.image_ref, CarTrust holder files, selected trash bundles (recursive original/display keys and thumb_key). list BLOBS both stores, delete unreferenced. PG transaction cannot roll back external R2 deletion; ensure complete inventory, do not drop storage credentials while external refs remain. Single full manifest scan and set of keys is scale bottleneck; reference count proposal only. Separate stored document sweep uses stored-documents-total lock and live/trash PDF references; not interchangeable. PHOTO_CACHE_MB=64 per-process display bytes cache; content-hash immutable data only, route authorization must occur before using cached bytes. Cloudflare v12 forces API no-store despite origin private,no-cache exceptions; verify browser ETag/304 effective behaviour. Licence-disc not reviewed browser cache exception.

Acceptance: wrong scope/upload ref, max size/pixels/invalid EXIF, cancellation slot, used/expired ref, original digest mismatch, malformed manifest, old build and version marker, sweep during trash/restore, R2 unreachable vs missing, tampered key/name, partial upload orphan, rollback and copy verification. Recovery requires both DB manifests and original encrypted bytes/keys. Do not represent provider lifecycle, actual storage mode or deletion completion as verified.

## Dedicated module contracts

[Advertising image lifecycle](advertising-architecture.md); [Public valuation photos](public-valuation-architecture.md). See these source-depth references for module-specific configuration, state, APIs, concurrency and acceptance conditions.

## Tiered read failures and cancellation semantics

Source-verified at `8d65a2cb55aa2265a755c1530d5de4ee97139d50`:
[`Tiered`](../../backend/core/storage.py) writes only to its first store, reads missing
keys from its second, and applies deletes/listings to both. With valid R2 configuration,
`MEDIA_STORE=r2` selects R2 first; PostgreSQL mode reverses the order. Invalid/missing
R2 configuration selects PostgreSQL and is surfaced through `configuration_problem`.
Configuration is read at process startup; changing a provider setting alone does not
reconstruct a running store. A non-missing primary error propagates; fallback is not a
blanket suppression of network, authentication or decryption failures.

[`R2Blobs._run`](../../backend/core/r2.py) submits synchronous calls to its bounded
thread pool and shields the future. Cancellation attempts to cancel a queued call,
but waits for an already-running call to finish before propagating cancellation. This
keeps a held sweep/transaction lock from being released while the thread can still
modify an object. Botocore timeout/retry limits bound this wait; cancellation is not
proof that the external write did not occur.

`_put` seals bytes under the full namespace/object name before upload. Content-MD5 is
the transport integrity check over ciphertext; authenticated opening is a separate
AES-GCM check. `_read` maps only recognized missing-object errors to no object, and
raises on altered bytes, wrong object name or unknown key. Recovery therefore needs
both original object names and decrypt-capable key history, not just matching counts.

## Revision history

| Date | Version | Change |
| --- | --- | --- |
| 2026-12-09 | 1.0 | Initial living reference; refresh with relevant changes |
| 2026-12-09 | 2.0 | Engineering configuration, implementation and operational verification expanded |
| 2026-12-09 | 2.1 | Added dated Neon/Cloudflare verification and remaining gaps |
| 2026-12-09 | 2.2 | Rechecked Cloudflare source and corroborated EU R2 destination; documented remaining permission and runtime gaps |
| 2026-12-09 | 3.0 | Source-depth implementation, configuration, sequence/state and failure contracts |
| 2026-12-09 | 3.1 | Cross-referenced dedicated module contracts |
| 2026-12-09 | Governance review | Added source-specific execution/failure evidence; independent depth acceptance remains pending (#790) |
