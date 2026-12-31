# File and media architecture

## Development hosting on 31 December 2026

Private R2 is the primary object store for Cape Town development. The backup job seals media alongside point-in-time database dumps. Check live and trash references as well as hashes before diagnosing a missing file. An unreferenced encrypted ownership PDF can disappear in a normal sweep. Keep earlier archives intact.

[Current architecture, verification and recovery](../modules/aws-development.md) · [#1653](https://github.com/seantunley/tradeapp/issues/1653)

## Earlier reference and implementation details

> **Historical baseline — 9 December 2026; not yet re-verified against current main (12 December 2026).** Do not treat this reference as a current deployment or business-rule certification. Reconciliation is tracked in [#909](https://github.com/seantunley/tradeapp/issues/909).

**Living reference — v3.0 | 2026-12-09**  
**Inspected baseline:** [main @ 7f4dd8cc](https://github.com/seantunley/tradeapp/tree/7f4dd8cc5cb00583186e71567c43f6e9a03ce164). Code and repository evidence only; no live configuration or test certification. Proposed controls are explicitly identified. See [maintenance index](technical-reference.md).

## Give Cover vehicle details (#1454)

The [photo store](../../backend/core/photo_store.py) accepts the selected vehicle's manifest from the same statement as the car. A mismatched or ambiguous manifest supplies no links. The route checks scope and eligibility before signing display links or resolving recon imagery. The opening card can reuse an inline thumbnail. It contains no originals, licence disc, recon lines or access grants.

## Private inspection originals (#1450)

[Inspection recordings](../modules/inspection-recordings.md) reuse the content store’s `original` references. The server stages each audio blob before claiming its hold. Saved draft and submission references participate in ordinary sweep, backup and trash handling. Draft photo reconstruction skips the recording entries. They have no photo slot, resizing job, thumbnail or display grant. The authorised playback endpoint reads one original on demand and returns its verified media type. The upload TTL applies only while staged.

## Reusing saved draft photos (#1385)

The checkpoint endpoint accepts a `keep_photo` marker only for reuse at the same position in the dealer's previous revision. [Draft media](../../backend/core/draft_photos.py) carries forward that slot's server-owned reference or its original inline value. Only groups with a reuse marker are projected from the saved data. Unmigrated rows can still transfer and rewrite inline photos for those groups. New and replaced photos take the normal store path. Removing a photo sends an empty slot or omits it. After a save whose answer was lost, the draft may hold that save or the one before it, so the app uses the marker only for a photo that both have at that position and sends the others again (#1499). A missing source slot fails the write. Panel photo markers still require a matching marked part. The list excludes the disc, parsed disc details, recon lines, photo bytes and media references. Only the owning dealer can request the complete saved form.

A draft row can also hold where the car was loaded (`loaded_location`, #1563), beside its photos and data. `LIST_PROJECTION` in the same module leaves it out of the lists and the save answers, and opening a draft leaves it out too.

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
  A --> L[Opted-in owner recon link]
  L --> T{Current owner and bound line}
  T -->|Yes| V[Conditional GET or display bytes]
  T -->|No| X[Refuse]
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
 A->>M: Prepare original, display and thumbnail
 A->>D: Record a hold on the keys under sweep lock
 A->>M: Write all variants, no lock held
 A->>D: Swap the hold for the scoped upload claim under sweep lock
 C->>A: Submit with references
 A->>D: Record a hold on new inline keys under sweep lock
 A->>M: Store new inline objects, no lock held
 A->>D: Recheck scope and claim, drop the hold, under sweep lock
 A->>D: Persist manifest and submission
```

### Upload backoff (14 December 2026, #361)

[The background uploader](../../mobile/src/utils/photoUploads.ts) dispatches a
photo POST once. A lost answer may already have created a reference, so the
queue releases the slot and marks that attempt failed. The existing submission
fallback can still include the original photo. This can enlarge the eventual
submission when service is intermittent. A completed reference remains usable
only by the session that requested it. The three concurrent upload slots and
the server's ownership and size checks are unchanged.

### Reconditioning photos sent by upload (#1029)

Photos on a reconditioning line upload in the background when the dealer adds
them, or when a draft or a re-submission opens. The
[submit action](../../mobile/src/features/submit/hooks/useSubmitAction.tsx)
then sends their references on the lines, beside the car's own photos. The
[submission route](../../backend/routes/submissions.py) checks every reference
together. Each must belong to the user and dealership, be unexpired and be
unused. All are claimed once inside the write. The manifest takes the copies
made when the photo arrived, so submitting does no image work again. When the
lines keep their photos (the storage stages before the cutover), the record gets
the uploaded photo itself, never a reference.

On a line, the app writes the reference as `upload://<id>`. The
[form validation](../../backend/models/submission.py) turns it into the usual
`upload:<id>`. A server that predates this would drop a plain reference without a
word. It refuses the `upload://` form with a 422 before saving anything. The app
then sends the photos themselves, once, with the same idempotency key. This
protects a submission that reaches an older server during a deploy or a rollback,
whichever server took the upload. A failure that may have saved the car is never
repeated.

Submit waits for unfinished uploads while one arrives at least every 15 seconds.
A failed upload doesn't lengthen the wait. After 15 seconds without an arrival,
Submit sends the remaining photos themselves. The app remembers every upload an
open form holds, however many there are, and the ten newest others.

On the local preview with six car photos and ten recon photos, the wait after the tap
fell from 11.5 to 0.2 seconds at 2 Mbps with uploads finished. The request fell
from 2.69 MB to under 0.01 MB. At 0.5 Mbps with uploads still running, the wait
fell from 81 to 45 seconds.

### Local restoration checks (#277, 14 December 2026)

The live sweep and the [offline checker](disaster-recovery.md) share manifest discovery and content addressing in `core/media_refs.py`. Originals, display copies and pending thumbnails use their existing kind and the first 40 hexadecimal characters of SHA-256. The offline path also validates the expected folder for each entry. It follows the server-owned media fields in drafts and adverts and the records inside trash bundles. Choosing encrypted object verification prevents an intact database copy from masking a missing object.

### Upload and submission writes (#923)

Since 16 December 2026, photo uploads and new submissions and re-submissions store their files **before** taking the sweep lock. A short transaction first takes the lock and inserts a hold row in `photo_uploads` (id `hold-…`) naming the keys in manifest form. A sweep that was running has then finished, and any later sweep keeps the keys, including bytes that already sat unnamed in the store. The files are written with no lock or transaction held. Under the lock, an upload swaps the hold for its upload row. A submission claims its uploads, deletes the hold and writes the manifest in one transaction. If the hold has gone (expired after `PHOTO_UPLOAD_HOURS`), `put` stores the files again under the lock. A failed or refused write releases its hold, and the sweep removes the unused files. A hold left by a crash expires with the uploads. Sweeps from older builds read holds as ordinary references. Recovery checks and the R2 certification snapshot skip holds because their files may not be stored yet. Request and object counts stay the same. Each write adds one small row insert and delete and a second short lock. Successful submissions also log `stage_hold_ms` and `stage_store_ms`. A draft with new photos stores them first in the same way since #1499. Advert, profile, helpdesk and licence-disc writes still store under the lock.

The two clean-ups of unused files (photos, and stored PDFs in private storage) list and compare the whole store with no lock held (#1499). Only when there is something to delete do they take the lock, for 200 files at a time, and they read the names again under it before each batch, so a file named meanwhile is kept. A clean-up with nothing to delete no longer makes a save wait.

Moving files to a new encryption key (#1499) needs no lock either. Each object is written back under its own name with `If-Match`, so private storage takes it only while it still holds the copy that was read. The content and the browser address stay the same. Only an ownership report file gets a new name, and its old copy is an unused file for the next clean-up.

Earlier (#923 part 1, PR 987): [Photo storage](../../backend/core/photo_store.py) sends a batch to the chosen write store. [PostgreSQL](../../backend/core/storage.py) looks up existing keys in one narrow query and writes missing rows serially on its transaction connection. [R2](../../backend/core/r2.py) uses three workers under the existing eight-thread store limit. Each object still receives its own seal and PUT. This trades some simultaneous CPU and memory for a shorter lock hold without adding requests.

Failures and cancellation drain started calls before releasing the sweep lock. A failed claim or write rolls back database changes. External objects without references remain eligible for the normal sweep. [Batch tests](../../backend/tests_docstore/test_r2_storage.py) check concurrency and draining. [Upload tests](../../backend/tests_docstore/test_photo_uploads.py) exercise claim rollback and retry.

## 3. Configuration and limits
| Variable / constant | Default or requirement |
| --- | --- |
| MEDIA_STORE | postgres; r2 with complete valid config; fallback logged |
| R2_ENDPOINT / R2_BUCKET | Cloudflare S3 HTTPS endpoint, private bucket |
| R2_ACCESS_KEY_ID / R2_SECRET_ACCESS_KEY | bucket-scoped Object Read & Write secret pair |
| FIELD_ENCRYPTION_KEY | AES-GCM object sealing, required production. A file names the key it was sealed with. The [key command](deployment-and-release.md#protected-data-rollout-and-rollback-14-december-2026-362) moves files to a new first key under the same name (#1499) |
| PHOTOS_OFF_RECORD | staged cutover flag; confirm DB marker and compatible deployment |
| PHOTO_DISPLAY_EDGE / PHOTO_DISPLAY_QUALITY | 1000 px / 80 WebP |
| PHOTO_UPLOAD_MAX_MB / PHOTO_UPLOAD_SLOTS | 8 MiB / 2 |
| PHOTO_UPLOAD_HOURS | 24 h |
| PHOTO_CACHE_MB / PHOTO_GRANT_HOURS | See code and example; verify actual value |
| MAX_IMAGE_CHARS / MAX_REQUEST_BYTES | example single base64 photo 8 MB; request 48 MiB, only on the endpoints listed in [body_limit](../../backend/core/body_limit.py) and only with a session (#1508) |
| IMAGE_URL_HOSTS | Approved image source policy |
| Original processing | long edge 2400 px; max decoded 40 million pixels |
| Thumbnail | 480 px |
| Upload wait/queue | 10 s / 16 |
| R2 concurrency | 8 per store, 5 s connect, 30 s read, 3 attempts |
| STORED_DOCUMENTS_ENABLED / limits | versioned PDFs; see reporting reference. The newest kept version that matches is read and served, and a version that doesn't match is never read (#1649). The kind `profit` is retired (#833): its stored rows are kept, and no code builds or serves one |

R2 object names contain namespace/kind/content hash, not customer names. AES-256-GCM associated data binds object name; access through API not public R2. Photo response private,no-cache and ETag/304 after permission revalidation. Railway names for R2 pair, endpoint, bucket, media mode and off-record flag returned; actual Railway values and Cloudflare bucket settings unknown. Historical migration evidence corroborated EU storage; details private. This is historical copy evidence, not a live object inventory. See detailed Cloudflare reference for endpoint, checks and recovery.

## 4. Migration, reconciliation and failure tests
Before switching storage copy existing blobs/PDFs via r2_copy.py, compare referenced-object inventory and synthetic decrypt/byte hashes, confirm all workers support new mode, verify reads in both modes and hold rollback copy until owner accepts. Off-record conversion has scripts/photos_cutover.py and photos_back_on_records.py; do not run based solely on flag names. Dropping DB copies is destructive and requires independent recovery proof. Reconcile missing reference, orphan, expired staged upload, trash restore, duplicate hashes and old URL cases. Test test_r2_storage, test_photo_store_rows, test_photo_display_copy, test_photo_uploads, test_draft_photos, test_recon_photos, test_session_user_photos, test_stored_documents_bounds. Do not inspect real customer media for this docs task.


## Provider evidence boundary

Dated provider observations are summarized in the [database](neon-live-catalog-2026-12-09.md), [edge](cloudflare-live-configuration-2026-12-09.md) and [hosting](hosting-configuration-2026-12-09.md) public-safe summaries. Actual settings and identifiers belong in private evidence; current verification is outstanding.

## Vehicle condition photos (#965, #1012, #1033)

Each selected detailing service can use up to three existing panel photo slots keyed by its service ID. The viewer requests saved evidence on demand. Removing a selection leaves previously captured evidence available under previous photos.

Each tyre, rim and mechanical system has its own three slots. For example `left_front_rim__2` stays with the rim even if the tyre price changes. The eight bundled `inspection-*.webp` illustrations are shared across vehicles. They never enter the private photo manifest.

The first slot retains the part ID. Two optional slots append `__2` and `__3`. Before submission the dealer can replace or remove a staged image. After submission, the owner can fill empty slots and inspect the originals. The API verifies uploaded references against the user and dealership, checks that display images decoded, and merges the private entries under the submission lock. Each new entry records the actor, UTC time and take-on flag. On resubmission, the server retains the previous capture details only when the same slot has the same original content key. New or replaced photos receive fresh details. Viewing an older image without metadata treats it as a take-on photo.

## Reconditioning display images (#609)

[The photo store](../../backend/core/photo_store.py) signs a link only for a decoded WebP bound to the matching line and index. Identical entries within a record reuse a grant. Existing inline values win and other legacy entries retain display fallback. No new objects or manifest fields are written. Six generated photos across two lines took 2,467,149 bytes as inline JSON and 4,253 bytes with signed paths in a local example. Viewing each distinct image still requires a separate authorized request.

## Storage diagnostics (#1043)

`backend/core/r2.py` measures each logical `R2Blobs._run` call around the existing bounded dispatch. Timing includes thread queueing, SDK retries and body consumption inside the operation. A successful return is counted once, an exception once, and a cancelled wait has no inferred provider result. The instrumentation does not open another connection, retry a write or change the caller's result if the meter fails.

The fixed `File storage SDK` label appears in Operations alongside any separately metered HTTP storage traffic. These are local call counts, not storage invoices or a bucket audit. No key, object path, content, signature, namespace or dealership is included. The separate storage meter never feeds the provider paging policy.

## Media read fallback (#1158)

Within an API GET, eligible content-addressed R2 reads can try the verified Cape Town mirror after a transport failure or recognised transient service error. A missing key, denied request or invalid ciphertext never authorises a retry there. The reader authenticates the original object name and verifies its content digest again. Keep writes, migration certification, sweep operations and rollback checks on R2. New media remains exposed to an outage until its first successful verification.

See [development recovery](../modules/development-recovery.md) for configuration, verification and rollback.

## Simultaneous display downloads (#1196)

After individual access checks, [photo_store](../../backend/core/photo_store.py) joins reads for the same immutable display key within one event loop. At most 128 different in-flight reads are tracked. Additional distinct misses take the ordinary storage path. One cancelled viewer cannot cancel another's download. Failures leave the registry on completion so a retry can read again. Only successful bytes enter the existing memory budget. The registry contains no grants or access decisions.

## Cloudinary removed (#148)

The owner confirmed on 16 December 2026 that Cloudinary holds no files, and asked for it to be removed. The [cover view](../../backend/core/cover_view.py) no longer passes on any photo link: other dealers see only photos served from the store. [media_safety](../../backend/core/media_safety.py) accepts and fetches links only for hosts named in `IMAGE_URL_HOSTS`, which is empty by default, so by default a photo field must be image data. The owner's own pages still show an existing manifest `{"url": …}` entry as stored. The admin queue shows an imported car's list photo when it is an https link to one of those hosts, with a page and on its own (`listed_photo`), and leaves out any other link (#1459). The privacy policy no longer lists Cloudinary as a processor. Every other kind of file was already in the photo store, in private R2 when `MEDIA_STORE=r2`.

## Photo upload retry (#1023)

`mobile/src/utils/photoUploads.ts` sends a photo again after a definite 429 or 503 refusal once `Retry-After` has passed (at most twice, waits up to 60 seconds). Uncertain failures are never repeated. Fewer photos fall back to being sent whole at Submit on a busy server.

## List photo and sign-in tab order (#1275, #1276)

A car's list photo (`submissions.thumbnail`) is now made in the app's photo order, Front Quarter first (`core.storage.THUMBNAIL_SLOTS`), the photo every gallery opens on. Before, it was made from Front first, so a car opened from Give cover showed its card photo and then switched to Front Quarter. Cars made before the change get their list photo again once: `photo_store.refresh_list_photos` runs at start-up after the photo move, for cars whose stored photos include both Front and Front Quarter, from the Front Quarter display copy already stored (no original is read). Its row in `migrations`, `list-photo-front-quarter`, is a checkpoint: after each batch it keeps the last car scanned (`after`), the cars that failed (`failed`) and the running count (`cars`). A car that fails is logged; the next start retries only the failed cars and carries on from `after`, so no car that succeeded is read or encoded again (#1277 review). `done_at` is set when none is left failing. A car whose photos were still on its record when the run was recorded (its move had failed) gets its list photo made again when the move succeeds, if it has both Front and Front Quarter; every other list photo is left exactly as it was, so the way back still restores records exactly (#1277 review). Cost: one display copy read (about 100 KB) and one small write per affected car, once; new cars cost nothing extra.

## Media for private Cover Certificates (#1379)

An authorised certificate render reads only the allowlisted display media through the existing manifest and shared display cache. Fingerprint rechecks use media identities and positions, not another download of display bytes. Personalised PDFs are not written to Neon or object storage; existing image assets and owner PDFs follow their existing storage and recovery rules. Missing or corrupt display media fails generation rather than producing a misleading certificate.

## Reading images for dealer reports (#1302)

cover_pdf_inputs binds main display slots and matching repair lines to their content keys. Inline records take precedence. On a build, it checks the in-memory display cache, batches unique misses, verifies type and digest, then reconstructs the image fields off the event loop. The dealer projection still sanitises every included image. A saved copy and its final recheck only need metadata for manifest-backed photos. Missing or corrupt display bytes fail the build and prevent publication of an incomplete PDF. The route logs the affected submission key for repair.

## Concurrent picture reads (#1302)

A covering dealer’s detail view reads its media references together. Each image grant still checks the viewer and the current manifest. Authorised cover profiles share one manifest lookup per page. Successful uploads and verified report reads can populate the bounded local display cache. A cold process still reads storage. Do not count warm cache hits as proof of cold storage speed.

## Image execution bounds (#1304)

Image decodes, photo transformations and profile checks use the image executor. It admits four waiting jobs per configured image slot. A cancelled request holds its place until submitted work really ends. Report rendering and stored-file checks have separate limits. The private storage and dealer visibility rules apply before serving an image on any replica.

## Startup and request performance (#1444)

Standard display photos use the vehicle and six projected manifest slots from one database snapshot. Cover agents still require a matching WebP in those slots. The authorised fallback handles private positions, licence discs, panel photos and recon evidence.

The browser gallery uses the same image element for display and measurement. It gives the selected picture high fetch priority and the filmstrip and neighbours low priority. Adjacent images stay mounted for stepping back. Changed signed links must load again. The browser permissions and cache rules are unchanged.

## Deal Outcomes thumbnails (#1444)

Pending, done and no-deal cars share the same per-response budget of 96 references and 4 MiB of inline image strings. The key binds the current user, vehicle and picture. Reusing a thumbnail after a bucket change requires a new authorised row. The gallery still uses its normal signed image requests.

## Photos after the rows (#1459)

The small list photo stays on the car's record and is still made and checked as before. What changed is when it is sent. On the first In Progress page with up to two cars and no search, My Valuations can include thumbnails up to 65,536 characters after the same `listed_photo` check (#1474). Larger pages omit the thumbnail field before reading rows. Otherwise My Valuations, History and Deal Outcomes send rows first, and `GET /api/submissions/photos` returns the small photos of the rows on screen. An imported car's photo link passes `listed_photo` there too. When the photo move or the front-quarter run makes a list photo again, it writes `thumbnail_rev` with it, and the lists send that so an app drops the photo it kept. The light copy of a car holds no photo and no photo list, so finding a car no longer unpacks them. The [photo store](../../backend/core/photo_store.py) finds the car through the copy and reads its photo list from the full record.

## Revalidation after renewal (#1444)

Quiet renewal preserves the signed URL inside its existing expiry period by using the last authentication time when it is no later than issuance and after the account cutoff. The URL still binds the same vehicle path, family, user, password version, session generation and acting scope. A browser must revalidate and the API must authorise the current photo before sending a 304. The disc remains no-store.

## Loading and response times (#1444)

[Report tiles](../../backend/pdf_valuation/vehicle.py) process up to two photos concurrently within the existing bounded report pool. Results retain slot order and admission failures abort the grid. JPEG decoder targets account for EXIF rotation before cropping. Original media, access rechecks, fingerprints and signing requirements remain in force.

## Photo position in the full-screen viewer (#1499)

The [full-screen viewer](../../mobile/src/components/PhotoCarousel.tsx) names the photo and counts its position. Phones report the end of a swipe; browsers don't, so there the position is read once the slides have been still for a tenth of a second. The arrows' own scroll never counts the photos it passes. No picture is read again. A person's Photos window in the cockpit reads their stored pictures once per person opened, not each time the cockpit draws itself.

## Dealer gallery requests (#1444)

For ordinary home dealership display galleries, [the account lookup](../../backend/core/auth.py) projects the vehicle and its display descriptors together. The media route rechecks readability and signs the permitted links. Original photos, agent views and legacy inline pictures keep their ordinary reads. Compare metadata latency separately from the bytes downloaded from storage and the time to paint an image.

A light detail request from a home dealer can bundle the display links. The [gallery read](../../backend/routes/submissions.py) checks vehicle ownership and submitter consistency and confirms the absence of orders or covers within its snapshot before omitting those follow-up reads. Populated lists use their normal enrichment. Legacy or malformed descriptors fall back. The browser still revalidates protected photos. Test a removed gallery, an older server and access loss.

## Fewer database round trips (#1444)

Opening a car reads its recordings and the list of its recon photos in the same statement as its covers. The covers on a car come with the [pictures](../../backend/core/user_photos.py) of the people who gave them. The access check on the car still comes before any of them is used. A draft save that adds no photo bytes skips the sweep lock in [photo_store](../../backend/core/photo_store.py). Photo URLs, signatures and cache rules are unchanged.

## Photos for the rows on screen (#1444)

The small list photo is made, checked and stored as before. The lists named in the [API document](api-architecture.md#photos-for-the-rows-on-screen-1444) no longer read it from the database with their rows. It is read for 12 cars at most, when their rows come on screen, and passes the same [card checks](../../backend/core/cover_view.py) as before.

## First report and saved searches (#1499)

[Storing](../../backend/core/stored_documents.py) the owner's first Trust Report for a car queues one saved-search scan in the same transaction. The scan reads the car's fields, never the PDF or a photo, and stored versions, limits and object names are unchanged. A covering dealer's copy and the reconditioning sheet queue nothing.

## After the UX check of 25 December 2026 (#1536)

The seal on a new PDF names "TradeApp" as the signer and in its reason. The digest, certificate and checks are unchanged, and a PDF sealed before the change still verifies.

## Photos kept when a car loaded unseen is completed (#1533)

An unseen car can already hold recon and inspection photos. Completing it ([condition route](../../backend/routes/submission_condition.py)) writes one manifest update, inside the car's transaction:

- **Recon.** `rebind_recon` ([photo store](../../backend/core/photo_store.py)) keeps each saved line's entry with its line, by the line's old place, and puts the new lines' prepared entries beside them. A saved photo that can't be matched to a line stops the save (409).
- **Inspection photos.** `append_panel_photos` merges the new slots with the saved ones and refuses a slot already taken.
- **Lock.** The new files are stored before the transaction. The manifest is written last, after the dealers' notices, so the sweep lock is held for that write and the commit only.

## Revision history

| Date | Version | Change |
| --- | --- | --- |
| 2026-12-15 | 3.11 | Media read fallback for development (#1158). |
| 2026-12-14 | 3.5 | Reconditioning display images in review for #609. Scope limited to this change. |
| 2026-12-09 | 1.0 | Initial living reference; refresh with relevant changes |
| 2026-12-09 | 2.0 | Engineering configuration, implementation and operational verification expanded |
| 2026-12-09 | 2.1 | Added dated Neon/Cloudflare verification and remaining gaps |
| 2026-12-09 | 2.2 | Rechecked Cloudflare source and corroborated EU R2 destination; documented remaining permission and runtime gaps |
| 2026-12-09 | 3.0 | Source-depth implementation, configuration, sequence/state and failure contracts |
| 2026-12-09 | 3.1 | Cross-referenced dedicated module contracts |
| 2026-12-12 | 3.2 | Added “Panel photos” (#948). Only this section was checked. |
| 2026-12-13 | 3.3 | Updated vehicle condition photos for #965. Review limited to this section. |
| 2026-12-14 | 3.4 | Documented bounded batch writes and failure handling in review for #923. |
| 2026-12-14 | 3.5 | Documented local manifest, content and encrypted object verification (#277). Only this section was checked. |
| 2026-12-14 | 3.6 | Documented upload fallback after a lost response (#361). Review limited to this section. |
| 2026-12-14 | 3.7 | Updated vehicle condition photos for wheel and mechanical findings (#1012). Only this section was checked. |
| 2026-12-14 | 3.8 | Added “Reconditioning photos sent by upload” (#1029). Only this section was checked. |
| 2026-12-14 | 3.9 | Documented Detailing in the vehicle condition section (#1033). Reviewed this section only. |
| 2026-12-14 | 3.10 | Storage SDK timing scope (#1043). Only this change was reviewed. |
| 2026-12-16 | 3.11 | Simultaneous display downloads (#1196, scoped review). |
| 2026-12-16 | 3.12 | The stored kind profit is retired (#833). Only this row was checked. |
| 2026-12-16 | 3.13 | Uploads and submissions store files before the sweep lock, behind a hold (#923). Only that section was checked. |
| 2026-12-16 | 3.14 | Cloudinary removed (#148, in review). Only that section was checked. |
| 2026-12-16 | 3.15 | Photo uploads retry after a definite refusal (#1023). Only that section was checked. |
| 2026-12-17 | 3.16 | List photo is Front Quarter first, with a one-time refresh (#1275). Only this section was checked. |
| 2026-12-17 | 3.17 | A car moved after the list photo run is recorded gets its Front Quarter list photo (#1277 review). Only this section was checked. |
| 2026-12-17 | 3.18 | The list photo run resumes from a checkpoint and retries only failed cars (#1277 review). Only this section was checked. |


### On-device standard vehicle photo quality (#1347)

In [the shared submission hook](../../mobile/src/features/submit/hooks/usePhotosAndRecon.tsx), the requested picker determines whether the six standard vehicle views receive photo checks. Phone camera shots must be landscape. Native builds use picker dimensions. Browsers and installed PWAs use [photo quality](../../mobile/src/features/submit/photoQuality.ts) after compression. Gallery and desktop uploads bypass orientation, quality, duplicate and provider checks, retain normal file processing and supersede any pending camera result for that slot. Licence discs, panel and recon evidence, documents and profile photos are unchanged. The diagram shows the browser flow.

```mermaid
flowchart TD
  Pick[Camera or gallery] --> Compress[Existing local compression]
  Compress --> Scope{Session and form current}
  Scope -->|Yes| Source{Requested picker}
  Source -->|Gallery or file| Stage[Update slot and background upload]
  Source -->|Camera| Decode[Decode displayed JPEG]
  Scope -->|No| Discard[Discard]
  Decode --> Check[Dimensions and bounded pixel sample]
  Check -->|Rejected| Dialog[Themed retake guidance]
  Check -->|Accepted| Current{Session and form current}
  Current -->|No| Discard
  Current -->|Yes| Stage
```

Initial thresholds: width must exceed height, minimum 800 x 480 pixels, sample long edge 160 pixels, severe dark/bright exposure based on luminance mean and pixel distribution, and low detail based on Laplacian energy and gradient. A decode failure or 5-second decode timeout refuses the selection. Browser decoding uses displayed orientation (including EXIF when the existing compressor falls back to an original). No automatic rotation or crop to disguise a portrait capture. No AI/provider request, additional transfer, persistence or API contract change; additional local decode plus at most 25,600 sampled pixels, not on navigation or server request paths. No actual phone timings or field false-positive rates measured yet; calibrate with varied vehicle colours, interiors, lighting, real iOS/Android camera/gallery EXIF cases and compare selection-to-preview latency before release. Synthetic cases in [photoQuality.test.ts](../../mobile/__tests__/photoQuality.test.ts) cover the deterministic thresholds. Heuristics cannot determine vehicle identity, framing or angle and are not a server-side enforcement/security guarantee.

### Automatic mobile view checks (#1350, draft PR #1349)

After the local gate accepts a new standard camera shot, both standard and guided mobile web/PWA capture use the same bounded [photo-check queue](../../mobile/src/features/submit/hooks/useStandardPhotoChecks.ts). The original upload waits for the candidate decision; other inspection work remains independent. A 640 px JPEG copy is sent only when the development feature flag permits, after exact duplicate checking. One check at a time per form, latest selection per slot, no automatic retry, no check on restored photos or desktop/native capture. Confirmed non-vehicle and duplicate results reject; other feedback is advisory and attached to the current slot; replaced photos and session/form changes invalidate late results. Provider failure preserves the original and manual review remains available. No additional paid calls from the guide itself.

CI calibration follow-up (#1347): the severe-dark mean cutoff is 25 on the 0–255 luminance scale (with over 90% of pixels below 50); the textured 16/42 synthetic dark scene remains eligible, while uniform 15 and textured 8/32 still reject. Real vehicle and device calibration remains outstanding. Camera scope tests substitute a deterministic quality result for the synthetic picker URL and cover rejection, evidence bypass and a session change during the check.


### Confirmed non-vehicle rejection (#1353, proposed)

On development phone web/PWA, new standard photo candidates stay in the bounded in-memory check queue after local quality validation, outside the accepted draft and upload staging. The dealer can continue condition work and capture other slots. A confirmed `not_vehicle` result rejects the candidate (no slot replacement, no original upload); a prior accepted image stays in place. A repeat of a rejected JPEG digest in the same form is rejected locally without another paid call, even for another slot. Exact duplicate candidates also reject before paid processing. Other angle/framing warnings, uncertain responses and provider outages remain advisory/manual fallback as before; the gate is not proof of vehicle identity and is not a server-side integrity guarantee. The normal validation refuses advancement/submission while a candidate is pending or a required slot remains empty. Draft saving includes accepted photos only. No automatic retries, no analysis of restored photos, and no changes to desktop/native or evidence capture. Device tests and provider accuracy remain unverified.

Review correction (#1353): a superseded request does not create a cached unavailable verdict; a later explicit retake is checked again. A completed verdict may be retained within the same form/auth scope even if the slot was replaced, so a confirmed non-vehicle digest remains blocked. No automatic retries. Each slot retains at most 24 completed distinct decisions; once full, new unverified candidates use the existing manual-review fallback, as do genuine provider outages. This is not fail-closed validation when the service cannot verify a photo. Queue work is serial (each provider request has a 32-second deadline), so rapid captures may wait for earlier candidates; other condition work remains usable. A small copy leaves the device for processing, disclosed before capture.
