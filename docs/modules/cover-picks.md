# Give cover preferences and recommendations

This branch implements #1159 for cover agents on the Waiting tab. It changes discovery order. It grants no access to vehicles, prices or profile data.

```mermaid
flowchart TD
    UI[First Give cover visit or My picks] -->|Save| Settings[Private cover_preferences row]
    Catalogue[Dealer-visible vehicle options] --> UI
    Art[Web badge sheet] -->|Available| UI
    Art -->|First error until reload| Files[Individual badges]
    Native[Native picker] --> Files
    Files --> UI
    UI -->|Enter make picker| Photos[Warm web body thumbnails]
    Catalogue -->|Validate selected makes| Settings
    Settings --> Ranking
    History[Distinct opened details and placed covers] -->|Enabled and within current dealership access| Ranking[Score the eligible Waiting candidates]
    Ranking -->|Unchanged version and scope| OrderCache[Short-lived ordered vehicle IDs]
    OrderCache --> Check
    Ranking --> Cap[Read window and separately protected returns]
    Cap --> Check[Recheck scope and cover eligibility]
    Check --> Visible[Allowlisted vehicle cards and optional affinity]
    Visible --> Filters[Existing search and filters]
    Filters --> ForYou[For you or manual desktop sort]
```

## Contract and isolation

[The cover routes](../../backend/routes/cover.py) require the existing cover-agent permission. `PUT /api/cover/preferences` replaces the private `cover_preferences` row keyed by the authenticated user's ID. No user ID or dealership ID is accepted. Only personalised Waiting loads read that row. If an earlier build left fields on the user record, the personalised read can still use them and the next save moves them to the separate row. Account trash and restore include the preference row. Preference values are omitted from the audit trail.

The body is an object such as `{"picks":{"ford":1,"bakkie":2,"km0":2,"nissan":-1},"learning":true}`. Positive one means like, two means favourite and negative one means pass. Omit neutral choices. The [validated keys](../../backend/core/cover_picks.py) cover the dealer-visible catalogue, four existing body types and km0 through km4. Mileage uses half-open intervals starting at 0, 50000, 100000, 150000 and 200000 km. Missing mileage contributes nothing. This is independent of the age-relative filter.

`GET /api/cover/submissions?worklist=1&personal=1` includes `picks` and `learning`. Null picks open setup. Empty picks mean setup has already been handled. Missing picks indicate an older backend. A declined or cancelled offer that can be repriced gives its car `needs_new_cover: true`. Home, the trading desk and older callers retain their read paths. A saved change refreshes the feed, including the window beyond the old cutoff. Concurrent saves replace the whole selection, last write wins.

## Make selection and sounds

Opening [setup](../../mobile/src/redesign/give/PreferenceSetup.tsx) loads `GET /api/cover/preferences/makes` once. It returns an array of display names in `makes` from [dealer vehicle options](../../backend/routes/vehicles.py), with the same cache invalidation and disabled make and model exclusions. An unfiltered feed read incurs no catalogue query. A changed catalogue can invalidate a save. The client reloads on 422, preserves still-available votes and asks the agent to check again. Reset and skip work without any make keys.

[The picker](../../mobile/src/redesign/give/MakePicker.tsx) orders makes by frequency in the loaded list at opening, then alphabetically. Search, use the buttons or swipe horizontally across the bubbles or pager to change pages. The number of makes on each page follows the measured bubble area. The animation is capped at 32 makes. Resizing keeps the previous page’s first make in view. A swipe moves at most one page. Vertical and diagonal drags still move bubbles. Only search ignores spacing and accents. Storage, ranking and history use lower-case trimmed names with explicit aliases for VW, Mercedes, Mercedes Benz and Citroën. A new make appears even before [artwork](../../mobile/assets/pick-logos/SOURCE.md) is available. A badge never determines the vote.

[Web artwork](../../mobile/src/redesign/give/PickerArt.web.tsx) starts fetching the badge sheet alongside the catalogue when setup opens. [The grid](../../mobile/assets/picker/makes.json) assigns cells by make key independently of page order. A missing cell falls back to its individual badge. A failed sheet switches all bubbles to individual badges until a browser reload, including on subsequent pages. [Native](../../mobile/src/redesign/give/PickerArt.tsx) uses individual badges directly and omits the web sheet. Riddara uses its existing vector path. Entering the make step preloads four 384 px body photos on web. Nothing waits for preload completion. The first visit spends up to 177,712 bytes for the sheet even if setup is skipped. The picker header image shrank from 175,714 to 8,719 bytes. Body photos total 119,021 bytes, down from 1,107,566. The original photos remain available elsewhere.

