# Performance and capacity architecture

> **Historical baseline — 9 December 2026; not yet re-verified against current main (12 December 2026).** Do not treat this reference as a current deployment or business-rule certification. Reconciliation is tracked in [#909](https://github.com/seantunley/tradeapp/issues/909).

**Living reference — v3.0 | 2026-12-09**  
**Inspected baseline:** [main @ 7f4dd8cc](https://github.com/seantunley/tradeapp/tree/7f4dd8cc5cb00583186e71567c43f6e9a03ce164). Code and repository evidence only; no live configuration or test certification. Proposed controls are explicitly identified. See [maintenance index](technical-reference.md).

## Latency model

```mermaid
flowchart LR
  U[User action] --> S[Shell and JS]
  S --> A[Auth and routing]
  A --> E[Edge network]
  E --> B[Backend execution]
  B --> D[Pool and queries]
  B --> V[Supplier or media IO]
  D --> R[Response and render]
  V --> R
```

Separate cold start, auth bootstrap, warm navigation, API, DB and rendering timings. The docstore uses asyncpg pool and query indexes; list screens should avoid fetching full media. The worker caches eligible static assets, never private API responses. Media manifests reduce hot-record payload. Code inspection cannot establish latency or headroom. When client sampling is on, pressing Home or My Valuations in the bottom bar or the sidebar starts one timing in [navigationPerformance.ts](../../mobile/src/utils/navigationPerformance.ts). It ends when that screen shows, or is reported as cancelled after five seconds. A web click with Ctrl, Cmd, Shift or Alt held opens elsewhere, so it starts no timing and leaves the one under way alone (#952).

| Measurement | Proposed practice |
| --- | --- |
| Cold and warm boot | Measure on representative mobile networks and devices |
| Navigation | Record visible loading duration and whether old content remains useful |
| API | p50/p95/p99, status, endpoint and upstream timings |
| DB | Pool wait, statement time, rows scanned and plan changes |
| Media | Payload bytes, thumbnail vs original and storage latency |
| Capacity | Concurrent requests, jobs, DB connections, CPU, memory and cost per workload |

Benchmark scripts include [bench_queries](../../backend/scripts/bench_queries.py), [measure_car_open](../../backend/scripts/measure_car_open.py) and [bench_routes](../../backend/scripts/bench_routes.py). Establish measured baselines before targets; protect tenant/session cache boundaries. Scale only against identified bottleneck; budget pool per replica and provider cost. See [HA SLOs](ha-slo-and-operations.md), [database](database-architecture.md) and [PWA](pwa-architecture.md). Open performance PRs are not assumed implemented.


## 2. Concrete latency controls and scale limitations
| Layer | Baseline implementation | Config/constraint |
| --- | --- | --- |
| Client navigation | useScopedLoad retains same-scope data, aborts superseded request, skipUnchanged gate | useLoadOnOpen drops stale responses; not every screen necessarily uses it |
| Live change signal | /api/changes streaming snapshots, JSON fallback | Local profiles expire after 15 min, max 5000. Shared mode uses Redis revisions and one listener per serving loop. |
| PWA | navigation network-first, cached shell fallback; immutable hashed static | worker v2; API bypass; static cap ~150 |
| API concurrency | request admission | MAX_CONCURRENT_REQUESTS default 200, wait 5 s |
| DB | asyncpg pool; GIN and date B-tree; SQL candidate and exact matching | DB_POOL_SIZE default 10, acquire 10 s, statement 30 s, lock 10 s |
| Economy | idle pool min 0, max inactive lifetime 60 s; shared job wake | APP_ECONOMY_MODE; normal pool min 1 |
| List photos | small thumbnail (480 px) and display WebP | PHOTO_DISPLAY_EDGE 1000, PHOTO_DISPLAY_QUALITY 80 |
| Upload | 2 processing slots, queue 16, wait 10 s | PHOTO_UPLOAD_SLOTS default 2, max 8 MiB |
| PDFs | per-key build lock, bounded concurrent builds | STORED_DOCUMENTS_MAX_BUILDS 4, waiting default 16, 30 s admission, 120 s caller wait |
| R2 | bounded concurrency 8, 5 s connect, 30 s read, 3 attempts | MEDIA_STORE and R2 settings; network actual unverified |

[The watcher](../../mobile/src/redesign/useChangeWatch.ts) replaces about 12 JSON checks per idle minute with one open response and a snapshot every 25 seconds. Every relevant event also costs a version read, including a session check in shared mode. [The listener](../../backend/core/live_changes.py) coalesces writes over 25 ms and stores one pending flag per tab. Dealer-only screens skip queue and private view signals. Test both a quiet minute and concurrent changes, measuring from a second dealer's POST through visible price replacement.

Dealer session restoration uses `GET /api/auth/me?startup=1` to skip reading the two original account pictures. Admin startup and ordinary profile reads still include them. The same answer brings the switched-on features, the desk access and the unread count (#1444), so a page opens with one to three requests instead of four to six. Measured on 23 December 2026 against a local copy with the distances to Amsterdam and Frankfurt added, middle of three openings on a computer: Reports 1,223 ms to 697 ms, Profile 870 to 420, Saved drafts 810 to 389, More 829 to 396, Home 1,001 to 860. Part of that is the page's code arriving while the session is checked, described in the frontend document.

`/api/submissions/my`, `/api/history`, `/api/cover/submissions` and `/api/cover/mine` return `change_version`, the opaque session version sampled before the first list query. A write during the read therefore changes the next poll. Home requires matching values across the parallel lists and monthly history pages, plus a complete response for the requested batch of covers. A missing version on an older server disables reuse. The version only controls refresh of data already held by that screen. It grants no access and adds no database read. The watcher reports a change once. When the read that should show it fails on the network or with a 5xx, `useScopedLoad` keeps it and reads again on the next healthy check, at most three times, about five seconds apart. A read that replaces it (a reload, or the app coming back) takes over the change and its count of tries, including a newer change queued behind it. A refusal (401, 403, 404 or 429), leaving the screen or switching dealership is never tried again this way.

Give cover also versions `/api/cover/declined-submissions`. A matching poll after three consistent responses avoids all three repeat reads, while a return to the tab still records the visit. The waiting and declined lists remove hidden cars before thumbnail sanitisation. Home asks for `all=1&activity=1` on monthly pages to avoid reading thumbnails, building full cards and querying provinces, report availability and standing counts. Full History keeps the original cards.

To verify, time focus to first usable rows separately from completion of the optional activity pages. Count requests through the first poll, then repeat with a price change, a lost signal and an interrupted dealership switch. Compare transferred bytes for identical activity pages with and without the flag.

### Overlapping Home work (#990)

Once the dealer's submission list arrives, the app can determine the first twelve vehicles that need cover amounts. The batch runs alongside unfinished giving requests. Home retains its existing partial display, cancellation and common-version requirement. A synthetic comparison should hold payloads and request counts constant and vary the time of each independent response.

## 3. Measurement plan and capacity model
```mermaid
flowchart LR
 T[Browser trace] --> A[Auth bootstrap timing]
 T --> N[Navigation and render]
 T --> E[Edge and TTFB]
 E --> B[Backend and supplier timing]
 B --> D[Pool wait and query plan]
 D --> M[Rows and media bytes]
```
Measure first dashboard auth/checking state separately from first dashboard data, warm screen revisit, filter changes, cover open and PDF. Browser trace: navigation start, shell received, JS execution, authenticated request start/end, data applied, long tasks. API: p50/p95/p99, timeout/error rate, response size; correlate request ID and deployment SHA, never raw personal data. DB: pool utilization/wait, active connections, lock/statement timeout, row/byte scan, index validity, query plan. Use bench_queries.py and measure_car_open.py on controlled fixtures; EXPLAIN (ANALYZE, BUFFERS) executes query so restrict to safe read queries or isolated clone.

Capacity formula: replicas × worker processes × DB_POOL_SIZE plus scripts and other connections; provider pooled endpoint may multiplex. No current measured resource headroom. Doubling replicas also doubles in-process cache, locks and concurrency; live changes and threat counters require a shared architecture before scaling. For observed lag distinguish cold Neon compute, auth validation, sequential API waterfall, payload size, supplier IO and rendering. Never disable auth or expose private data through a cache to improve speed. Targets should be owner-approved after measured baseline. Tests: test_database_sleeps, test_db_limits, test_open_car_fast, test_car_reads, test_projection_pushdown, test_query_indexes, test_live_changes, client useScopedLoad/reloadGate coverage. No timings collected by this docs commit.


### Initial and deferred web assets (#989)

The web export report distinguishes local scripts linked by index.html from other scripts, with raw bytes and separate gzip and Brotli estimates. Fonts are listed at raw size. Compare the same entry measurement across builds and check actual browser transfers separately. Administration screens shift their code cost to their first visit on web, while cached code can serve subsequent visits.

## Edge performance verification

The web app is served by the static web Worker (Workers Static Assets, #1174), which sets immutable caching for hashed JS/CSS and revalidation for HTML and the service worker. The gateway caches nothing and keeps the API no-store; its old Vercel route and edge copy were removed (#1265). Actual cache hit ratios and timing not measured; distinguish upstream latency from PWA and database latency. See detailed Cloudflare reference.

## Provider evidence boundary

Dated provider observations are summarized in the [database](neon-live-catalog-2026-12-09.md), [edge](cloudflare-live-configuration-2026-12-09.md) and [hosting](hosting-configuration-2026-12-09.md) public-safe summaries. Actual settings and identifiers belong in private evidence; current verification is outstanding.

## Console overhead (#1043)

The snapshot and incident pages look up the latest acknowledgement by incident. The partial `ops_actions_ack` index keeps each lookup ordered and excludes unrelated actions. It adds one index entry per acknowledgement and stores no notes or email addresses. See the [rollout procedure](deployment-and-release.md#operations-console-rollout-1043) for existing stores.

On disposable PostgreSQL 18.7, the first resolved page with 40,000 incidents and 20,000 acknowledgements used 101 sequential scans of `ops.actions` before the index. After applying the schema it used 101 index scans, including the lookahead row. Median execution time over five local runs fell from 133.757 ms to 0.395 ms (`EXPLAIN (ANALYZE, BUFFERS, TIMING OFF)`). These synthetic figures exclude network time. Hosted performance depends on the data and query plan.

Regular route and provider histories remain 15 one-minute buckets. In addition, only six fixed workflow families can contribute to 31 buckets of merged counts and latency histograms. The current partial minute is excluded from the comparison. Unknown or low-volume minutes leave chart gaps. No raw URL, session, user or payload is copied into these aggregates. API request recording incurs one key lookup and, for matched traffic, an additional histogram update.

Normal overview reads reuse completed workflow charts within a server minute when the responding process and sampling permission match. The detail chart asks for `series_only` to avoid a second route table. Opening Topology asks the snapshot for the selected window, without an additional database probe. The optional Worker query is single-flight and cached for a minute per process. It is excluded from the measured provider stream to avoid measuring itself.

For a reproducible comparison, enable Console traffic in Infrastructure, refresh each view, then return to Infrastructure. Compare like windows and view durations. These are local read counts, mean elapsed times including failures, and estimated JSON sizes before compression. They cannot establish provider egress or billing. Measurement is off by default.

## Days in the live feed (#1063)

Give cover still filters in SQL, so a closed car uses no row of the list's limit. The query tests each car against its own number of days. Cars over 30 days old and cars on 14 days are settled first, so few cars reach the other numbers. A list reads one more small number per row.

Measured on a local Postgres with 8,000 cars of about 7 KB each, 30% of them on another number: the Give cover query took 0.62 to 0.68 s, against 0.55 to 0.61 s with the fixed 14 days, and returned exactly the cars that can take a cover. The one-time `list_until` update took 65 s, in batches of 200, and wrote up to 370 MB to the database log. That is about 46 KB for each car, once.

Home looks back 30 days instead of 14 for today's cover changes. That reads more cars only on the first days of a month or when an earlier month is picked, because the page already reads the whole previous month.

## Development web delivery and API reads (#1196)

The gateway and the static web service have separate releases. Check the deployed gateway before relying on private image revalidation. Test an authorised image twice and then revoke access. Expect the second request to reach the API with a validator and the last request to be refused. A 304 saves bytes while retaining the permission check.

```mermaid
flowchart TD
  G[Development gateway] -->|Public navigation| W[Web service]
  W -->|Browser validators| S[Static asset binding]
  S -->|Unchanged| H[304 with no body]
  G -->|Vehicle photo| A[Current access and photo check]
  A -->|Allowed and changed| B[Read or join immutable bytes]
  A -->|Allowed and unchanged| H
  A -->|Denied| D[Refuse without storage]
```

An isolated fixture with 100 cars and 1,000 active offers reduced the count result from 1,000 rows to 100. Median time over 15 alternating runs after warmup was 15.96 ms before and 1.35 ms after. Eight simultaneous cold requests for one 128 KiB display copy used one simulated storage read instead of eight. These results measure local work. Compare matched device and network samples before claiming a user-visible improvement.

## First photo change on phone web (#1230)

[Gallery](../../mobile/src/redesign/give/OpenCar.tsx) waits for the first visible phone photo before asking [PhotoStage](../../mobile/src/redesign/PhotoStage.tsx) for its neighbour. After a real step, a ready selection on web can warm two pictures on reported 4G with at least 3 Mbps or no downlink estimate. Data Saver and 2G suppress speculative transfers. The gallery uses decoded dimensions where available and falls back to Image.getSize. A late first photo retires the thumbnail even after a step. An early tap can still wait for transfer. Photo grants are unchanged.

In an isolated two-photo simulation with 128 KiB per image, 424 ms per load and 600 ms of viewing before Next, the remaining simulated network wait went from 424 ms to zero. Both paths used 256 KiB after Next. Stopping on the first photo used 128 KiB before and up to 256 KiB after. Device timing and actual image sizes vary.

## One car ahead on the phone's car page (#1237)

The car page decodes the next car's thumbnail before Next is pressed. Since #1673 it draws that photo and no words. Preparation makes no request and holds at most one additional preview. Its image must be an existing inline JPEG, PNG or WebP string no larger than 512 KiB. The preview needs device memory for the decoded image. Closing, losing focus or switching dealers discards the detail layer. The full detail request still starts on selection so fresh permissions determine actions and pricing.

In a local React Native test renderer with phone web selected, two warmups and 11 measured openings per revision, the median initial open went from 21.26 to 28.60 ms. The median Next render went from 10.47 to 8.79 ms. The destination reused an already loaded image in 11 of 11 trials, previously zero. Both used one 65,874-byte synthetic detail response after the tap and zero detail bytes before it. These are component timings with simulated loads. They exclude device image decoding, network time and painting.

The timings above describe the initial implementation at `507579f7`. The review change schedules preparation during idle time. The [phone tests](../../mobile/__tests__/nativeDealer.test.tsx) cover both a tap before preparation runs and reuse of a prepared image.

### Give Cover refresh cost (#1240)

The [local route test](../../backend/tests_docstore/test_give_cover_lists.py) used 24 synthetic JPEG thumbnails across Waiting, Given and Declined. One warmed run with PostgreSQL and the in-process API gave the following totals for three concurrent reads.

| Read | JSON bytes | Combined Accept value bytes | Elapsed |
| --- | ---: | ---: | ---: |
| Original | 377,690 | 9 | 50.9 ms |
| First with image keys | 378,914 | 81 | 55.1 ms |
| Repeat with 24 matches | 11,442 | 2,457 | 39.7 ms |

The first response adds keys. A repeat saves image transfer and parsing while retaining all database reads and image checks. Only 96 images and 4 MiB of image text fit across dealer lists. Misses still travel inline. These figures exclude compression, network transit and phone rendering.

### Busy Give Cover lists (#1240 review)

The 24-image measurement above used the original shared key list. Sending only each tab's keys now takes 873 bytes across those same three Accept values. The small sample fits entirely in memory.

The [busy-list test](../../mobile/__tests__/nativeDealer.test.tsx) simulates 150 Waiting, 300 Given and 600 Declined cars with 32 KiB of base64 per image and the API's 96-key limit per list. The original cache retained only the last response. Waiting lost every match in four of six completion orders. With the shared 96-entry budget split between groups, all six orders retained the first 64 Waiting images and 16 each from Given and Declined when no other page was cached. Combined Accept values fell from 9,585 to 3,249 bytes. Both designs reuse 96 of 1,050 images here. The gain is predictable coverage at the top of Waiting and smaller requests.

With Declined finishing last, median local mock response creation and client processing took 0.230 ms before and 0.352 ms after across 101 repeats following 30 warmups. This excludes network, JSON decoding and device rendering. [The memory test](../../mobile/__tests__/readMyVehicles.test.ts) also exercises all four groups with 256 KiB images, empty lists and session changes.

## Client performance sending stays best effort (#323)

A failed client performance batch is dropped with no retry and no error report, so measurement never adds load. The code now says so (`silent-ok`) for the app's hidden-error check.

## Where a dealer waits (#1302)

The gateway exposes two Server-Timing intervals on allowlisted dealer GETs returning 200. Sign-in, public routes, errors and writes omit them. Compare admission and upstream time to the API response times in Operations. On web, use the sampled report milestones to distinguish response headers, receipt of the complete file and the browser viewer's load event. These intervals start together. Do not sum them or interpret the last one as proof of page paint.

```mermaid
flowchart TD
    A[Open covering report] --> B[Verify dealer access and read report inputs]
    B --> C[Hash content keys and report data]
    C --> D{Valid private copy?}
    D -->|Yes| E[Read and verify saved PDF]
    D -->|No| F[Restore display images and render]
    E --> G[Recheck identity, access and current inputs]
    F --> G
    G -->|Changed| H[Refuse stale copy]
    G -->|Current| I[Return private PDF]
```

Isolated exercises on synthetic data provide a comparison of work, with no claim about hosted latency.

| Work measured | Before | After |
| --- | ---: | ---: |
| Two gallery preparation passes for a saved report, six WebP photos and one repeated repair photo | 1,426,184 bytes read | 0 photo bytes read |
| Home then Give Cover, ten identical thumbnail values, JSON plus Accept before compression | 502,271 bytes | 252,928 bytes |
| Opening market card for 75 adverts, JSON | 6,464 bytes | 153 bytes |
| Operations timing section with 16 groups, outside Performance | 3,854 bytes | 77 bytes |

For the photo exercise, storage was in memory and only preparation and sanitisation were timed. Three-run median time fell from about 746 ms to below 1 ms for the saved copy. A cold build still read 611,256 photo bytes. The request also pays for permissions, database work, PDF storage, rendering on a miss and transfer. A simulated six-photo gallery with 128 KiB photos, 540 ms loads, a 600 ms first dwell and 300 ms onward steps removed 240 ms of remaining wait on the fourth photo. An early exit can spend one additional display transfer on a fast link.

Measure first and repeated opens separately with the same car, account and device. Include data saver, stale grants, a price edit, a dealership switch, slow external calls and lost connectivity. Report median and tail timings with counts and bytes. A fresh deployment can cause the first request for each covering dealer to rebuild its copy.

## Password sign-in availability (#1320)

Separate password and passkey outcomes and count errors alongside successful request durations. On 18 December 2026 nine consecutive development password requests failed in 16 to 86 ms. The browser security check could not establish HTTPS trust. The readiness probe and passkeys still succeeded. Including those fast failures as successful latency samples would hide the outage. The first confirmed password success after restoring public trust took 1,076 ms at Railway. This is a single recovery observation.

The [Redis change](../modules/capacity.md#redis-certificate-rollout-1320) decodes a private trust certificate at pool construction. It adds no network call on sign-in. Exercise both the command and wake pools independently of the browser verification path.

## Capacity checks for 20,000 cars (#1302)

Use 100 dealerships with 200 cars each and two offers per car as a planning case. Test concentrated stock separately. Daily active users measure reach. Use concurrent starts and the rate of new searches to size bursts.

| Check | What to watch |
| --- | --- |
| Home, 200 visits in one warm interval | The simulated store records 601 logical reads, including one shared make aggregate. The fixture checks dealership isolation. Above 5,000 matching cars or 25,000 placements the response can be partial. |
| Waiting | The normal window holds 500 candidates plus one lookahead. Declined covers can return separately. Measure ranking cost and image bytes before enlarging any window. |
| External listings | Same criteria share one in-flight read. The local path allows 50 simultaneous callers by default, including joiners, and 12 active searches, with two outbound requests per site at once and 600 outbound hops per hour. Measure completed, refused and abandoned work alongside queue and source time. |
| Sign-in | Exercise password and second-factor peaks separately. Record hash queue refusals, pool wait, lock time and login p95. Preserve the hash cost and admission policy. |
| Background work | Compare notification backlog age and throughput during commits. Check audit growth, scheduled copies and photo cache churn during a busy hour. |

The capacity tests use simulated providers. The separate PostgreSQL fixture creates 20,000 synthetic submissions and 40,000 offers in a disposable schema and checks Home and Waiting reads. Run a separate staged workload with realistic media and multiple clients before setting capacity targets. Measure median, p95, failure rate and transferred bytes by operation and include concurrency, sample count, cache state and build. Before adding API replicas, coordinate any process-local budgets and paid lookup claims across instances.

## Measuring admission and completion (#1304)

Admission also notes when a server got its first real request, once, in memory (`request_admission.first_request_at`). The
hosting's readiness and liveness checks don't count. For 90 seconds from then, new cars are refused with 503 in the one release
that changes submission keys ([release steps](deployment-and-release.md#releasing-the-submission-keys-1499)). Those
answers are fast and prepare nothing, so leave them out of submission response times and error counts for that release (#1499).

Shared foreground change checks trade three SQL reads and one Redis MGET for live revocation checks across instances. A stable minute boundary causes no reload. See the capacity guide for measured card, thumbnail and Home costs. Record queue acceptance, elapsed time until usable data, successful completions, expired jobs and alternate-link opens separately. Confirm the database index plan on representative rows before increasing pool ceilings. The [capacity guide](../modules/capacity.md) specifies the distinct-search burst, warm cache test, 20,000-car workload and failure drills. A user opening an unchanged Trust Report still incurs permission, input freshness, integrity, download and device rendering time.

## Warm comparison and dealer budgets (#1306)

The authenticated synthetic API checks enforce p95 below 300 ms for indexed comparisons and Give Cover, 250 ms for Home, 150 ms for session checks, 100 ms for an authorised display photo, 1,000 ms for an existing Trust Report and 800 ms for login. The separate simultaneous read test times 200 distinct saved searches. Measure actual display and network times on mobile too. These thresholds describe test acceptance, not achieved service levels.

## Thumbnail cost in detailed market results (#1331)

In a local synthetic AutoTrader search with 25 adverts, adding 25 thumbnail links grew the uncompressed Redis result JSON from 6,750 to 8,575 bytes. Median decode and validation time across 200 repetitions rose from 0.110 to 0.152 ms, excluding Redis transport. Link lengths vary. The existing card response stays compact. The detailed view also incurs the image requests on the device.

In a separate disposable PostgreSQL run with 200 simultaneous indexed searches of 25 adverts each, every result retained its expected first thumbnail and p95 was 171.3 ms. This measures local service work only. Measure marketplace image delivery separately on a device.

## A car and its covers together (#1444)

The vehicle page used to read the car first and its covers second. It now asks for both at once. In a local test with the real distances (0.18 s to the API and back, 9 ms to the database and back, 300 cars) on 23 December 2026, the middle of five page loads went from 1,523 to 1,166 ms on a computer and from 2,017 to 1,690 ms on a phone. The number of requests (10 and 7) and the bytes did not change.

## Bounded vehicle pages (#1385)

[PostgreSQL](../../backend/core/vehicle_page.py) counts all scoped matches and returns a stable page of IDs ordered by the chosen key, submission time and ID. My Valuations applies the indexed list expiry prefilter to the main query and optional plate and guide projections. History retains archived cars. Only that page needs thumbnail and offer detail. Searching can require legacy plate extraction. Sorting by Source needs projected guide inputs and sorting by offer figures aggregates offers linked to eligible cars in this dealer scope. Those explicit operations cost more than the default sort. No supplier call is made. Exact counts still scan the matching scope and later offsets cost more. A CSV retains the final text and seen IDs on the client.

A [local integration run](../../backend/tests_docstore/test_vehicle_page.py) on 20 December 2026 used synthetic rows with tiny thumbnails. For 4,006 visible History rows, the legacy response was 2,290,965 decoded bytes in 398 ms and the new first page was 23,092 bytes in 69 ms. For 4,005 active valuations the corresponding readings were 749,028 bytes in 360 ms and 30,092 bytes in 99 ms. These single samples cover in-process requests including serialization. They exclude hosted network and rendering time.

## Database round trips per screen (#1444)

[bench_routes](../../backend/scripts/bench_routes.py) fills its own local database with 300 made-up cars the size of real ones and calls the routes each screen opens with, through the real app. A relay between the app and PostgreSQL holds every round trip back 9 ms and counts it, whether it is a statement, a prepare, `BEGIN` or `COMMIT`. It refuses any database that isn't local and drops its own at the end.

Measured on one machine on 23 December 2026, before and after this work. "Trips" is the longest chain of round trips before the answer. The times compare the two versions and do not predict hosted times.

| Route | Trips | ms |
| --- | --- | --- |
| A car's covers with their activity | 13 to 2 | 151 to 35 |
| Home's received covers | 9 to 2 | 111 to 34 |
| A dealer's car that has covers | 8 to 4 | 108 to 64 |
| Home's cars and figures | 6 to 4 | 97 to 65 |
| My Valuations, one page | 5 to 3 | 88 to 58 |
| Previous and Next in Give cover | 6 to 3 | 234 to 50 |
| Unread alerts | 5 to 2 | 60 to 28 |
| Changing a cover's price, with the owner's alert | 31 to 17 | 365 to 205 |
| Declining a car in Give cover | 13 to 7 | 156 to 87 |
| Saving a draft without new photos | 13 to 6 | 148 to 94 |
| Trading desk, receiving | 9 to 3 | 236 to 110 |
| Trading desk, giving | 12 to 6 | 777 to 448 |
| Admin: earlier valuations of a car | 3 to 2 | 105 to 29 |
| Sign-in | 17 to 14 | 421 to 400 |

Two independent reads are also made at the same time, but only when a second connection is already open and idle, as while a screen makes several calls. The table has one connection open. With three (`--open 3`) the alert list goes from 6 trips to 2, the trading desk page of covers given from 15 to 4, and second factors and outside covers from 3 to 2.

A request can't take less than the one statement that checks its session, about 18 ms here. A sign-in is mostly the password hash. The trading desk's covers given, the covers history and the admin list took over 200 ms here, because they carried their pictures inside the answer: 1.6 to 2.5 MB after compression. They no longer do ([below](#photos-for-the-rows-on-screen-1444)).

## Photos for the rows on screen (#1444)

Two builds were opened turn by turn against one local server with the hosted distances added (about 190 ms per API call, 9 ms per database round trip) and 300 made-up cars. Medians of three to five openings on 23 December 2026. The time is until every row and photo on screen is there; for Valuation History it is until the covers given are counted.

| Screen | Before | After | Data before | Data after |
| --- | ---: | ---: | ---: | ---: |
| Valuation History, computer | 2,016 ms | 758 ms | 2,302 KB | 242 KB |
| Valuation History, phone | 3,829 ms | 1,286 ms | 2,147 KB | 87 KB |
| Trading desk | 2,378 ms | 1,427 ms | 2,017 KB | 325 KB |
| Get cover, computer | 1,088 ms | 891 ms | 556 KB | 199 KB |
| Admin submissions, first visit | 1,345 ms | 504 ms | 1,572 KB | 393 KB |
| Admin submissions, again | 1,258 ms | 436 ms | 1,573 KB | 6 KB |

Home and Get cover on a phone were the same as before within a few per cent. Since then Home also waits with the photos of other dealers' cars until their rows are on screen, and a phone build asks only for photos within half a screen; neither was timed. The cost is one more small request for each screenful of rows. A row on screen shows its frame for about 0.2 s before its photo.

## Long lists a page at a time (#1444)

[bench_routes](../../backend/scripts/bench_routes.py) on 23 December 2026 with 10,000 made-up cars at 300 dealerships, for a dealership with about 1,000 cars and an agent who gave 1,793 covers. One database round trip costs 9 ms. Medians of three rounds on one machine; they don't predict hosted times.

| List | Read from PostgreSQL | JSON | Sent | ms |
| --- | --- | --- | --- | --- |
| Current valuations | 1,061 KB to 62 KB | 823 KB to 59 KB | 57 KB to 5 KB | 306 to 108 |
| Deal outcomes | 790 KB to 23 KB | 433 KB to 19 KB | 29 KB to 2 KB | 213 to 71 |
| Cover deadlines | 1,115 KB to 69 KB | 483 KB to 27 KB | 41 KB to 3 KB | 251 to 122 |
| Trading desk, receiving | 547 KB to 84 KB | 38 KB, the same | 3 KB, the same | 206 to 130 |
| Home's worklist | 1,061 KB to 371 KB | 823 KB to 308 KB | 57 KB to 30 KB | 306 to 165 |

What is sent for the first four no longer grows with the number of cars. Counting and sorting still pass over the light copy of the dealership's cars in the list's scope, so that part grows with one dealership's cars and not with the platform. A search with a sort takes 90 to 200 ms here. Home's worklist still grows with the cars open at one time, up to its limit of 1,000.

## Cars.co.za in the market listings (#1607, in review)

A third site is read for each new car, beside the other two and never after them, so the tiles and lists of AutoTrader and WeBuyCars don't wait for it.

- **Per new search:** one to three pages. A page is about 51 KB compressed (777 KB unpacked) and took 0.3 s on 29 December 2026.
- **Kept answers** save reads as they do for the other two sites. The re-check limits stay the same and are now shared by three sites, so each saved search is re-checked less often.
- **No advert pages.** Condition, roadworthy and the note come with the list, so a card costs no second read. A list of 75 adverts carries about 23 KB more, compressed, for its notes.
- **Photos** are asked for at 420 px: 17.6 KB instead of 70 KB. The browser reads them from the site.
- **Allowances:** 30 new searches per person and 90 per dealership in ten minutes (20 and 60 before), because each car now uses three. The limit of 600 page reads an hour stays and is now shared by three sites.

## Cost of marketplace diagnostics (#1667)

Each outbound response is checked for explicit challenge headers. Ordinary successes and permitted redirects produce no network warning. Only a response being logged needs its trace identifiers validated. A challenge on a refused request shares the same log line as the refusal. This saves duplicate log writes and keeps the response body out of diagnostics.

The check uses headers already in memory. It adds no supplier request, retry, database write for the standalone worker or extra read of the response body. Container log volume grows with failures and challenges. The number of dealers sharing a search does not multiply the warnings.

## Advert details in the market listings (#1529, #1540)

The search results never wait for the details: the app asks for them after the results are on screen. Measured on 25 December 2026:

| What | Cost |
| --- | --- |
| One AutoTrader advert page | About 29 KB compressed from the site and 0.4 s (12 adverts), then kept 24 hours for every dealer |
| Opening the AutoTrader results for a car nobody opened that day | At most 8 advert pages, about 230 KB from the site. The first six were on their cards 0.4 s after the list, on a local server |
| Scrolling on through 50 adverts nobody opened that day | One page per advert reached, 8 at a time. No card was still waiting when it came on screen, on a local server |
| WeBuyCars condition | No request. A full answer of 24 adverts grows from 1.2 KB to 2.0 KB compressed |

On the development server, from a phone on 25 December 2026, between the list and the details leaving the server: 0.3 to 0.4 s when the adverts had been opened that day (4 lists). For new adverts the first cards took 0.4 to 0.9 s and all of the first eight 1.1 to 2.1 s (4 lists). The server answered each details request in 28 ms (the middle of 23), and none failed.

The balance is on purpose. Every card shows its details without a press, but an advert is read only when the dealer scrolls near it. Reading them all at once would cost up to 75 pages per search.

A press on the first version took 1.8 s on a phone, on 25 December 2026, although the advert's page takes 0.1 to 0.4 s. The server always answered "not yet" and the app then waited a fixed 1.25 s. Now the server answers when the first advert is in, and the app asks at once for the others. The price is more, smaller requests: up to one per advert instead of one per ten, about 1 KB each.

## What searching under the right name costs (#1582)

The number of requests doesn't change: one AutoTrader search and one WeBuyCars search, which now carries every name the site uses for the car. A car whose own year gives an exact match needs no second search, and against the saved adverts 635 more versions on AutoTrader and 133 on WeBuyCars now get one. Reading and matching a full list of 72 saved adverts took about 10 ms on the development computer, against 8 ms before, and a kept advert is about 27 bytes larger (seats and power). Each kept result is read again once after the release. See [each site's own names](integrations-architecture.md#each-sites-own-names-and-wording-1582).

## What the years beside the car's own year cost (#1603, #1604)

A site with fewer than 25 adverts for the car's own year is read again for 2 years before to 1 year after. Read from a computer in South Africa on 29 December 2026, with nothing kept from before:

| Search | Own year only | With the years beside it |
|---|---|---|
| Volkswagen Tiguan Allspace 2023, AutoTrader | 7 adverts, 1 page, 0.4 s, 1.4 KB | 66 adverts, 4 pages, 0.7 s, 4.3 KB |
| Toyota Fortuner 2019, WeBuyCars | 11 adverts, 1 page, 0.2 s, 2.0 KB | 31 adverts, 2 pages, 0.3 s, 3.2 KB |
| Ford Ranger 2023, AutoTrader | 75 adverts, 3 pages, 0.5 s, 4.8 KB | The same: no second read |

The sizes are the compressed answer to the app. The own year is on screen while the other years are read, so nobody waits longer for it. The figure on the car's page needs no second read when the own year has an exact advert.

While the app waits for the other years, each repeat request that finds no shared result reads the saved one from the database: one row by its key. It never reads the site again.

Two costs grow with use. A longer list means more advert pages read as a dealer scrolls, and those count towards the 300 an hour for everyone. People with a different AutoTrader rating need their own search: at most three kept results for a car instead of one. Dealers with the same rating still share one.

## What the first look-up of a car costs in the market lists (#1565)

On 25 December 2026 a dealer waited 1.7 to 4.4 s for the AutoTrader list of a car nobody had looked up before. The sites themselves are fast. Read from a computer in South Africa the same evening:

| Search | One page after another | Now | WeBuyCars |
|---|---|---|---|
| Ford Ranger 2022, 75 adverts on 3 pages | 0.67 s | 0.50 s | 0.22 s |
| Toyota Corolla Cross 2023, 75 adverts on 3 pages | 0.61 s | 0.34 s | 0.27 s |
| Suzuki Jimny 2021, 18 adverts on 1 page | 0.20 s | 0.14 s | 0.36 s |

The rest was our own waiting. The server queued the search and said "not yet" at once. The app then waited 1.25 s before it asked again, and 1.9 s the time after. Two changes:

- **The request waits for its answer**, looking every 0.1 s for up to 2.5 s (`SHARED_WAIT_S` in [live_listings](../../backend/services/live_listings.py)). A search that takes longer still gets "not yet", and the app asks again as before. No app change is needed, so older installed apps gain too.
- **AutoTrader's second and third pages are read together.** The same pages are read, in the same order in the list, and never more than two at a time.

**Cost.** No more requests to the sites. Waiting takes up to ten small Redis reads a second for each search, and saves the app's second request. A waiting request also keeps a place on the server, so at most half of the places for market requests (25 of 50 by default) may wait. In a rush the others hear "not yet" at once, as all of them did before.

## What the report order fixes cost (#1499)

- **Paid calls.** Fewer: a repeated accident lookup, an interrupted order, an edited car, and two people asking for the same analysis no longer pay again.
- **An order** takes one more read of one field, under the car's row lock (`refuse_replaced`). The supplier's answer takes seconds, so the wait doesn't change for the dealer.
- **A VIN Reports order** takes one lock and up to two small reads more, for an order already placed within the day and for an answer that is waiting on an earlier one. A repeat ends there, instead of waiting seconds for the supplier and paying again.
- **An accident lookup** takes one more small read, for an answer that is waiting on an earlier order. A refresh within a day ends at the stored answer.
- **A covering dealer's page** still reads the car in one statement. Unfinished orders are left out of the rows it returns. The filter inside the statement would have turned one read into several.
- **An edit** takes one more read of the car's report fields and a few small claim reads, inside a write that already locks the car. It also queues one saved-search scan for the worker.
- **Long model ranges.** A version sold for more than 15 years now takes one market search, or two when the car's own year has no exact advert. It counts against the same budgets.
- **Lists, polls and the car page** read no new column. The ownership status read carries one more short field.

These are counts from the code. No timing was measured, because no page or list read changed.

## Every photo in view on the dealer's own vehicle page (#1530)

The owner asked on 25 December 2026 for a bigger photo with the rest of the car's photos under it. Opening the page on a computer therefore asks for every photo of the car, six at most, where it asked for one. The Give cover vehicle page already did.

| Opening one car on a computer | Before | After |
| --- | --- | --- |
| Photo requests, own vehicle page | 1 | 1, then the others once the first is on screen (3 more for the four-photo test car) |
| Photo bytes, a car with six photos at about 82 KB each | about 82 KB | about 490 KB, the first time only |
| Photo requests, Give cover vehicle page | all of them | all of them |
| Other API reads | unchanged | unchanged |

The 82 KB is the mean of eight sample photos made into display copies with the server's own settings (1,000 px, quality 80; 28 to 145 KB each). Real cars were not measured. What keeps the cost down:

- The large photo is never held up: the small ones wait until it has loaded.
- Stepping to another photo is then instant, and costs nothing more. Before, each step was its own download, so a dealer who looked at every photo paid the same.
- Photos are private, so a browser keeps the copies but asks whether each is still allowed (`private, no-cache` with an ETag). A second visit sends up to six of those checks where it sent one, each answered 304 without the picture.
- On a connection that saves data, or a very slow one, the small photos stay as names.

The cost grows with the photos of the one car on screen, never with the number of cars, covers or dealers. The display copy stays 1,000 px. The photo is 943 px wide in a 1920 px window, so it is sharp on an ordinary screen and slightly soft on a high-density one; a larger copy would cost storage and transfer for every car.

## Dealer-initiated market searches (#1677)

One full own-year sample containing an exact advert now costs one start on a cold cache. The results sheet waits for paid refreshes and follows the existing pending poll schedule. When it closes, only the matching visible tile rereads the shared result. A daily refusal expires no later than SAST midnight, even when the normal two-minute failure cache would last longer.

A Cars.co.za tile reads the existing queue or snapshot without starting a paid job. The optional paid route can request the car year, nearby years and the production range once each for a dealer action. A hit reuses the public rows and recomputes private matching. Each cache miss allows up to ten newest listings and USD 0.20 in actor charges.

The actor has 60 seconds to run, including its shutdown allowance. The worker waits up to 18 seconds for completion within the existing 25-second search deadline. A late run can still incur charges. The worker never repeats a paid start and accepts only a completed run with usable results or a confirmed empty search. A single empty record after field filtering logs `market_apify dataset=empty_record` without any provider text. One transient failure reading the completed result may use a second free GET. The API never polls Apify directly. The worker keeps existing concurrency limits and batches the cost counts outside the request.

## Revision history

| Date | Version | Change |
| --- | --- | --- |
| 2026-12-09 | 1.0 | Initial living reference; refresh with relevant changes |
| 2026-12-09 | 2.0 | Engineering configuration, implementation and operational verification expanded |
| 2026-12-09 | 2.1 | Added dated Neon/Cloudflare verification and remaining gaps |
| 2026-12-09 | 2.2 | Rechecked Cloudflare source and corroborated EU R2 destination; documented remaining permission and runtime gaps |
| 2026-12-09 | 3.0 | Added source-grounded implementation, operational verification and recovery contracts |
| 2026-12-12 | 3.1 | Described how a change is read again after a failed read (#914); only that paragraph was re-verified |
| 2026-12-12 | 3.2 | Described when a menu press is timed (#952); only those sentences were re-verified |
| 2026-12-14 | 3.3 | Overlapping Home work (#990). Reviewed the changed contract only. |
| 2026-12-14 | 3.4 | Initial and deferred web assets (#989). Reviewed the changed contract only. |
| 2026-12-14 | 3.5 | Bounded console reads and workflow counters (#1043). Only this change was reviewed. |
| 2026-12-14 | 3.6 | Read cost of per-car feed days (#1063). Only this change was reviewed. |
| 2026-12-16 | 3.7 | Development web delivery and API reads (#1196, scoped review). |
| 2026-12-16 | 3.8 | Phone gallery timing and transfer trade-off (#1230). |
| 2026-12-16 | 3.9 | Phone feed preview work and measured trade-off (#1237). |
| 2026-12-16 | 3.10 | Deferred preparation and repeat transfer on Give Cover (#1237, #1240). |
| 2026-12-16 | 3.11 | Measured all six response orders with 1,050 cars (#1240 review). |
| 2026-12-16 | 3.12 | Client performance sending explained (#323). Only this section was checked. |
