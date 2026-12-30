# Advertising beta and creative storage

**30 December 2026 · #216 · in review.** Source-verified against [the starting revision](https://github.com/seantunley/tradeapp/tree/be2c25e681126167bdc9c614b15c755273135bf4) and this change. This describes the branch. Hosted rollout and provider settings are unknown. [Technical library](technical-reference.md).

## Scope and architecture

[Advertising](../../mobile/src/components/AdminAdvertisingScreen.tsx) remains in the web cockpit under Labs with the Beta badge. [CampaignStudio](../../mobile/src/features/advertising/CampaignStudio.tsx) is a planning tool. No publishing operation, environment switch, automatic launch, targeting, impression or click events, external URLs or payments exist in this workflow. Dates only organise the planner. Home no longer requests adverts or imports the bundled examples. The [active route](../../backend/routes/ads.py) returns an empty array even to old clients. An already installed build may have its own sample artwork.

```mermaid
flowchart LR
    A[Admin cockpit] --> P[CampaignStudio]
    P --> V[PlacementPreview]
    P --> R[Admin ads routes]
    R --> S[(advertising_slots)]
    R --> B[Ad image adapter]
    B --> M[Photo store]
    R --> T[Recoverable trash]
    D[Older signed-in client] --> E[Empty active list]
```

## Placement proposals

[PlacementPreview](../../mobile/src/features/advertising/PlacementPreview.tsx) uses synthetic context and dealer colours. Only the cockpit imports it. The preview has a small image or initials, a Sponsored label, the advertiser, a headline, optional detail and optional inactive action wording. A failed image falls back to initials. It stays still. No dealer page reserves space or loads a creative.

| Key | Proposed location | Why it fits |
| --- | --- | --- |
| `recon_footer` | After [Recon suppliers](../../mobile/src/redesign/PhoneDirectory.tsx) | A workshop offer can sit apart from the dealer's own contacts. Start here. |
| `history_footer` | Below [Valuation History](../../mobile/src/redesign/history/HistoryRedesign.tsx) pagination | Transport or stock preparation after browsing, away from valuations. |
| `reports_footer` | Below the saved list in [Reports](../../mobile/src/redesign/vin/VinReportsRedesign.tsx) | Keep the offer clear of the order form, results and PDFs. |

Before any delivery proposal, review these placements on actual dealer screens, including large text, keyboard navigation, and both mobile platforms. Prefer one static card at the end of a nonempty list, no repeat on refocus and a session dismissal. Keep Home, taking photos, submitting a car, offers, covers, payment, document content and sign-in clear. Delivery, audience policy, link review, privacy and measurement remain separate decisions under [#216](https://github.com/seantunley/tradeapp/issues/216).

## Data model and API

[Routes and validation](../../backend/routes/ads.py) retain the existing collection and six operations. No table, index, deployment variable or migration is added. All paths below are under `/api`.

| Request | Contract |
| --- | --- |
| GET /admin/ads?light=1 | Admin. Ten legacy rows including placeholders, image spec, up to 50 campaign summaries, campaign_limit and delivery_enabled false. No inline plan bytes. |
| GET /admin/ads/{slot_number} | Admin. One slot including its original if available. |
| PUT /admin/ads/{slot_number} | Admin. Numbers 1–10 maintain old bookings. Numbers 11–60 hold plans, independent of page position. Cross-use fails with 400. |
| DELETE /admin/ads/{slot_number} | Admin. Plans require the URL-encoded updated_at as revision. A missing or stale plan revision returns 409. Move to [Trash](../../backend/trash.py) with media references intact. Restore refuses an occupied number. |
| GET /ads/active | Signed in. Returns `{"ads":[]}` with or without light. No inventory lookup. |
| GET /ads/images/{image_hash} | Current admin or valid grant for that admin and path. Dealer receives 404 even for a booked legacy image. Recheck role and current reference before 304. |

A plan PUT contains `revision` (null on create, the last updated_at on edit), `campaign` and optional `image_base64`. A campaign requires advertiser (1–50 characters), headline (1–64), placement, start and end. Detail is optional up to 100 characters. Action is blank, Learn more, View offer or Get a quote. Other fields and states are refused. Start and end are inclusive South African calendar dates, at most 365 days apart. The UI derives Ended after the last day. Draft, Planned and Paused are planning states. Overlapping planned dates at the same location show a warning, including a shared boundary day. The warning does not reserve inventory.

Plans never set a top-level dealership or booking end. Duplicating a plan or using a legacy image creates a separate draft and leaves its source untouched. A stale save returns 409. The save records the actor, placement and state in the existing audit system. Search, date order, status filters and example previews use the loaded summaries locally.

Legacy writes take a registered dealership_id, image_base64 and duration_months (1–60). A same-dealership booking still within its window adds 30 days per month to its original term. The update reads the old booking inside the number lock. A repeated legacy request can extend the booking twice. The active field still describes the booking window only.

```mermaid
sequenceDiagram
    participant A as Admin
    participant R as Ads API
    participant S as Slot store
    participant M as Photo store
    A->>R: Save plan with revision
    R->>R: Validate fields and optional still image
    R->>S: Lock number and read revision
    alt Revision differs
        R-->>A: Conflict, reload
    else Revision matches
        R->>S: Write metadata and media reference
        opt New creative
            R->>M: Store bytes under sweep lock
        end
        R->>S: Write audit event and commit
        R-->>A: Saved plan, delivery off
    end
```

## Media, cost and recovery

Uploaded JPG, PNG or WebP must decode, match the declared type and be still images up to 3 MiB and 12 megapixels. Pixel validation runs in the bounded image pool. The recommended size is 1600 × 1000. [Ad images](../../backend/core/ad_images.py) follow the existing [staged photo store](media-architecture.md). Before reference support the row holds inline bytes. During compatibility it can hold both. After cutover the store holds the original and WebP display copy. A metadata-only edit advances the stamp only on a valid reference. A grant is bound to the path and session. Private cache entries require revalidation.

The cockpit fetches the summary and brief dealership directory. Plan rows add at most 50 small summaries. A light legacy list may still fall back to inline data for an unmigrated image. Editing with a current reference reuses its grant. Copying a creative fetches one original. No polling or paid call is needed. Disabled dealer delivery adds zero page requests. The old Home read and example carousel have been removed.

If a transaction fails, the previous plan remains. External objects may need the normal orphan sweep. Back up both records and media. Reverting only the cockpit leaves campaigns in storage. Retain the server denial when rolling back. An older API can expose legacy bookings and may omit later records from its bounded image lookup. No live rollback or recovery timing was measured.

## Verification

[API tests](../../backend/tests_docstore/test_ad_images.py) exercise isolation, grants, media staging, stale edits, removal, restore and invalid requests. [Cockpit tests](../../mobile/__tests__/adminAdvertising.test.tsx) exercise creation, date validation, placement selection, duplication, overlap warnings and original editor races. Offline fixtures are independent of hosted provider state.

## Revision history

| Date | Version | Change |
| --- | --- | --- |
| 2026-12-14 | 1.2 | Ad image validators and browser reuse in review for #609. Scope limited to this change. |
| 2026-12-09 | 1.0 | Initial source-depth module reference and acceptance criteria |
| 2026-12-13 | 1.1 | Added what the admin sees after saving or clearing a slot (#725). Only that sentence was checked. |
| 2026-12-13 | 1.2 | Documented the brief dealership selector (#745). |
| 2026-12-16 | 1.3 | Desktop Beta filters, image guide and uncharged placement actions (#1193). |
| 2026-12-16 | 1.4 | PR #1195 review of placement typography. The booking and upload contracts are unchanged. |