The [builder](../../mobile/scripts/build-picker-art.cjs) sizes the square from the current number of badges and records hashes for the inputs and output. The picker tests verify these without installing the encoder. The touch hint sits outside the live region, which announces the visible range and total.

For #1262, a local Chromium test used a synthetic empty feed, 123 alphabetically ordered makes and 160 ms added per asset response. At 390 px the time from More to a ready image on page two went from 231 to 128 ms. From Next to all four body photos being ready it went from 361 to 143 ms. These are single test runs. Network conditions, cache state and how fast the agent advances affect results. After preloading, later pages and the body transition required no additional image requests. The measured grids held 12, 20, 21 and 32 makes at 320 × 640, 390 × 844, 1280 × 720 and 1440 × 900. See the [phone comparison](../design/give-cover-picks/paging-390.jpg) and [desktop comparison](../design/give-cover-picks/paging-1440.jpg). Revert the picker and its generated assets together to restore the previous behaviour. No server or storage changes.

A like plays a short pop. A favourite plays a brighter double pop. A pass or removal plays a lower sound. The device remembers mute locally. Three original, synthesised mono WAV clips play via [browser audio](../../mobile/src/redesign/give/useBubblePop.web.ts) or [Expo Audio](../../mobile/src/redesign/give/useBubblePop.ts). No music, recording, background playback or server audio preference is involved. A sound that won't play (a browser blocking autoplay) and a mute choice that can't be saved stay silent on purpose, with the reason beside each in the code (`silent-ok`, #323): neither changes what the screen shows.

## Order and explanations

[Backend scoring](../../backend/core/cover_picks.py) and [client ranking](../../mobile/src/redesign/give/picks.ts) keep cars that need another price first. Inside each group, clean favourites beat conflicting favourites, then come likes, neutral cars and passes. Additional favourite and liked attributes improve rank. Explicit choices take precedence over history. PostgreSQL orders the eligible window before the 500-car limit, and cars returning for another price can extend it. Eligibility and ownership checks still apply. An explicit desktop sort takes priority until For you is restored.

The learning switch starts on in setup. Skip and Reset turn it off, and Cancel discards edits. When enabled, one query takes up to 40 existing viewed details and 40 non-cancelled offers from the past 90 days for this user in dealerships visible in this request. Older offers without dealership attribution are ignored. Reopening a vehicle uses the original view. A cover counts four and replaces the same car's view, which counts one. Only make, body and absolute mileage bands with at least two points influence the order. The result is a tie-break within an explicit score. Only a matching card's positive numeric `preference_bonus` crosses the wire. No event IDs, historical vehicles, amounts or learned profile are sent or newly retained. Switching off learning preserves the underlying operational records.

[Recommendation](../../mobile/src/redesign/give/Recommendation.tsx) explains positive matches, qualifies a conflicting pass and stays silent for neutral and passed-only cars. [Setup](../../mobile/src/redesign/give/PreferenceSetup.tsx) previews loaded stock and commits on completion. A failed save keeps the draft for retry. Scope changes discard it. Filtering and manual sorting remain available.

Bounded in-process caches keep aggregate history and the ranked ID window for up to 45 seconds. The history key uses the requester, their exact currently visible dealerships and their private change counter. The order key also uses the current exclusion scope, picks, learned weights and the opaque list version. A relevant stock or cover change refreshes the order. A new view or cover by the agent refreshes their history. Warm Waiting loads with the same version read the current rows by ID and still reapply eligibility, active-offer and decline checks. A missing row triggers a fresh ranking. No cached response, photo or offer price is served.

## Verification and rollback

[API tests](../../backend/tests_docstore/test_cover_picks.py) exercise permissions, skip, scope, explicit ordering, caps, distinct interactions and mileage edges in ephemeral schemas. [Ranking tests](../../mobile/__tests__/coverPicks.test.ts) and [refresh tests](../../mobile/__tests__/redesignGiveRefresh.test.tsx) cover explanations, ties, manual sort and tab changes. The personalised SQL trades extra work ordering active candidates for a bounded response and no per-car requests. Disable learning in My picks to omit the history read. To revert the capability, remove the personal query flag and setup UI before retiring the write endpoint. Old clients ignore the two optional user fields.

## Shared route file

[`routes/cover.py`](../../backend/routes/cover.py) also holds the admin permissions endpoint. Since 16 December 2026 it accepts only JSON `true` or `false` for `is_manager` and `is_cover_agent` and refuses anything else with 400 (#1089). Cover picks are unchanged by that.
