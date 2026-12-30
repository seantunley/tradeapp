# Advertising beta and creative storage

**30 December 2026 · #216 · in review.** Source-verified against [the starting revision](https://github.com/seantunley/tradeapp/tree/be2c25e681126167bdc9c614b15c755273135bf4) and this change. This describes the branch. Hosted rollout and provider settings are unknown. [Technical library](technical-reference.md).

## Scope and architecture

[Advertising](../../mobile/src/components/AdminAdvertisingScreen.tsx) remains in the web cockpit under Labs with the Beta badge. [CampaignStudio](../../mobile/src/features/advertising/CampaignStudio.tsx) supports eight placements, advertiser records, inventory and a simulator. Dates, bookings and targeting apply to the simulator alone. There is no publishing operation, delivery switch, white-label policy, paid call or payment. Home no longer requests adverts or imports the bundled examples. The [active route](../../backend/routes/ads.py) returns an empty array even to old clients. An already installed build may have its own sample artwork.

```mermaid
flowchart LR
    A[Admin cockpit] --> P[CampaignStudio]
    P --> V[PlacementPreview]
    P --> R[Admin ads routes]
    R --> C[Campaign rules and test rotation]
    C --> G[Group membership and dealership province]
    C --> S[(advertising_slots)]
    R --> S
    R --> B[Ad image adapter]
    B --> M[Photo store]
    R --> T[Recoverable trash]
    D[Older signed-in client] --> E[Empty active list]
```

## Placement proposals

[PlacementPreview](../../mobile/src/features/advertising/PlacementPreview.tsx) uses synthetic context and dealer colours. Only the cockpit imports it. The preview has a small image or initials, a Sponsored label, the advertiser and optional logo, a headline, optional detail and optional inactive action wording. The editor can fall back to initials. [Saved previews](../../mobile/src/features/advertising/SavedPreview.tsx) wait for the browser to load both the campaign artwork and the advertiser logo when present. A failed asset blocks submission, approval and test impressions. Text-only cards need no image request. It stays still. No dealer page reserves space or loads a creative.

| Key | Proposed location | Why it fits |
| --- | --- | --- |
| `recon_footer` | After [Recon suppliers](../../mobile/src/redesign/PhoneDirectory.tsx) | A workshop offer can sit apart from the dealer's own contacts. Start here. |
| `history_footer` | Below [Valuation History](../../mobile/src/redesign/history/HistoryRedesign.tsx) pagination | Transport or stock preparation after browsing, away from valuations. |
| `reports_footer` | Below the saved list in [Reports](../../mobile/src/redesign/vin/VinReportsRedesign.tsx) | Keep the offer clear of the order form, results and PDFs. |
| `home_partner` | Home below quick actions | Keep work and alerts first. |
| `cover_inline` | Give Cover after every 14 vehicles | Separate sponsored stock services from the bidding controls. |
| `valuations_footer` | Below My Valuations | A dealer service can follow the list. |
| `desk_footer` | After the Trading Desk summary | Separate commercial services from negotiations. |
| `partner_offers` | Proposed Partner Offers page | Feature one promotion. |

