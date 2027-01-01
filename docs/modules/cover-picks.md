# Give cover preferences and recommendations

## Keeping the open car current (#1434)

[Give Cover detail](../../mobile/src/redesign/give/useCarDetail.ts) checks the caller's offer, permission to place and certificate availability through the lightweight `meta=1` read when the shared change signal fires. Only an opened detail subscribes. An updated control does not record another view, download photos, place a cover or replace an amount the dealer is typing.

If the inspection revision changes, the old detail is invalid. The dealer must reload the vehicle and review its condition before placing a cover. A refusal clears the detail. The server still checks the submitted revision on every write.

## Opening Give cover (#1385)

On a phone, tapping Details or a photo starts verification without showing a partial vehicle page (#1454). The selected card stays visible during the read. Only Place cover can start a draft from a revisioned card with an explicit unseen flag. A change in revision, mileage, condition, recon or prices discards that amount. Only a successful matching read can record a view. Review stays disabled until the fresh response confirms eligibility.

Waiting supplies the personal picks, saved IDs and visit baseline. Given and Declined can arrive before or after it. A slow or unavailable secondary page no longer postpones the Waiting cards or setup. Only an explicit null picks response opens setup automatically. [PreferenceSetup](../../mobile/src/redesign/give/PreferenceSetup.tsx) bounds the phone photograph by both screen width and height to keep the vehicle in frame. The dealer can still skip, save or reopen My picks.

## Waiting on a phone (#1673)

[GiveMobile](../../mobile/src/redesign/give/GiveMobile.tsx) shows Waiting as a scrolling list with the picks first. Sort says For you while that order applies. The dealer can choose Closing soonest, Newest first, Highest trade value or Lowest mileage, and For you brings the picks back. The server orders the whole list, not only the loaded cars. A favourite shows its star beside the vehicle's name, on the card and on the car page.

[Recommendation](../../mobile/src/redesign/give/Recommendation.tsx) keeps the make preference separate from the reason a car was picked. The phone shows the reason below the action buttons so it cannot move the vehicle name. Desktop continues to show both together. This only changes presentation. Ranking, report permissions and the number of thumbnail requests stay the same.

## First picture on the phone (#1312)

The preview uses the same vehicle query as the rest of the window. If the first candidate is no longer eligible, another candidate cannot inherit the preview. The agent’s saved vehicles keep their existing order and cap. A recent visit uses the current request’s authenticated visit timestamps, so repeated opens preserve the same New filter without another transaction.

The first candidate is chosen after ranking. A phone browser or installed web app can request its thumbnail with the visit. Data saver and reported 2G connections keep the separate mounted reads. A rejected first candidate does not promote another picture into the response. The next visible row requests its own checked thumbnail. Changing the active dealership, session or preferences discards the phone's handoff.

## Returning to a vehicle on the phone (#1439)

Waiting keeps the previous and next pictures ready. A short history of 12 eligible thumbnails lets dealers reverse direction without repeating server checks for the same loaded rows. The phone can prepare a fourth picture during rapid swipes. It never requests another page just to prepare a photo. Older pictures outside this history can require a fresh read. See the [feed limits and invalidation rules](../architecture/frontend-architecture.md#preparing-the-next-give-cover-car-1237).

## Paging the personalised feed (#1304)

The client requests 40 cards at a time. The server orders redo candidates and applies the user's preferences before selecting IDs, then checks current eligibility and visibility. Additional pages use the returned offset. PostgreSQL filters and sorts the eligible set before paging. The same query returns facet choices, totals and fresh counts. Recommendation badges use the loaded cards. A saved-only read retrieves eligible favourites outside the first pages. The new protocol requests thumbnails separately for mounted cards. The older inline protocol remains available to earlier builds.

Cars loaded past the first page stay on screen when a live update arrives, and the same number of pages is read again behind them (#1499). The car being read stays too when the new order puts it further down. Saving new picks or changing the learning switch still starts the list at its first page, because the order is a new one.

## Reusing pictures across Home and Waiting (#1302)

The [Waiting query](../../backend/core/cover_browse.py) computes Home totals against the full
set of live, eligible keys when requested. It checks viewed status against this agent's
visible dealerships. Multiple views of one vehicle count once. The dashboard reads the
first ordered keys without materialising a second filtered set. Give Cover still applies
personal ranking, saved criteria and sort choices before choosing its page.

The membership check reads the agent’s offers and declines for the selected IDs together. The same visibility and deal checks apply to personalised pages, saved cars and thumbnail requests. Only the agent’s own projected offer fields can reach a card. Ranking and visit writes are unchanged.

Home Worklist uses the waiting and given thumbnail groups shared with Give Cover. The dashboard uses text rows and skips the image groups, saved IDs and preference reads. The Give Cover tile on Home shows this response's `available`, the same count as the Waiting tab: the dealership's own cars and the cars the agent covered or declined are not in it (#1493). The first dashboard window keeps the default ordering and leaves the visit baseline unchanged. Personalised, saved, filtered and later pages keep the ordinary browsing path, even if a caller supplies the dashboard flag. Give Cover ranks, checks visibility and returns current rows on every visit before reusing a matching picture. A personalised visit still updates its own baseline and saved selections.


This branch implements #1159 for cover agents on the Waiting tab. It changes discovery order. It grants no access to vehicles, prices or profile data.

```mermaid
flowchart TD
    UI[First Give cover visit or My picks] -->|Save| Settings[Private cover_preferences row]
    Activity[90 days of trading] --> Aliases[Combine make aliases]
    Aliases --> Daily[Tracked daily aggregate by make]
    Daily -->|Success or failure| Health[Operations job health]
    Daily -->|Make order only| Catalogue[Dealer-visible options]
    Catalogue --> Page[Opening twelve or collection]
    Catalogue --> Search[Search all makes]
    Search --> UI
    Page -->|Pass| Swap[Replace one bubble with Undo]
    Swap --> UI
    Feed[Waiting make menu] -->|Change one make under user lock| Settings
    Page --> Layout[Reflow the same makes on resize]
    Layout -->|Motion enabled| Float[Independent rise and sway]
    Layout -->|Reduced motion| Still[Stationary choices]
    Float --> UI
    Still --> UI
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
    Filters --> Eligible[Two positive picks or strong history and no pass]
    Eligible --> Best[Take up to 15 percent of filtered Waiting]
    Best --> Badge[Attach a top pick or recommendation by vehicle ID]
```

## Contract and isolation

[The cover routes](../../backend/routes/cover.py) require the existing cover-agent permission. `PUT /api/cover/preferences` replaces the private `cover_preferences` row keyed by the authenticated user's ID. No user ID or dealership ID is accepted. Only personalised Waiting loads read that row. If an earlier build left fields on the user record, the personalised read can still use them and the next save moves them to the separate row. Account trash and restore include the preference row. Preference values are omitted from the audit trail.

The body is an object such as `{"picks":{"ford":1,"bakkie":2,"km0":2,"nissan":-1},"learning":true}`. Positive one means like, two means favourite and negative one means pass. Omit neutral choices. The [validated keys](../../backend/core/cover_picks.py) cover the dealer-visible catalogue, four existing body types and km0 through km4. Mileage uses half-open intervals starting at 0, 50000, 100000, 150000 and 200000 km. Missing mileage contributes nothing. This is independent of the age-relative filter.

`GET /api/cover/submissions?worklist=1&personal=1` includes `picks` and `learning`. Null picks open setup. Empty picks mean setup has already been handled. Missing picks indicate an older backend. A declined or cancelled offer that can be repriced gives its car `needs_new_cover: true`. Home, the trading desk and older callers retain their read paths. A saved change refreshes the feed, including the window beyond the old cutoff. Concurrent saves replace the whole selection, last write wins.

## Make selection and sounds

On the web, the [page stylesheet](../../mobile/public/index.html) keeps Hold to pass on the [bubble area](../../mobile/src/redesign/give/PickBubbles.tsx) and [catalogue rows](../../mobile/src/redesign/give/MakePicker.tsx) free from text selection and image callouts (#1341). The rule covers the surface while a replacement make appears. Check that holding a liked make passes it once, Undo restores the like, and text in Search makes remains selectable.

Opening [setup](../../mobile/src/redesign/give/PreferenceSetup.tsx) loads `GET /api/cover/preferences/makes` once. It always asks the catalogue as a dealer, so an admin gets the dealers' list too. It returns an array of display names in `makes` from [dealer vehicle options](../../backend/routes/vehicles.py), with the same cache invalidation and disabled make and model exclusions. An unfiltered feed read incurs no catalogue query. A changed catalogue can invalidate a save. The client reloads on 422, preserves still-available votes and asks the agent to check again. Reset and skip work without any make keys.

[The picker](../../mobile/src/redesign/give/MakePicker.tsx) shows up to twelve makes. [Collections](../../mobile/src/redesign/give/makeDiscovery.ts) use the catalogue spelling. BMW, Volkswagen, Mercedes-Benz, Audi, Toyota and Ford lead when available. Popular makes fill gaps, followed by Suzuki, Hyundai, Kia, Nissan, Renault and Isuzu, then makes ordered by frequency in loaded Waiting and by name. The opening set skips passed makes. The search list covers the whole catalogue alphabetically. Horizontal swipes switch collections. Taps, search and overlapping collections update one draft per make. A long press on the opening set can swap one make for an unpicked one, preferring shared themes with favourites and likes. Undo restores the slot and its previous vote.

[Bubble layout](../../mobile/src/redesign/give/PickBubbles.tsx) uses three, four or six columns and keeps the same slots on resize. A related make can drift up to eight extra pixels per axis towards the first visible favourite. Reduced motion stops the entrance and drift. Vertical and diagonal drags still move bubbles. Only search ignores spacing and accents. Storage, ranking and history use lower-case trimmed names with explicit aliases for VW, Mercedes, Mercedes Benz and Citroën. A new make appears even before [artwork](../../mobile/assets/pick-logos/SOURCE.md) is available. A badge never determines the vote.

The [daily worker](../../backend/core/make_popularity.py) measures submitted cars, those receiving non-cancelled covers, viewed cars and deals marked done. The score combines shares of covered vehicles (40%), submissions (30%), viewed vehicles (15%) and deals (15%). The query combines aliases before counting vehicles and distinct dealerships. A make needs at least ten vehicles across three submitting dealerships in the window. Only the ordered dealer-visible names reach setup in the optional `popular` array. Empty results omit Most traded and use the familiar opening list. The first pass starts in the background. The shared job loop schedules subsequent passes and reports health to Operations. A failed attempt retains the last good order. No popularity read is required when a user signs in.

The trading profile counts loaded Waiting vehicles with a positive explicit vote and no pass. It excludes history-only matches. This count is independent of recommendation labels. [The make menu](../../mobile/src/redesign/give/MakeMenu.tsx) edits one make using `PATCH /api/cover/preferences/make`. Both writes take the same user lock and preserve account isolation. A failed edit offers retry without applying an optimistic vote.

Local Chromium checks used synthetic stock and 123 catalogue names. Compare the previous and new opening screens at [390 px](../design/give-cover-picks/discovery-390.jpg), [1280 px](../design/give-cover-picks/discovery-1280.jpg) and [1440 px](../design/give-cover-picks/discovery-1440.jpg). See the [A–Z catalogue search and single-make menu](../design/give-cover-picks/catalogue-menu.jpg) at 390 px. Revert the menu and picker changes before removing the optional popularity field, patch route and worker. No data migration is needed.

[Web artwork](../../mobile/src/redesign/give/PickerArt.web.tsx) starts fetching the badge sheet alongside the catalogue when setup opens. [The grid](../../mobile/assets/picker/makes.json) assigns cells by make key independently of page order. A missing cell falls back to its individual badge. A failed sheet switches all bubbles to individual badges until a browser reload, including on subsequent pages. [Native](../../mobile/src/redesign/give/PickerArt.tsx) uses individual badges directly and omits the web sheet. Riddara uses its existing vector path. Entering the make step preloads four 384 px body photos on web. Nothing waits for preload completion. The first visit spends up to 180,548 bytes for the 114-badge sheet including Meiya even if setup is skipped. The picker header image shrank from 175,714 to 8,719 bytes. Body photos total 119,021 bytes, down from 1,107,566. The original photos remain available elsewhere.

The [builder](../../mobile/scripts/build-picker-art.cjs) sizes the square from the current number of badges and records hashes for the inputs and output. The picker tests verify these without installing the encoder.

For #1262, a local Chromium test used a synthetic empty feed, 123 alphabetically ordered makes and 160 ms added per asset response. At 390 px the time from More to a ready image on page two went from 231 to 128 ms. From Next to all four body photos being ready it went from 361 to 143 ms. These are single test runs. Network conditions, cache state and how fast the agent advances affect results. After preloading, later pages and the body transition required no additional image requests. Before #1270 the measured grids held 12, 20, 21 and 32 makes at 320 × 640, 390 × 844, 1280 × 720 and 1440 × 900. See the [phone comparison](../design/give-cover-picks/paging-390.jpg) and [desktop comparison](../design/give-cover-picks/paging-1440.jpg). Revert the picker and its generated assets together to restore the previous behaviour. No server or storage changes.

For #1270, the starting diameter uses 82% of the smaller cell dimension, up to 157 px. Makes rise and sway at different speeds. When many are favourites, the picker scales the page proportionally to reserve room for movement. A full page now needs 66 pair checks per collision pass, down from 120 with 16 makes. The smaller pages take more swipes to browse. Search still covers the entire catalogue.

Local Chromium measurements used the shared web picker, a 123-make fixture, an empty feed and default fonts. Each comparison shows the previous layout on the left and the new one on the right. After 600 ms, the test tracked each centre’s largest displacement from its starting position over three seconds. These are individual runs, using the upper middle value in CSS pixels.

| Screen | Makes before → after | Typical movement before → after |
| --- | --- | --- |
| 320 × 640 | 12 → 12 | 16.9 → 31.0 |
| [375 × 750](../design/give-cover-picks/float-375.jpg) | 16 → 12 | 9.5 → 32.5 |
| [390 × 844](../design/give-cover-picks/float-390.jpg) | 20 → 12 | 9.8 → 39.8 |
| [1280 × 720](../design/give-cover-picks/float-1280.jpg) | 21 → 12 | 15.2 → 53.4 |
| [1440 × 900](../design/give-cover-picks/float-1440.jpg) | 32 → 12 | 33.0 → 74.8 |

All twelve moved with positive separation in each sample, including separate 1.7 second runs with all twelve marked as favourites. Reduced motion at 390 px gave zero displacement. These checks cover web rendering only. Revert the #1270 picker and test changes together to restore adaptive page counts. No asset rebuild or data change is needed.

A like plays a short pop. A favourite plays a brighter double pop. A pass or removal plays a lower sound. The device remembers mute locally. Three original, synthesised mono WAV clips play via [browser audio](../../mobile/src/redesign/give/useBubblePop.web.ts) or [Expo Audio](../../mobile/src/redesign/give/useBubblePop.ts). No music, recording, background playback or server audio preference is involved. A sound that won't play (a browser blocking autoplay) and a mute choice that can't be saved stay silent on purpose, with the reason beside each in the code (`silent-ok`, #323): neither changes what the screen shows.

## Make preferences on Waiting cards (#1416)

[MakePreference](../../mobile/src/redesign/give/Recommendation.tsx) uses the picker’s exact make aliases and bundled artwork. The Mercedes-Benz badge frames the star above the original wordmark so the name appears only once. A missing badge leaves the text and preference control intact. No make name means no button. On the phone's card the mark stands alone beside the vehicle's name, which already says the make (#1673). It is 44 points wide and high.

A neutral make shows a silver outline and a liked make shows a filled mint heart. Favourites retain the star and passed makes retain the minus symbol. The accessible label includes the preference state. Tapping it stops propagation before opening the preference editor for the displayed make. The car stays closed. [Component tests](../../mobile/__tests__/makePreference.test.tsx) exercise the fallback, an alias and tap isolation.

## Order and explanations

[Backend scoring](../../backend/core/cover_picks.py) and [client ranking](../../mobile/src/redesign/give/picks.ts) keep cars that need another price first. Inside each group, clean favourites beat conflicting favourites, then come likes, neutral cars and passes. Additional favourite and liked attributes improve rank. Explicit choices take precedence over history. PostgreSQL orders the eligible window before the 500-car limit, and cars returning for another price can extend it. Eligibility and ownership checks still apply. An explicit desktop sort takes priority until For you is restored.

The learning switch starts on in setup. Skip and Reset turn it off, and Cancel discards edits. When enabled, one query takes up to 40 existing viewed details and 40 non-cancelled offers from the past 90 days for this user in dealerships visible in this request. Older offers without dealership attribution are ignored. Reopening a vehicle uses the original view. A cover counts four and replaces the same car's view, which counts one. Only make, body and absolute mileage bands with at least two points influence the order. The result is a tie-break within an explicit score. Only a matching card's positive numeric `preference_bonus` crosses the wire. No event IDs, historical vehicles, amounts or learned profile are sent or newly retained. Switching off learning preserves the underlying operational records.

[The Waiting list](../../mobile/src/redesign/give/useGiveCover.ts) selects badges once per filtered result, before paging. The limit is 15% of the loaded cars after filters, rounded down. Six or fewer cars get no badges. Twenty cars can get at most three. There is no minimum. A manual sort keeps the same recipients. Saved, Given and Declined have no badges.

A pass on any matching attribute rules out both badges, even for a car ranked highly by a favourite. Otherwise at least two positive choices or a learned bonus of 16 qualifies. A single covered car can contribute at most 12 points across make, body and mileage. The existing aggregate can also reach 16 through repeated matches on one attribute. With learning off, the bonus contributes nothing. Eligible cars compete by explicit score, then learned bonus, then vehicle ID for stable ties. A request for another price affects list order only.

[Recommendation](../../mobile/src/redesign/give/Recommendation.tsx) shows “Top pick for you” for two or more favourites or a favourite and two likes. Other winners show “We think you’ll like this”. When history was necessary to qualify, the explanation says so. Unbadged cars stay in the feed with their existing rank. Dealer wording calls the feed period “open for covers”, and the desktop car page’s back button reads “All vehicles” (#1339). [Setup](../../mobile/src/redesign/give/PreferenceSetup.tsx) applies the same rule across loaded preview stock before taking examples and commits on completion. A failed save keeps the draft for retry. Scope changes discard it.

Bounded in-process caches keep aggregate history and the ranked ID window for up to 45 seconds. The history key uses the requester, their exact currently visible dealerships and their private change counter. The order key also uses the current exclusion scope, picks, learned weights and the opaque list version. A relevant stock or cover change refreshes the order. A new view or cover by the agent refreshes their history. Warm Waiting loads with the same version read the current rows by ID and still reapply eligibility, active-offer and decline checks. A missing row triggers a fresh ranking. No cached response, photo or offer price is served.

## Verification and rollback

[API tests](../../backend/tests_docstore/test_cover_picks.py) exercise permissions, skip, scope, explicit ordering, caps, distinct interactions and mileage edges in ephemeral schemas. [Ranking tests](../../mobile/__tests__/coverPicks.test.ts) and [refresh tests](../../mobile/__tests__/redesignGiveRefresh.test.tsx) cover explanations, ties, manual sort and tab changes. The personalised SQL trades extra work ordering active candidates for a bounded response and no per-car requests. Disable learning in My picks to omit the history read. To revert the capability, remove the personal query flag and setup UI before retiring the write endpoint. Old clients ignore the two optional user fields.

## Shared route file

[`routes/cover.py`](../../backend/routes/cover.py) also holds the admin permissions endpoint. Since 16 December 2026 it accepts only JSON `true` or `false` for `is_manager` and `is_cover_agent` and refuses anything else with 400 (#1089). Cover picks are unchanged by that.

## Alert centre and a switch for every push (#449, #1282)

[cover.py](../../backend/routes/cover.py) marks each cover push with its alert kind (`cover` for a new cover, `up`, `down`, `lost` for a decline) and the decline push with the `cover_lost` switch. Picks and recommendations are unchanged. Details: [notifications](../architecture/notifications-architecture.md#alert-centre-built-449).


## Who may give covers (#1459)

An administrator grants or removes the Give Cover right on the person's page. The change now needs the administrator's passkey or authenticator code from the last 10 minutes. The lists, picks and covers on this page are unchanged.

### Dealer filter presentation (#1381)
Give Cover filters, sorting and saved searches use the shared mint selected and gunmetal unselected controls, including the mobile Trust Report filter. The learning preference switch follows the same palette. Selection values, saved-search matching, alert channels, scoring and feed order are unchanged. Desktop pricing retains VIN reports under the gallery and places valuation source and list price beside the trade/retail figures (#1374).

### Private TradeApp Cover Certificate (#1379)

The Give Cover detail returns `can_download_certificate` from the server using the current cover record. A stored Trust Report badge is not an authorisation to download. The report shortcut opens the VIN list rather than auto-downloading a certificate.

## Read and display performance (#1444)

The ordinary Waiting list, redo candidates, declined covers and given covers use bounded text pages on string timestamps. The custom ranked path retains its existing ordering. Eligibility and previously declined vehicles are still checked after loading.

## Photos on the whole list (#1459)

The older read of the whole list sends a photo with the first 40 cars and marks the rest `thumbnail_pending`. The selection reads up to 500 candidates without their photos. The trading desk adds photos for the page it shows. The paged list and its first picture are unchanged.

## Reading candidates (#1459)

Ranking, filtering and the membership check read the light copy of each car, which holds every field they use: make, body type, mileage, dates, status and dealership. The photo of a chosen car comes from its full record. The order, the rules and the page contents are unchanged.

## The car's own province (#1558)

The province on a card is the one the dealer picked for the car, or its dealership's. The province filter, the list of provinces in it, sorting by province and saved searches all use the same value.

## Edited cars and saved searches (#1499)

A car the dealership edits is matched with every saved search again, because its corrected details may be what another dealer is looking for. A dealer who was alerted about the car before, or gave a cover on an earlier version, isn't alerted again. The alert they have opens the current version. Details: [notifications](../architecture/notifications-architecture.md#alert-centre-built-449).

The reports shown with a car leave out an order that was cut off, and one whose answer came but couldn't be saved (`report_catalog.shown_orders`).

## Ownership service hours (#1449)

The detail and lightweight status routes apply existing cover access checks before returning the ownership stage and service times. The feed can keep its ranking and saved filters while an open detail waits for the scheduled restart. Opening a vehicle alone does not subscribe a dealer to ownership alerts. See the [service calendar and checks](../modules/ownership-hours.md).

## Fewer database round trips (#1444)

The [waiting list](../../backend/routes/cover.py) without pictures, the queue behind Previous and Next, and the covers a dealer gave take fewer statements. The preferences row is still read on each personalised request, and the choice and order of cars are the same.

## Photos for the rows on screen (#1444)

The trading desk's Giving side asks for its rows without photos and reads them from `GET /api/cover/thumbnails`, which applies the Waiting rules again. Covers given and cover deadlines read theirs from `GET /api/cover/given/photos`, for cars the agent gave a cover on. Selection, order and page contents are unchanged. Waiting and Given rows say when their photo changes (`thumbnail_rev`).

Give cover's Cover deadlines sheet reads `POST /api/cover/deadlines`, one page of the covers the agent gave. It takes no part in the ranking and reads no preferences. The sheet's search looks through every cover, not only the rows already loaded. Give cover's own lists of named cars (Cover given, Declined and Saved) and this sheet leave out a car whose ID another car shares, which only an older store can hold.

## Which cars are candidates (#1499)

Two rules changed before ranking starts; the ranking itself didn't. A car whose dealership is switched off is no candidate. A car that the dealer covered after swiping it away is one again once that cover is declined or cancelled, and it stands with the cars that need another price unless the dealer swipes it away again.

## After the UX check of 25 December 2026 (#1536)

The queue read on the cover page (`GET /api/cover/submissions?queue_only=1`) also returns the cars this agent saved for later. The desktop page can then show and change that mark, at the cost of one more small read per opening. My picks and its ranking are unchanged.

## Saved search channels (#1613)

Give cover's saved searches show their channels as they really work: a search with none reads "No messages, only shown in Alerts", and WhatsApp that can't be sent isn't counted ([filters.ts](../../mobile/src/redesign/give/filters.ts)). Matching, ranking and My picks are unchanged. Declining a cover without manager access is refused with who to ask.

## Revision history

| Date | Change |
| --- | --- |
