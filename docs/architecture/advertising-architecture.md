# Advertising placements and image lifecycle

> **Historical baseline — 9 December 2026; not yet re-verified against current main (12 December 2026).** Do not treat this reference as a current deployment or business-rule certification. Reconciliation is tracked in [#909](https://github.com/seantunley/tradeapp/issues/909).

**Living reference v1.0 | 2026-12-09 | source baseline [7f4dd8cc](https://github.com/seantunley/tradeapp/tree/7f4dd8cc5cb00583186e71567c43f6e9a03ce164).** Source review on PR #766; deployed module availability, actual values and runtime outcomes not verified. [Technical library](technical-reference.md). Source defaults are not deployment evidence.

## 1. Module architecture and current commercial boundary

[Advertising routes](../../backend/routes/ads.py), [ad image adapter](../../backend/core/ad_images.py), [AdminAdvertisingScreen](../../mobile/src/components/AdminAdvertisingScreen.tsx), [media architecture](media-architecture.md). Ten fixed home advertising positions, assigned by an admin to a dealership, image and duration. No dealer screen shows them today: only the administrator's phone home reads the active list. A dealer-facing advert module is #216. Billing was removed in December 2026; no advertising charge, automatic refund or entitlement provider is implemented by these routes. Old clear-route comment about prepaid placement is historical, not an active payment policy. No click/impression attribution, auction or dynamic campaign engine established by this source.

```mermaid
flowchart LR
 A[Admin cockpit] --> R[Slot write API]
 R --> D[(advertising_slots)]
 R --> M[Photo preparation and staged storage]
 M --> B[(Photo blobs or sealed R2)]
 D --> H[Signed-in home active list]
 H --> G[Path-bound photo grant]
 G --> I[Authorized image route]
 I --> B
 D --> T[Trash on clear]
 T --> B
```

| Configuration | Source contract |
| --- | --- |
| AD_SLOT_COUNT | 10, slot_number 1–10 |
| AD_MAX_IMAGE_BYTES | 3 MiB decoded image |
| AD_RECOMMENDED_WIDTH / HEIGHT | 1600 × 1000 |
| AD_ASPECT_LABEL | 16:10 landscape; recommendation not proof enforced image dimensions |
| duration_months | integer 0–60 per request; extension adds to previous total; 0 only for a running booking of the same dealership (#1614) |
| MEDIA_STORE / PHOTOS_OFF_RECORD | Shared storage flags and staged marker, see media reference |
| PHOTO_GRANT_HOURS | shared photo grant default12h, capped by session |
| AD_CACHE_CONTROL | origin private,no-cache; edge v12 currently forces API no-store |

## 2. Slot record and timing

advertising_slots record contains slot_number, dealership_id, dealership_name snapshot, image_content_type, image_bytes, duration_months, starts_at, ends_at, created_at, updated_at, updated_by, legacy image_base64 and/or image_ref, image_ref_at. No schema-level foreign key observed. Public list serialization includes slot identity, dealer label, times, active, has_image and content type, not editor's original bytes by default when light flag used. Active = assigned in serializer and valid future end; active route filters image presence and ends_at>UTC now. No separate start scheduler; writes start immediately. Month = fixed 30 days, not calendar months. End computed starts_at+30×total months. Same dealership on still-active slot extends from existing starts_at and adds duration; expired/different dealership starts anew. 0 months changes the picture and keeps the start, end and total (#1614); without a running booking for that dealership it is refused with 400. Replacing an ended booking preserves its created_at. Saving another dealership over a running booking first moves that booking to the trash, picture included, in the same transaction, so it is restored as a cleared one is (#1614); the new row starts afresh. Per-request 60-month limit does not bound cumulative extensions.

```mermaid
stateDiagram-v2
 [*] --> Empty
 Empty --> Active: Admin assigns
 Active --> Active: Extend same advertiser
 Active --> Active: Change the picture, dates kept
 Active --> Trash: Replaced by another advertiser
 Active --> Expired: Time reaches ends_at
 Expired --> Active: New placement
 Active --> Trash: Clear
 Expired --> Trash: Clear
 Trash --> Active: Restore if still within dates
 Trash --> Expired: Restore after expiry
```

Expired slots may remain in database; active list excludes them. Clearing moves complete record into shared trash, preserving media references; not a direct permanent deletion or refund. One advert a slot is not held by a unique index. [Restoring](../../backend/trash.py) a cleared advert into a slot that has been booked again is refused with 409, which says to clear that slot first, and the entry stays in the trash. A save and a restore of one slot both take the transaction lock `ad-slot:<number>`, so they wait for each other (#1499).

## 3. API and media contracts

| Method/path (under /api) | Authorization and result |
| --- | --- |
| GET /admin/ads?light=1 | Admin, 10 slots including empty placeholders, image URLs, recommended image spec |
| GET /admin/ads/{slot_number} | Admin editor reads full original |
| PUT /admin/ads/{slot_number} | Admin, dealership_id, image_base64, duration_months; returns slot metadata, added_months, extended_from_active, replaced (the earlier booking went to the trash) |
| DELETE /admin/ads/{slot_number} | Admin, trash move, returns ok and slot number |
| GET /ads/active?light=1 | Signed-in user, active image/label/end list sorted by slot |
| GET /ads/images/{image_hash} | Current session or exact path grant; admin any referenced slot, ordinary user only currently active slot; conditional image response |

PUT checks number range400, base64 present/decodable400, decoded bytes <=3MiB else413, declared type JPEG/PNG/WebP else400, dealer exists else404. Base64 decoding permissive validate=False; normalization re-encodes canonical bytes. Actual image content validation depends on preparation phase; don't claim strict MIME authentication in all legacy cases. Image prep off event loop once refs_on (recorded sweep v2). The transaction takes the slot lock, reads the existing slot, upserts the row, then calls store_blobs with the sweep lock. When refs_on, stamp image_ref_at=updated_at; stale ref not served. Compatible phase retains inline, off_record removes it. Before v2 marker keeps inline only and clears refs. External R2 writes not rolled back by database transaction, use orphan sweep. Two extensions of one slot wait for each other and both count, since the slot is read under its lock (#1614); PUT is not idempotent. Repeating a successful PUT for active same dealer adds months again.

```mermaid
sequenceDiagram
 participant C as Signed-in home
 participant A as Ads list
 participant W as Edge
 participant I as Image route
 participant D as Current slot and auth
 C->>A: GET active light
 A-->>C: Image URL with scoped grant
 C->>W: GET image with optional If-None-Match
 W->>I: Forward without shared caching
 I->>D: Authenticate and find current authorized reference
 alt No current active ref
   I-->>W: 404
 else ETag matches
   I-->>W: 304
 else Authorized image
   I-->>W: WebP bytes
 end
 W-->>C: Private revalidation if eligible, otherwise no-store
```

Hash route 40 lowercase hex, scans at most50 slot projections and checks matching current reference; same hash allowed if any active matching slot. Does not expose arbitrary photo blob keys. ETag response only after current session/access check; returns404 if missing bytes. Old clients without light receive inline data URL or display fallback, preserving backward compatibility. Origin private revalidation does not imply shared cache or effective edge browser policy. See [PWA](pwa-architecture.md) and [Worker source](cloudflare-live-configuration-2026-12-09.md).

In the admin screen a saved or cleared slot closes the editor and shows one message. A refusal keeps the editor open with the server's reason (#725).

## 4. Observability, recovery and future work

Check active count, end timestamps, slot refs/image bytes, actor and audit history; use storage reference-aware sweep, not arbitrary deletes. Backup must cover slot and trash metadata plus encrypted images and keys. No dedicated campaign performance metrics or paid-placement reconciliation confirmed. If product introduces billing, scheduled starts, campaign targeting or impression analytics, define separate payment/entitlement state and privacy model, idempotent mutation key, unique campaign and slot overlap rules and explicit metric contracts; do not overload current duration logic.

Acceptance: invalid slot/dealer, unsupported/oversize image, extension 30-day calculation, expiry boundary, same image across active and expired slots, unauthorized hash and stale ref, conditional304 after session revoke, old/new storage flags, concurrent overwrite/extension, failed blob write, clear/restore and sweep race. [test_ad_images.py](../../backend/tests_docstore/test_ad_images.py) is inspected inventory evidence; tests not executed. Review all actual API paths and route guards before adding public advertising. See [audit](audit-and-logging.md), [data governance](data-governance.md), [billing](billing-architecture.md).

## Dealership selection

The [advertising screen](../../mobile/src/components/AdminAdvertisingScreen.tsx) uses the brief dealership list when targeting an advert. It needs names and identifiers. This avoids fetching payment details or counting valuation history for every dealership when the screen opens.

## Ad image validators and browser reuse (#609)

[The ad route](../../backend/routes/ads.py) already uses stable path grants for signed-in viewers. A conditional GET checks the current session and matching slot before comparing individual validators, including weak validators. A malformed partial match returns the image on an authorized request. An expired slot or a revoked session cannot get a 304. The [edge policy](../../infrastructure/cloudflare/worker.mjs) preserves private revalidation only on the exact 40-character lowercase hex image path and with the matching origin headers. Lists and rejected requests stay uncached.

## Desktop placement management (#1193)

Scoped source review on 16 December 2026 against main `50be7158` and #1193. [AdminAdvertisingScreen](../../mobile/src/components/AdminAdvertisingScreen.tsx) appears in Labs with a Beta label. An admin can still update real placements. The label does not switch on a sandbox or change the server-side authorisation described above.

Opening or refreshing the list requests `GET /api/admin/ads?light=1` and `GET /api/admin/dealerships?brief=true`. Counters and filters use this response locally. Unassigned slots are Free, assigned inactive slots have Ended, and active assignments split by image presence into Booked and Booked, no image. A notice at the top says that dealers don't see adverts yet, so no slot is called live (#1499). The upload guide reads the returned spec. Text uses the shared admin default, with the duration stepper retaining its numeric font. Filtering, sorting and opening the guide do not fetch image bytes. A failed initial read shows an error rather than an inventory of free slots.

Only the web cockpit opens this screen. Selecting a slot still fetches its full record by number before editing. Of two quick presses only the last slot pressed opens, whichever answer comes first, and the editor starts afresh for each slot, so one slot's picture and advertiser can't be saved into another (#1499). Closing the file window without a picture leaves the upload button ready. On wide desktop screens the image sits beside the dealership and duration. Save placement and Extend placement use the same existing PUT, and clearing a slot uses the existing DELETE. The extension warning and session checks remain in place. No payment or invoice request is sent. A successful mutation reloads the list, so an item can leave the selected filter. Reverting the UI does not undo saved placements. [Desktop examples](../design/admin-1193/README.md) use synthetic advertisers.

## After the UX check of 25 December 2026 (#1536)

The advert editor opens in the cockpit's one pop-up, [AdminDialog](../../mobile/src/features/admin-shell/AdminDialog.tsx). Slots, bookings and the API are unchanged.

## Correcting a booking (#1614)

The editor of a running booking starts at 0 months to add, so a new picture is saved without a longer run. Choosing another dealership needs at least one month, and the editor says that the running booking moves to the trash and can be restored. Clear slot shows for every booked slot, also one without an image. A booking has a picture and no link.

## Revision history

| Date | Version | Change |
| --- | --- | --- |
| 2026-12-14 | 1.2 | Ad image validators and browser reuse in review for #609. Scope limited to this change. |
| 2026-12-09 | 1.0 | Initial source-depth module reference and acceptance criteria |
| 2026-12-13 | 1.1 | Added what the admin sees after saving or clearing a slot (#725). Only that sentence was checked. |
| 2026-12-13 | 1.2 | Documented the brief dealership selector (#745). |
| 2026-12-16 | 1.3 | Desktop Beta filters, image guide and uncharged placement actions (#1193). |
| 2026-12-16 | 1.4 | PR #1195 review of placement typography. The booking and upload contracts are unchanged. |