These are synthetic placement studies. Check layout, dismissal, accessibility and privacy on the actual dealer screens before considering delivery under [#216](https://github.com/seantunley/tradeapp/issues/216). Keep sign-in, payments, orders, price decisions, documents and photo capture clear.

## Data model and API

[Routes and validation](../../backend/routes/ads.py) retain the existing collection and extend it to nine operations. No table, index, deployment variable or migration is added. All paths below are under `/api`.

| Request | Contract |
| --- | --- |
| GET /admin/ads?light=1 | Admin. Ten legacy rows including placeholders, image spec, up to 50 campaign summaries, campaign_limit and delivery_enabled false. Also profiles, rates, province options and up to 500 group names and IDs with an overflow indicator. No inline plan or logo bytes. |
| GET /admin/ads/{slot_number} | Admin. One record from 1–160 including its original if available. |
| PUT /admin/ads/{slot_number} | Admin. Numbers 1–10 maintain old bookings. Numbers 11–60 hold plans, independent of page position. 61–160 hold profiles and 161–168 hold placement rates in the table order. Cross-use fails with 400. |
| DELETE /admin/ads/{slot_number} | Admin. Plans require the URL-encoded updated_at as revision. A missing or stale plan revision returns 409. Move to [Trash](../../backend/trash.py) with media references intact. Restore refuses an occupied number. |
| POST /admin/ads/{slot_number}/review | Admin. Revision, decision and optional note of up to 200 characters. Return requires a reason. |
| POST /admin/ads/tools/preview | Admin. Placement, dealership_id, event and ticket for test events. No eligible booking gives selected null. |
| GET /admin/ads/tools/reports | Admin. Campaigns with daily test counts only. No viewer or ticket data. |
| GET /ads/active | Signed in. Returns `{"ads":[]}` with or without light. No inventory lookup. |
| GET /ads/images/{image_hash} | Current admin or valid grant for that admin and path. Dealer receives 404 even for a booked legacy image. Recheck role and current reference before 304. |

A plan PUT contains `revision` (null on create, the last updated_at on edit), `campaign` and optional `image_base64`. A campaign requires advertiser (1–50 characters), headline (1–64), placement, start and end. Detail is optional up to 100 characters. Action is blank, Learn more, View offer or Get a quote. Optional fields include profile_id, province, group_id, priority, daily_cap and destination. The latter is an inert HTTPS address on the exact approved domain with an optional simple path. A filename such as /offer.html is allowed. Query strings, fragments and standalone dot segments are refused. The campaign and advertiser editors show the relevant validation reason from a 422 response or a short prompt to check the details. Unknown fields and publishing states are refused. Start and end are inclusive South African calendar dates, at most 365 days apart. The UI derives Ended after the last day. Draft, Planned and Paused are planning states. Overlapping planned dates at the same location show a warning, including a shared boundary day. The warning does not reserve inventory.

Plans never set a top-level dealership or booking end. Duplicating a plan or using a legacy image creates a separate draft and leaves its source untouched. A stale save returns 409. The save records the actor, placement and state in the existing audit system. Search, date order, status filters and example previews use the loaded summaries locally.

Legacy writes take a registered dealership_id, image_base64 and duration_months. New bookings require 1–60 months. For a running booking of the same dealership, zero changes the picture and keeps the dates. Positive months each add 30 days to the stored end. A repeated positive request can extend the booking twice. A different dealership replacing a running booking moves the previous booking and picture to recoverable Trash under the same lock and transaction. The response includes a replaced flag. Clear the new booking before restoring the previous one. The active field still describes the booking window only.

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

## Review and simulation

[Commercial tools](../../mobile/src/features/advertising/Commercial.tsx) maintain pending, approved or archived profiles for partners, manufacturers and registered dealerships. Manual drafts can be saved before selecting a profile. A rate card defines concurrent reservations (1–50) and daily ZAR cents (0–100,000,000). Each day in the inclusive range costs the same. Capacity covers the whole placement across audiences.

[Campaign rules](../../backend/core/ad_campaigns.py) validate the advertiser, linked dealer, group, dates, paired action and destination on submission and approval. The submitter and last editor cannot review. Approval checks the submitted profile and rate revisions and the maximum simultaneous bookings across all requested days. Conflicts return 409. A reserved campaign blocks editing, removal and profile changes. A new rate leaves reservations intact. Paused bookings hold capacity through their last day in South Africa. Rate changes and approvals ignore expired reservations when checking peak usage. Expired records keep their history and still require release before editing. Saves clear any pending review and campaign test results. Export results first.

```mermaid
stateDiagram-v2
    [*] --> Draft
    Draft --> Pending: Submit planned campaign
    Pending --> Returned: Reason required
    Returned --> Pending: Resubmit
    Pending --> Approved: Independent review and space available
    Approved --> Paused: Keep reservation
    Paused --> Approved: Recheck eligibility
    Approved --> Draft: Release
    Paused --> Draft: Release
    Pending --> Draft: Edit
```

[Simulator and reports](../../mobile/src/features/advertising/Simulation.tsx) use an active test dealership. Province and current group membership must both match when specified. Only today's approved reservations with current profiles compete. Lowest impressions divided by priority wins, then higher priority, then lower record number. Priority ranges from 1 to 5. The daily cap is 1–12 impressions per booking per admin and site. The rate record holds up to 100 test viewers per placement for a South African day, replaced on the next day's selection. The latest ticket expires after 15 minutes or a change of revision. A shared transaction lock serialises studio changes, reservations and test events. Writes to numbered records also take the slot lock for edits and review. Rate and profile changes, saves and decisions commit with their audit entries.

Only a simulator run counts. The web client requires half the card visible in a foreground tab for one continuous second. The server checks elapsed time and accepts one impression, inspection and simulated click in order. Visibility is a client observation. No link opens. Each campaign retains totals for its latest 90 test days, excluding viewer identities. Filter by advertiser and date and export daily rows locally with a simulator label. Click-through rate divides clicks by impressions. Ordinary previews and dealer screens produce no events.

## Media, cost and recovery

Uploaded JPG, PNG or WebP must decode, match the declared type and be still images up to 3 MiB and the [photo store](../../backend/core/photo_store.py) limit of 40 megapixels. The same limits apply when an admin resubmits a stored picture to extend a legacy booking. Pixel validation runs in the bounded image pool. The recommended size is 1600 × 1000. [Ad images](../../backend/core/ad_images.py) follow the existing [staged photo store](media-architecture.md). Before reference support the row holds inline bytes. During compatibility it can hold both. After cutover the store holds the original and WebP display copy. A metadata-only edit advances the stamp only on a valid reference. A grant is bound to the path and session. Private cache entries require revalidation.

The cockpit fetches the summary and brief dealership directory. The list bounds plans at 50, profiles at 100 and rates at eight. Viewer state and counts stay out of this read. A light legacy list may still fall back to inline data for an unmigrated image. Editing with a current reference reuses its grant. Copying a creative fetches one original. No polling or paid call is needed. Disabled dealer delivery adds zero page requests. The old Home read and example carousel have been removed.

If a transaction fails, the previous plan remains. External objects may need the normal orphan sweep. Back up both records and media. Reverting only the cockpit leaves campaigns in storage. Retain the server denial when rolling back. An older API can expose legacy bookings and may omit later records from its bounded image lookup. No live rollback or recovery timing was measured.

## Verification

[API tests](../../backend/tests_docstore/test_ad_images.py) exercise isolation, grants, media staging, stale edits, removal, restore, invalid requests, separate reviewers, quote drift, capacity across the SAST expiry boundary, phone photo extensions, destination paths, geographic and group filters, rotation, ordered test events and deduplication. [Cockpit tests](../../mobile/__tests__/adminAdvertising.test.tsx) exercise creation, form error messages, date validation, placement selection, duplication, overlap warnings, advertiser and rate saves, confirmation, image and logo loading failures, CSV escaping and original editor races. Offline fixtures are independent of hosted provider state.

## Revision history

| Date | Version | Change |
| --- | --- | --- |
| 2026-12-14 | 1.2 | Ad image validators and browser reuse in review for #609. Scope limited to this change. |
| 2026-12-09 | 1.0 | Initial source-depth module reference and acceptance criteria |
| 2026-12-13 | 1.1 | Added what the admin sees after saving or clearing a slot (#725). Only that sentence was checked. |
| 2026-12-13 | 1.2 | Documented the brief dealership selector (#745). |
| 2026-12-16 | 1.3 | Desktop Beta filters, image guide and uncharged placement actions (#1193). |
| 2026-12-16 | 1.4 | PR #1195 review of placement typography. The booking and upload contracts are unchanged. |
