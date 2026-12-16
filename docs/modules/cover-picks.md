# Give cover preferences and recommendations

This branch implements #1159 for cover agents on the Waiting tab. It changes discovery order. It grants no access to vehicles, prices or profile data.

```mermaid
flowchart TD
    UI[First Give cover visit or My picks] -->|Save| Settings[Authenticated user's picks and learning switch]
    Catalogue[Dealer-visible vehicle options] --> UI
    Catalogue -->|Validate selected makes| Settings
    Settings --> Ranking
    History[Distinct opened details and placed covers] -->|Enabled and within current dealership access| Ranking[Score the eligible Waiting candidates]
    Ranking --> Cap[Read window and separately protected returns]
    Cap --> Check[Recheck scope and cover eligibility]
    Check --> Visible[Allowlisted vehicle cards and optional affinity]
    Visible --> Filters[Existing search and filters]
    Filters --> ForYou[For you or manual desktop sort]
```

## Contract and isolation

[The cover routes](../../backend/routes/cover.py) require the existing cover-agent permission. `PUT /api/cover/preferences` replaces `cover_picks` and `cover_learning` on the authenticated user. No user ID or dealership ID is accepted. The body is an object such as `{"picks":{"ford":1,"bakkie":2,"km0":2,"nissan":-1},"learning":true}`. Positive one means like, two means favourite and negative one means pass. Omit neutral choices. The [validated keys](../../backend/core/cover_picks.py) cover the dealer-visible catalogue, four existing body types and km0 through km4. Mileage uses half-open intervals starting at 0, 50000, 100000, 150000 and 200000 km. Missing mileage contributes nothing. This is independent of the age-relative filter.

`GET /api/cover/submissions?worklist=1&personal=1` includes `picks` and `learning`. Null picks open setup. Empty picks mean setup has already been handled. Missing picks indicate an older backend. Home, the trading desk and older callers retain their read paths. A saved change refreshes the feed, including the window beyond the old cutoff. The next focused load picks up changes saved on another device. Concurrent saves replace the whole selection, last write wins.

## Make selection and sounds

Opening [setup](../../mobile/src/redesign/give/PreferenceSetup.tsx) loads `GET /api/cover/preferences/makes` once. It returns an array of display names in `makes` from [dealer vehicle options](../../backend/routes/vehicles.py), with the same cache invalidation and disabled make and model exclusions. An unfiltered feed read incurs no catalogue query. A changed catalogue can invalidate a save. The client reloads on 422, preserves still-available votes and asks the agent to check again. Reset and skip work without any make keys.

[The picker](../../mobile/src/redesign/give/MakePicker.tsx) orders makes by frequency in the loaded list at opening, then alphabetically. Page through ten at a time, swipe on the pager or search. Only search ignores spacing and accents. Storage, ranking and history use lower-case trimmed names with explicit aliases for VW, Mercedes, Mercedes Benz and Citroën. A new make appears even before [artwork](../../mobile/assets/pick-logos/SOURCE.md) is available. A badge never determines the vote.

A like plays a short pop. A favourite plays a brighter double pop. A pass or removal plays a lower sound. The device remembers mute locally. Three original, synthesised mono WAV clips play via [browser audio](../../mobile/src/redesign/give/useBubblePop.web.ts) or [Expo Audio](../../mobile/src/redesign/give/useBubblePop.ts). No music, recording, background playback or server audio preference is involved.

## Order and explanations

[Backend scoring](../../backend/core/cover_picks.py) and [client ranking](../../mobile/src/redesign/give/picks.ts) use the same priority. Clean favourites beat conflicting favourites, then come likes, neutral cars and passes. Within each favourite group, additional favourite and liked attributes improve rank. Explicit choices take precedence over history. The database orders the eligible window before its 500-car limit. As in the existing flow, separately returned cars can extend that window. Eligibility and ownership checks still apply. The client keeps its normal returned-car and date ordering for ties. An explicit desktop sort takes priority until For you is restored.

The learning switch starts on in setup. Skip and Reset turn it off, and Cancel discards edits. When enabled, one query takes up to 40 existing viewed details and 40 non-cancelled offers from the past 90 days for this user in dealerships visible in this request. Older offers without dealership attribution are ignored. Reopening a vehicle uses the original view. A cover counts four and replaces the same car's view, which counts one. Only make, body and absolute mileage bands with at least two points influence the order. The result is a tie-break within an explicit score. Only a matching card's positive numeric `preference_bonus` crosses the wire. No event IDs, historical vehicles, amounts or learned profile are sent or newly retained. Switching off learning preserves the underlying operational records.

[Recommendation](../../mobile/src/redesign/give/Recommendation.tsx) explains positive matches, qualifies a conflicting pass and stays silent for neutral and passed-only cars. [Setup](../../mobile/src/redesign/give/PreferenceSetup.tsx) previews loaded stock and commits on completion. A failed save keeps the draft for retry. Scope changes discard it. Filtering and manual sorting remain available.

## Verification and rollback

[API tests](../../backend/tests_docstore/test_cover_picks.py) exercise permissions, skip, scope, explicit ordering, caps, distinct interactions and mileage edges in ephemeral schemas. [Ranking tests](../../mobile/__tests__/coverPicks.test.ts) and [refresh tests](../../mobile/__tests__/redesignGiveRefresh.test.tsx) cover explanations, ties, manual sort and tab changes. The personalised SQL trades extra work ordering active candidates for a bounded response and no per-car requests. Disable learning in My picks to omit the history read. To revert the capability, remove the personal query flag and setup UI before retiring the write endpoint. Old clients ignore the two optional user fields.
