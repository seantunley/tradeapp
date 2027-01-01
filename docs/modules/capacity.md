# Capacity and worker operations

## Development hosting on 31 December 2026

One Cape Town API owns schedules. One market worker and one notification worker coordinate through Valkey. With ten connections per process plus eight reserved the plan is 38 against the development budget of 45. Recheck the total and reserve before adding replicas. The recovery copies are offline and never count as active capacity.

[Current architecture, verification and recovery](aws-development.md) · [#1653](https://github.com/seantunley/tradeapp/issues/1653)

## Earlier reference and implementation details

This is the implementation contract for #1304. All new distributed services are opt-in. Run the review build with the ordinary single API first. The PostgreSQL schema and the private document store remain authoritative. A successful queue submission says nothing about completion time.

## Request flow

### Phone first response (#1312)

For the Home dashboard, [the page query](../../backend/core/cover_browse.py) reads the first 40 ordered keys. The ordinary window uses one extra key to detect truncation. The Waiting window with `totals=1` counts the eligible keys independently of the preview. Both paths reject historical records early. Small uncompressed rows skip media removal inside PostgreSQL. Other rows are compacted before repeated field reads. Only keys, aggregates and authorised card fields leave the database.

### Active stock and Home totals (#1385)

Waiting keeps the materialised eligible keys for exact facets and inlines the matching subset for pagination. Canonical timestamps retain PostgreSQL validity checks. Filter values and visibility are resolved on each request. There is no new shared cache or index.

Local in-process tests used 20,001 synthetic pending vehicles, 6,666 owned and 13,335 eligible to cover. In a development comparison the median of four warm requests for the personalised 40-card page changed from 243 to 214 ms at 16,625 decoded JSON bytes. A PostgreSQL plan with buffer counts showed 13,335 eligible rows and 3,310 shared buffer hits in both builds. The second materialised subset disappeared. The query still processes the whole eligible set. These timings vary with host load and do not establish hosted capacity.

In that fixture the owner preview changed from 1,000 rows and 335,769 bytes to 40 rows and 13,564 bytes, with the full count available. The [owner preview](../../backend/services/home_analytics.py) includes the newest 40 open vehicles plus up to 25 each for the largest offer gaps, the longest waits and deadlines within 24 hours. Removing duplicate IDs leaves at most 115 vehicles. [Home tests](../../backend/tests_docstore/test_home_analytics.py) also check 6,600 scoped vehicles and 13,200 placements in a 20,000-vehicle fixture. Existing version and scope checks on [shared rollups](../../backend/services/home_rollups.py) remain in force.

#### One dealership at the 20,000-vehicle limit (#1393)

On 20 December 2026 a separate isolated PostgreSQL 18 run used 20,000 pending vehicles from one dealership, all listed this month, and 20,000 active offers without revisions. Of those vehicles, 25 had two offers below the dealer's price, 25 had no offer after 30 hours and 25 others were due within 24 hours. These groups were separate from the newest 40. Each measurement used five sequential warm runs after one warm-up, excluding setup. Both the owner count and the monthly comparison included all 20,000 vehicles.

| Local operation | Median | Observed range | Result |
| --- | ---: | ---: | --- |
| `owner_totals` | 546 ms | 425–876 ms | 19,975 vehicles with cover, 115 preview IDs |
| Direct `_compute` for the current month, warmed make cache | 1,530 ms | 1,230–9,027 ms | Complete summary, one offer per vehicle on average |
| `GET /api/submissions/my?dashboard=1` | 223 ms | 188–318 ms | 1,000 rows, 314,028 decoded bytes |
| Same request with `totals=1` | 586 ms | 548–1,000 ms | 115 rows, 35,939 decoded bytes and exact totals |

The two authenticated requests ran in process on the same build and data. Exact owner totals reduced decoded response size by 88.6% and added 363 ms to the median. Counting the full scope and aggregating its offers costs more than returning a capped list. The direct monthly comparison now checks up to 20,001 candidates instead of stopping at 5,001 to signal a partial result. One monthly run took 9 seconds on the shared local host. Its cause is unconfirmed. Repeat at representative concurrency before drawing conclusions about hosted latency.

Measure both the active pool and a mostly expired pool. Compare the ordered IDs, truncation, compressed bytes and time with the ordinary window. [Route tests](../../backend/tests_docstore/test_give_cover_lists.py) also check the detail fields and authorisation. Remove the two dashboard query flags from the client to revert to ordinary windows. No cache or migration is required.

Budget one additional indexed lookup on the existing database connection for the first candidate on an opted-in personalised visit. Up to 128 KiB of checked inline image text can accompany the response. All remaining rows keep the compact projection. An empty page has no picture lookup. Measure time to the first visible picture as well as response size and server duration. To return to mounted thumbnail batches alone, remove `first_picture=1` from the Waiting request in `mobile/src/redesign/give/useGiveCover.ts` and redeploy the client, or revert this change. There is no runtime switch.

### First windows and independent navigation (#1385)

The three 40-row Give cover reads still start in parallel. [Paging](../../mobile/src/redesign/give/useGiveWindow.ts) uses the identity of the visit batch so a sibling response does not invalidate an in-flight continuation. Retrying a failed tab keeps the successful first pages. Direct vehicle links request a bounded list of keys for navigation and skip the card, thumbnail and report projections. This saves transfer and enrichment work. The queue still checks the open window and the agent's offers and declines on every read.

A live update reads the pages a dealer has already opened again (#1499). With only the first page open it costs nothing extra. Each further page adds one 40-row read, sent one after the other, and known pictures are matched by key instead of sent again. When the car being read is no longer in those pages, one more read asks for that car alone. On a local database with 3,000 open cars it took 15 ms and 0.9 KB, against 21 ms and 24 KB for a page of 40 rows without pictures. A list that changes again during the refresh starts over at most once in five seconds. Leaving the screen, changing the list or a newer change stops the rest. Count these reads when many dealers scroll far during a busy hour. Transfer on a hosted server has not been measured yet.

### Photos in the phone's Give cover list (#1439, #1673)

[The phone's list](../../mobile/src/redesign/give/GiveMobile.tsx) draws the cars on screen and about two screens either side, whatever the size of the list, and only those ask for a photo. It remembers the last 40 photos of at most 256 KiB of encoded text each. This limit excludes browser decoding and the existing shared thumbnail reader. Scrolling near the end reads the next page of 40 rows once. It never fetches a detail.

A local 390 x 844 Chromium comparison used 64 made-up cars, 150 ms added to each answer and a processor slowed four times, in two to three runs of each build. Opening the list read 5 photos in 3 requests. The one-car view it replaced read 2 in 1. Everything else was the same: three lists and 39 KB without photos. Looking at the next nine cars took nine requests for nine photos in both, and neither read a photo twice. The first car appeared after about 2.7 seconds against 2.5. The longest pause while moving from car to car was 50 to 67 ms against 75 to 100 ms. These figures cover client behaviour on one computer, not a hosted server or a real phone.

An earlier run, of the one-car view, used a synthetic page of 40 rows reporting 20,000 total, a repeated WebP fixture with per-row fingerprints and a 350 ms delay added to thumbnail fetches. After seven forward swipes spaced at least 450 ms apart, seven reverse swipes took a median 395 ms from touch release to a loaded image on the matching card before the change and 26 ms after. Reverse thumbnail requests fell from seven to zero and JSON response bodies from 721 bytes to zero. Startup and forward browsing together used nine thumbnail requests and 694,828 JSON bytes in both builds. These measurements cover client behaviour. They do not establish backend throughput or physical device memory usage.

### Local market comparisons (#1306)

The optional comparison index runs under the signed-in listings route. It retains the public result of each approved search, including its original observation time. The current dealership's vehicle, trim and drive are matched after the read. A result for different model years, fuel or transmission cannot satisfy the request. The reads are one to three: first the car's own year (#1483), then 2 years before to 1 year after when it has fewer than 25 adverts (#1603), and its production years only if none of those has an exact match. A person's own AutoTrader rating (#1604) is a separate result, so people with the same rating share it. One search covers at most 15 production years (`live_listings.MAX_YEARS`). For a version sold for longer, the 15 years around the car's own year are searched. Until #1499 such a search was refused, so 55 versions had no comparisons at all. Results are kept under the name the site uses for the car (#1582), so the first look-up of a car whose name was corrected reads the site afresh.

```mermaid
flowchart TD
  Request[Dealer opens comparisons] --> Access[Check vehicle access and source permissions]
  Access --> Index[Read exact public search key]
  Index --> Fresh[Under 30 minutes]
  Index --> Older[Nonempty and under six hours]
  Index --> Miss[No usable result]
  Fresh --> Match[Apply private match]
  Older --> Match
  Older --> Queue[Check shared queue and budgets]
  Miss --> Queue
  Saved[Scheduled open car checks] --> Queue
  Queue --> Worker[Approved source worker]
  Worker --> IndexWrite[Update public observation]
  Match --> Screen[Show prices, observation time and available thumbnails in details]
```

With local reads off, the original daily job checks up to 18 searches and cleans up historical adverts. It keeps its shared economy wake-up and never touches the snapshot table.

With local reads on, the scheduler runs at 05:00, 07:00, 09:00, 11:00, 13:00, 15:00, 17:00 and 19:00 SAST every day. At most two distinct searches per slot means 16 scheduled searches per day across all sites. A search can involve multiple requests. Only still-open cars whose owning dealership opened the search in the last 24 hours qualify. The least recently checked searches go first. Two hours is the schedule, not a guarantee for each car. Redis claims each slot once across restarts. Missed slots are skipped. The scheduler sleeps overnight, including after a restart.

In economy mode a short-lived Redis activity marker lets the scheduler skip database reads on idle slots. The first claimed slot of the day still runs history retention. The snapshot sweep runs separately after a check, removing at most 500 rows older than 24 hours. A cleanup failure increments the failure counter and logs a warning. Disabling the feature pauses snapshot cleanup. Clear outstanding rows under the retention policy before decommissioning it.

A saved nonempty observation shows a warning from 30 minutes and expires after six hours. Opening it before two hours or between 20:00 and 05:00 SAST cannot trigger a background refresh. Empty results expire at 30 minutes. A dealer can still request a missing comparison at any time. On-demand activity, including reopening an older comparison during the day, has its own limits and can wake the database.

A request for a market list waits up to 2.5 seconds for its search to come out of the shared queue (#1565), because the sites answer in 0.14 to 0.67 seconds. At most half of the server's places for market requests may wait like this: 25 of 50 with the default `MAX_CONCURRENT_REQUESTS`. The others hear `pending` at once and ask again later, so lists that are already saved are still answered in a rush.

The initial deployment still needs the owner migration in development. Keep `MARKET_LOCAL_READS=0` until the approved sources, retention permission, restricted role, Redis, queue and worker are verified. Enable `MARKET_LOCAL_READS=1` on the API and market worker with `MARKET_QUEUE_ENABLED=1`, `MARKET_LISTINGS_STORE=1` and live searches allowed. Missing source permission prevents active indexing. Use the operator's capacity response to distinguish the configured flag from the active state. Disable local reads on all roles to revert to ordinary shared dispatch. Leave the table in place through rollback.

### Performance checks

CI runs `test_market_snapshots.py` and `test_dealer_latency.py` in the serial backend group. The market burst fixture contains 200 populated responses of 25 synthetic adverts each, plus 19,800 padding rows. It checks all prices, rejects provider work and measures time from common release to each result. The API test separately uses the authenticated application fixture. Its market request is answered by one kept search of the car's own year with an exact match (#1483). It checks status and meaningful results before timing 20 successful reads per operation following warm-up. Missing data or a bad response fails immediately. A timing miss gets one repeat sample on the shared runner. A second miss fails. Route latency excludes browser, network and device rendering. Benchmark a real installed phone app separately.

```mermaid
flowchart TD
  Phone[Phone or desktop] --> API[Authenticated API]
  API --> DB[(PostgreSQL)]
  API --> Store[(Redis)]
  API --> Images[Image pool]
  API --> Reports[Report and check pools]
  Store --> Market[Market consumers]
  Market --> Gate[Check switch and hop budget]
  Gate --> Site[Approved site]
  Market --> Store
  DB --> Outbox[Notification worker]
  Outbox --> DB
```

The API resolves dealership reach, checks the session, and performs private matching. Shared keys have an environment prefix and version. Home retains private aggregates only in process memory. Source searches use a digest of site, make, model, years, fuel and transmission. The shared result drops tracking parameters, seller names and free-text notes. The worker can archive permitted observations without attaching the requester or vehicle ID. Per-car recheck scheduling stays with authorised API calls.

Redis and local market snapshots can carry one approved thumbnail URL per advert for detailed comparisons (#1331). The client downloads the image directly from the marketplace. Neither store holds image bytes. The trends archive and compact card responses omit the link. If a result would exceed 384 KiB, the writer retries encoding without thumbnail links before applying the same size limit. Missing or invalid links leave the advert and its price in place.

## List freshness and measured costs

Shared versions stay stable across minute boundaries. Failed publishes retry with fresh tokens after one to thirty seconds. More than 5,000 pending scopes trigger a single broad invalidation. The retry set is local to the process. If it dies during an outage, refresh affected clients after recovery. Version keys expire after 24 hours. Four market consumers and one [change listener](../../backend/core/live_changes.py) use a dedicated pool of up to five additional connections with 25-second socket timeouts. Market consumers wait up to 20 seconds for a Redis signal and then check the queue again. A lost hint can delay recovery by one wait. Ordinary commands keep the two-second timeout. A failed signal cannot lose the leased queue item.

The listener starts on the first stream and stops when the last one closes. It subscribes before the initial read. Redis publishes hashed scope keys in the same transaction as the new revisions. Every subscriber checks its current scope and reads authoritative versions. If the listener fails, streams close and visible clients poll until they reconnect. The 25-second snapshot also repairs a missed notification.

Single-instance version polls use zero SQL reads with a current profile, verified family deadline and the standard change hook. A revoked family receives no version. A missing hook or missing deadline requires a family read. Live streams and shared instances still check the database.

Warm loopback comparisons with PostgreSQL 16.2 and Redis 6.2.14. Synthetic authenticated requests used the actual handlers in a small ASGI harness with gzip, excluding unrelated middleware, public network and devices. Medians over five runs with 180 cars, 60 per tab, generated 160×120 JPEGs and three parallel list requests. Poll medians use 20 samples. Bytes are encoded response bodies.

| Path | ms | Bytes | SQL reads | Redis MGET |
| --- | ---: | ---: | ---: | ---: |
| Local change poll | 0.42 | 131 | 0 | 0 |
| Shared change poll | 2.29 | 131 | 3 | 1 |
| Three inline lists | 203.55 | 1,986,921 | 35 | 3 |
| First 40 per tab | 99.65 | 3,410 | 34 | 3 |
| First pages plus 12 Waiting photos | 123.73 | 135,795 | 40 | 3 |
| 12 photos, cold → reuse | 30.91 → 16.93 | 132,385 → 369 | 6 → 6 | 0 |
| Home direct → warm summary | 21.25 → 3.63 | 463 → 463 | 6 → 3 | 1 → 2 |

Photo reuse grows the Accept value from 27 to 423 bytes. Shared polling verifies the user, home dealership and session family on each request to preserve cross-node revocation. With 200 foreground clients polling every five seconds, budget about 40 requests, 120 SQL reads and 40 MGETs per second. This can prevent Neon suspension. Hidden screens stop polling. Local mode may answer a warm poll from memory.

A separate single-request check used 20,001 synthetic cars and a stubbed billing hold. The standard page took 499 ms, a plate match 511 ms and a model search 517 ms. The full eligible set still costs database time for exact ordering and counts. Measure concurrent p95, query plans, CPU and pool waits on representative data before expanding. These samples do not establish hosted capacity.

Waiting rejects closed, retracted, superseded and historical records before stripping media or sorting. The coarse UTC date screen includes a day for timezone offsets. The exact individual deadline remains authoritative. On 20,000 historical rows plus seven test rows, four reached the projection and three met the exact deadline. Since #1444 an index of the open cars comes before the date screen, so closed and archived cars are not read at all. The planner can still choose a sequential scan while most cars are open. Check actual row counts and buffer reads in staging.

## Round trips and look-ups (#1459)

Medians of six requests per path on PostgreSQL 16 with 1,000 synthetic cars, 121 accounts and 8 ms added to every database round trip. Both versions ran side by side on one machine. The numbers compare the two versions and do not predict hosted times.

| Path | ms before → after | Round trips | Database KB |
| --- | ---: | ---: | ---: |
| Session check | 47 → 30 | 2 → 1 | 1 → 1 |
| Unread alerts | 93 → 71 | 7 → 5 | 1 → 1 |
| My Valuations dashboard | 1,734 → 153 | 10 → 5 | 29 → 28 |
| Own car, light | 174 → 129 | 12 → 6 | 62 → 61 |
| Give Cover car detail | 173 → 127 | 12 → 6 | 19 → 19 |
| History | 250 → 159 | 9 → 6 | 1,514 → 1,513 |
| Whole Give Cover list | 3,736 → 1,251 | 28 → 18 | 54,851 → 4,867 |
| Whole admin queue | 2,535 → 465 | 8 → 4 | 45,112 → 1,389 |
| Admin make catalogue | 262 → 82 | 8 → 4 | 61,636 → 1 |

Each checkout of a pooled connection costs one round trip less. A path that checks out several connections saves one for each. The Give Cover vehicle gallery and the windowed Give Cover page did not change measurably, because their time is spent in the statement itself.

## Lighter car records (#1459)

The same method on top of the figures above: 1,000 synthetic cars with a 44 KB list photo, 8 ms added to every database round trip, medians of six requests. "After" uses the light copy of a car and sends list rows before their photos.

| Path | ms before → after | Database KB | Response KB |
| --- | ---: | ---: | ---: |
| My Valuations, first 40 rows | 133 → 64 | 1,517 → 30 | 1,528 → 43 |
| History, first 40 rows | 164 → 56 | 1,515 → 28 | 1,523 → 37 |
| My Valuations search | 156 → 73 | 1,531 → 44 | 1,528 → 43 |
| Deal Outcomes | 111 → 44 | 1,504 → 17 | 1,499 → 15 |
| Photos for eight rows | new, 45 | 352 | 350 |
| Home figures | 132 → 55 | 7 → 7 | under 1 |
| My Valuations dashboard | 139 → 85 | 28 → 28 | 17 → 17 |
| Own car, light | 107 → 70 | 61 → 61 | 60 → 60 |
| Give Cover car detail | 72 → 29 | 18 → 18 | 1 → 1 |
| Admin queue page | 525 → 173 | 2,136 → 2,137 | 1,801 → 1,801 |
| Admin queue counts | 182 → 55 | 281 → 281 | under 1 |

The larger saving is inside PostgreSQL, which no longer unpacks photos to find a car. The pages it touched for the Home figures fell from 536 MB to 15 MB, and for the admin queue page from 1,333 MB to 13 MB.

Costs, on 2,000 cars averaging 63 KB:

| Measure | Before | After |
| --- | ---: | ---: |
| Update one car | 74 ms | 8 ms |
| Add one car | 6.0 ms | 6.4 ms |
| Write-ahead log for one update | 139 KB | 139 KB |
| Table | 265 MB | 267 MB |
| Indexes | 2.3 MB | 6.1 MB |

The update is faster because the car is found by an index. Storage does not shrink, because the full record keeps everything. Adding the column took 5.2 seconds with the table locked, and its indexes 1.7 seconds without a lock. Expect both to grow with the size of the table. These are local figures and do not predict hosted times.

## Startup and process layout

Hosted development uses `APP_ENV=production` for safeguards, `APP_STAGE=development` for stage, `DB_SCHEMA_MODE=runtime` and `AUDIT_GUARD_REQUIRED=true`. Confirm these on each worker before enabling shared dispatch. Verify PostgreSQL 16 or later for input validation and Redis support for BZPOPMIN.

1. Deploy the compatible API and web application first. Verify the installed phone app can show pending results and keep its safe site link available. Confirm current schema, audit enforcement, runtime role and security settings on each service. Retain the existing development authentication controls.
2. Choose a dedicated, persistent, **noeviction** Redis service near the application. Use one writable primary supporting transactions, Lua scripts, TIME, expiry, sorted sets, hashes and multi-key reads. Cluster cross-slot operation is unsupported. Require authenticated TLS outside loopback. Limit credentials and network reach to this environment. Monitor memory and denied writes. The service stores rate windows and cooldowns too. Never routinely flush it.
3. Declare peak process counts and the application connection allocation on every process. Count deployment overlap, migrations, standby and other consumers in the plan. Allow at least two connections per process for startup. The application validates the declared envelope only. It cannot discover unrelated pools or enforce a platform replica count. Verify the effective ceiling against the database, pooler and other clients.
4. Use the [configuration register](../architecture/configuration-register.md). Deploy a single scheduler owner. Drain any prior workers and pause new live reads before switching modes. Avoid running local and shared budgets in parallel. Preserve existing source cooldowns and wait for outstanding local limits to lapse before resuming. Launch `python -m services.market_queue` from `backend` with the same environment, permissions and source switches. Check worker presence and a synthetic queue read, then resume permitted traffic. A worker told to stop asks its loops again every 5 seconds until they have ended (#1539). If one is still draining, its console log names the task. No additional sites are enabled.
5. Launch `python -m notification_worker` with the same restricted runtime database and delivery configuration. Verify sender registration, queue age, claim expiry and delivery to a controlled test recipient before switching traffic. External delivery checks every 15 seconds even in economy mode. This can prevent database suspension. Allow longer than the delivery lease for shutdown. Preserve the existing delivery keys and audit trail.
6. Only after the scheduler owner has seeded the application and passed readiness, add API-only processes in a separate service with `TRADEAPP_SCHEDULES=replica`. Use exactly one process in the owner service. Role selection is explicit and has no automatic failover. Replace a failed owner only after fencing the old process. Keep the deployment's existing restricted runtime checks in place. Monitor job progress separately from worker presence.

### Redis certificate rollout (#1320)

On 18 December 2026 a cache-only certificate file overrode public HTTPS trust for password verification. The development recovery command combines public and private certificates. This is a temporary bridge. Readiness alone passed during the incident.

1. Deploy the version that reads `CACHE_CERT_B64` on both Redis pools. Keep the combined bundle during this step. Use a base64-encoded PEM certificate for a private issuer. Hostname and chain verification stay enabled.
2. Once each service runs compatible code, remove the cache wrapper and its `SSL_CERT_FILE` and `SSL_CERT_DIR` overrides from that service. Keep its existing launch command, Redis settings and certificate variable. Roll one service at a time. An older worker still needs the combined bundle.
3. Check the Redis write probe, worker heartbeats and a queue wake-up. Verify a browser password sign-in through the security check. Passkey success alone does not exercise that call.
4. For rollback restore the combined bundle before switching to an older image. Never replace public trust with a cache-only file or disable verification.

## Personalised certificate capacity (#1379)

Each authorised Cover Certificate download is one render admitted through the existing bounded stored-document build queue, without inserting a persisted PDF version. Repeated downloads reuse the display media cache but not a personal PDF. The successful dealer latency test exercises an eligible cover and a separate Waiting vehicle; its existing budget is unchanged. Measure render admission, execution and download latency before expanding concurrent use; overload returns the existing busy response.

## Session restore capacity (#1444)

Measure a returning visit separately from password and passkey verification. The client coalesces concurrent access requests for the selected session. Startup exchanges include the account and idle deadline in one response. PostgreSQL remains on the authorization path for revocation. Shared Redis can reject spent challenges early, and a cache timeout falls back to database consumption. Count exchanges separately from activity renewals when sizing API capacity.

## Capacity signals

The security operator's endpoint timing request with `market_timings=true` includes declared SQL slots, per-process media counts and, with shared storage, worker presence and market reservations. Workers announce every ten seconds with a thirty-second expiry. A reservation can linger until the next admission or expiry after a crash. Presence measures event-loop activity. Cross-check completed searches, aged outbox rows and failed jobs. Readiness uses an expiring write. On store failure, protected requests can return 503 and shared listings degrade to the site link. A picture or PDF link counts in the shared window of the person it was made for, in one call, and the shared list alone decides which people and addresses are refused (#1499). Never let an additional API use a fresh local budget.

The market queue permits 200 outstanding distinct source searches across the deployment. Duplicate keys join. The per-user allowance is 30 fresh requests per ten minutes, per-dealership 90, and a user with six outstanding jobs cannot take another waiting slot when at least 12 are outstanding. Each of the three sites has two active slots; Cars.co.za joined with #1607, and the allowances grew by half so a person can open as many cars as before. Across sources each page or redirect consumes one of 600 hourly hops. A search may need several hops. Each queued item has 65 seconds to start, 25 seconds to read and a 30-second exclusive lease once started. A late worker cannot replace a newer result. Successful results expire after 30 minutes and failure suppression after two. An expired job requires a deliberate new request. The mobile reader issues at most 13 foreground status requests over 100 seconds. A user can open the site immediately.

## Repeatable verification

Use isolated loopback services with synthetic accounts only. From `backend` install the development lock. Set `APP_ENV=test`, a disposable `DATABASE_URL` and `TEST_SCALE_REDIS_URL`, then run the focused checks below. The test runner creates a temporary database schema and unique expiring Redis namespaces. All provider responses are local test doubles. A hand-over call slower than the time between a block and its release makes the block look newer than the release, so the shared-limits tests make the waiting blocks a minute old instead of sleeping (#1588). One of them delays the call by 0.6 seconds.

```sh
python -m pytest -q -s tests_docstore/test_scale_capacity.py tests_docstore/test_market_queue.py tests_docstore/test_distributed_limits.py
python -m pytest -q tests_docstore/test_home_rollups.py tests_docstore/test_media_execution.py tests_docstore/test_notification_worker.py
TEST_MARKET_HOP_MS=500 python -m pytest -q -s tests_docstore/test_market_queue.py -k different
```

The tests require the existing submission-id index for the analysed sample, two consecutive bounded ID pages over 20,000 cars, and lossless membership across 40,000 offers. The queue check admits 200 distinct queries from separate identities with one simulated site, refuses overflow, requires all 200 results, checks the number of hops and caps simultaneous reads at two. At half a second per hop the theoretical floor for this unusually concentrated batch is 50 seconds. Adding API replicas cannot remove this floor. Prefer a licensed bulk feed or scheduled authorised refresh of common keys if measured demand exceeds the source allowance.

Before rollout measure cold and warm p50/p95/p99 at device, edge, API and database separately. Test 200 daily sessions and 200 concurrent requests separately. Include group changes, logout on another node, in-flight cancellation, worker loss, store failover, a cold Trust Report and an unchanged report, browser and installed app. Check for cross-account exposure, duplicate sends, chargeable calls, slow queries, pool waits and incomplete cards. Compare the same region, release, population and traffic mix. Synthetic results exclude network, authentication and real site variability.

## Give Cover page limits (#1444)

Each event loop retains at most 128 [live page ranges](../../backend/core/cover_pages.py) with a maximum encoded result of 64 KiB each for up to 15 seconds. Reuse requires the same database handle, database, role, primary start time, timezone and visibility snapshot. Transactions and replicas bypass reuse. A feed deadline, midnight or the dashboard due boundary can end reuse sooner. Even unrelated commits can force fresh selection. Size capacity for cold reads during sustained writes.

Declined, Saved and Given share the bounded page index. Standing covers can outlive their feed and use the later of the priced archive and relisting deadlines. A pending standing deal has no archive boundary. The dashboard Given preview and full cover history keep their existing readers. A separate per-loop limit of 128 query hints applies for at most 15 seconds each with a 64 KiB combined SQL, arguments and encoded display facts size check. The session query can fetch fresh card rows on a matching snapshot. Writes can force another selection. At most one opted-in read reset overlaps other work per loop. Count the reset in database traffic even when it completes after the HTTP response.

## Interpreting market worker warnings (#1667)

Count outbound attempts separately from dealer searches. Each redirect uses another slot in the hourly request budget, up to three requests for one page. A rejected destination or an exhausted redirect limit ends that read without another request. Logging leaves the two concurrent requests per site and the shared limit of 600 requests an hour unchanged.

A `market_http` warning with zero pause seconds can indicate a challenge or failed redirect. Only 403, 429 and 503 request a site pause. Check the shared pause state before attributing a fall in throughput to backoff, since the worker logs the intended delay before writing it. A `market_transport` warning records a transport error and does not request a pause.

## Advert pages behind searches (#1529)

Advert pages share the site's two slots and the 600 requests an hour with searches, and always come second. A single process reads one advert at a time. The shared worker opens the adverts' own waiting list (`adverts-ready`) only when no search is waiting, with at most 100 adverts waiting. Past 300 requests in the hour no advert page is read, so at least 300 stay for searches. One person can start 100 fresh advert reads in 10 minutes and one dealership 200. An answer serves every dealer for 24 hours: about 2 KB each, with at most 1,000 held by a single process. Cards ask for adverts as the dealer scrolls (#1540), so 100 is about two long lists read to the end, and 300 in the hour is about six for all dealers together. When a limit is reached the card says its details couldn't be loaded, and the listings and their figures are unaffected.

## Photos for the rows on screen (#1444)

A list's size no longer grows with its photos. A row is about 1 KB and a small photo about 39 KB, so a page of 50 rows used to carry up to 2 MB whether or not the dealer scrolled. It now carries the rows, and each screenful of photos is one request for 12 cars at most. Photos already in the app's memory are not asked for again (200 at most). A phone build asks for those within half a screen of what is showing, however long the list is. This matters most for a dealer with thousands of cars, whose pages are always full. The figures are in the [performance document](../architecture/performance-architecture.md#photos-for-the-rows-on-screen-1444).

## The car's own province (#1558)

Give cover's list was measured on a local database with 3,000 open cars from 120 dealerships, one car in five with its own province, before and after the change. Each figure is the median of 20 requests in two separate runs, on an otherwise idle computer.

| Request | Before | After |
| --- | --- | --- |
| First page, no filter | 21 to 22 ms, 19,562 bytes | 22 ms, 19,562 bytes |
| First page, one province | 22 ms, 19,564 bytes | 21 ms, 19,524 bytes |

The filtered pages list different cars, because some now have their own province. The hosted database is further away, so requests take longer there.

## Thousands of cars and hundreds of dealers (#1444)

Measured on 24 December 2026, on one PC that ran the API, PostgreSQL 18 and the load together. The data was made up: 10,000 cars of about 76 KB, 300 dealerships, and one dealership with 971 cars. Every trip to the database had 9 ms added, as between Amsterdam and Frankfurt. The times leave out the network between a dealer and the server, about 0.2 seconds a call from South Africa. They compare builds and don't predict hosted times.

**Many dealers at once.** One API process with ten database connections. Each dealer opens a screen, waits two to six seconds and opens another.

| Dealers | Measure | Before | After |
| --- | --- | --- | --- |
| 100 | Half the answers within | 135 ms | 75 ms |
| 100 | 95% within | 565 ms | 239 ms |
| 200 | Half the answers within | 3,071 ms | 757 ms |
| 200 | 95% within | not recorded | 2,636 ms |

At 200 dealers the single API process looks like the limit on this PC: it keeps one and a half processor cores busy. More dealers than that need a second worker or instance, not more indexes. See [Startup and process layout](#startup-and-process-layout).

**Everyone on Give cover while a car changes each second.** With 100 dealers, over four runs, half the reloads took 208 to 233 ms or less and 95% took 347 to 803 ms or less. Half the lists were up to date about half a second after the change.

**Single reads, at 10,000 cars.** Milliseconds, before and after:

| Read | Before | After | Grows with |
| --- | --- | --- | --- |
| Ownership panel | 2,465 | 48 | Reports waiting or completed today; a small check for each completed report |
| Security overview | 310 | 45 | Findings in the period |
| Covers in 30 days | 252 | 59 | The dealership's cars |
| Deal outcomes, figures | 153 | 40 | The dealership's cars |
| Valuations for a dealer group | 336 | 127 | The group's cars |
| Trading desk, receiving | 348 | 121 | The dealership's cars; cards read a page at a time |
| Trading desk, giving | 582 | 250 | Open cars |
| Admin month totals | 232 | 97 | This month's records |
| Admin queue | 352 | 246 | All cars, slowly |
| Admin queue counts | 244 | 199 | All cars, slowly |
| Start-up check for ownership reports | 15,400 | 1 | Completed ownership reports |

Over the 168 reads and writes timed both ways, the total went from 15.9 to 11.3 seconds. Giving a cover went from 176 to 217 ms, because the owner's alert is now stored together with the cover and can't be lost.

**Not solved here.** The admin queue and its counts still pass over a small copy of every car. The admin lists of dealers and users send everyone at once: 683 KB unpacked and 35 KB sent for 600 users. The lists that still stop at a fixed number are in issue #1524.

**To repeat it.** From `backend`, against a local database: `python scripts/bench_routes.py --cars 10000 --dealerships 300 --keep big --out after.json --compare before.json`.

### The first page of the feed with switched-off dealerships left out (#1499)

[The page query](../../backend/core/cover_browse.py) now reads each dealership's switch in the pass that already read its province, and compares a swipe's time with the cover's. It is still one statement. Measured on 23 December 2026 on one machine shared with other work, with 1,000 cars in the feed, 1,000 older cars, 300 dealerships and 4,300 covers, the median of repeated reads:

| First page | Time before | Time after | Buffers before | Buffers after | Bytes |
| --- | --- | --- | --- | --- | --- |
| Waiting | 43.5 ms | 42 to 48 ms | 50,650 | 51,700 to 53,700 | 2,703, unchanged |
| Declined | 44.6 ms | 44 to 48 ms | 39,160 | 41,700 | 2,705, unchanged |
| Given | 36.0 ms | 34 to 45 ms | 33,921 | 34,300 | 2,595, unchanged |

The differences in time are within the spread between runs. Part of the extra buffers comes from the 30 cars that a spent swipe used to hide: the Waiting total went from 471 to 501 on the same data. Taking a dealership's cars out needs no write to the cars.

## Dealer-initiated Cars.co.za searches (#1677)

When the worker refuses a start for lack of daily budget, Redis selects one worker to log it and expires that marker with the SAST day. The queue carries a dedicated limit outcome back to the authenticated caller. Pending paid jobs cannot be hidden by stale snapshots on either initial reads or polls. Automatic readers retain the existing saved-answer behaviour.

The [queue](../../backend/services/market_queue.py) admits billable work only for an opened results sheet. Cards can join an existing lease or read a saved result through the polling path. The worker checks the intent marker before fetching, so a queued automatic job from a prior release fails closed. Drain previous workers before changing source. The scheduler excludes this site's saved criteria before applying the page limit. The [snapshot reader](../../backend/services/market_snapshots.py) passes the same intent to a refresh on an eligible miss. All workers share ten reservations per SAST day in AWS development. Polls and free dataset reads cannot reserve another paid start.

## Rollback

Pause marketplace reads and new delivery intake where necessary, drain workers and respect outstanding leases. Preserve committed outbox rows. Remove replicas before reverting API roles. Restore embedded delivery on one owner and confirm backlog falls. Keep shared counters until limits and cooldowns have elapsed. If shared state was lost, keep outbound reads paused for the longest remaining restriction, including provider cooldowns. Only then disable the queue, clear the shared settings together and return to one process. Redeploy the preceding client and API together if paged browsing needs to be reverted. Verify readiness, authorisation, list refresh, audit writes and notification progress.
