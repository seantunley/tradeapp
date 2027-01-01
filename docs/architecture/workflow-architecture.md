# Application workflows and business lifecycle

## Development hosting on 31 December 2026

The production website and the dealer development app have separate origins. Website Sign in and Request access now point to the development login and onboarding routes. The former Worker sends safe navigation to that same site and refuses writes. Recovery requires an operator and a single writable application. The public AVA trial retains its own allowance.

[Current architecture, verification and recovery](../modules/aws-development.md) · [#1653](https://github.com/seantunley/tradeapp/issues/1653)

## Earlier reference and implementation details

> **Historical baseline — 9 December 2026; not yet re-verified against current main (12 December 2026).** Do not treat this reference as a current deployment or business-rule certification. Reconciliation is tracked in [#909](https://github.com/seantunley/tradeapp/issues/909).

**Living reference — v3.0 | 2026-12-09**  
**Inspected baseline:** [main @ 7f4dd8cc](https://github.com/seantunley/tradeapp/tree/7f4dd8cc5cb00583186e71567c43f6e9a03ce164). Code and repository evidence only; no live configuration or test certification. Proposed controls are explicitly identified. See [maintenance index](technical-reference.md).

## Cover delivery between sessions (#1437)

```mermaid
sequenceDiagram
    participant Agent
    participant API
    participant Changes
    participant Owner
    Agent->>API: Place or revise a cover
    API->>API: Commit and release the database connection
    API->>Changes: Update scoped versions and notify listeners
    Changes-->>Owner: Send authenticated version snapshot
    Owner->>API: Read current covers if dealership version changed
    API-->>Owner: Return permitted offers and counts
```

[Cover writes](../../backend/routes/cover.py) notify the owner after commit. A rollback sends no signal. The [watcher](../../mobile/src/redesign/useChangeWatch.ts) compares the new version with the version captured before the displayed read. An interrupted connection recovers from a fresh snapshot.

## Received covers on a live valuation (#1431–1435)

For a vehicle still open for a decision, My Valuations counts open offers and sorts by the same count. A declined or cancelled offer can remain in history without raising the current price. Once the dealer records an outcome, the count includes past offers. The highest historical figure excludes cancelled and declined prices. See [vehicle page sorting](../../backend/core/vehicle_page.py) and [the owner view](../../mobile/src/redesign/vehicle/useVehicleScreen.ts).

On a phone, a pending or failed first read has a separate state from an empty result. Returning to the detail rechecks the covers. History resets its offset-based list of given covers when the version changes so it cannot append older pages to an incompatible result. Cancelled offers carry the vehicle change label.

## From inspection to workshop invoice (#1414)

Smart pricing prioritises reliable recent invoice history, eligible provincial comparisons, dealership rates and verified quotes ahead of market evidence. Changed findings can trigger background research for missing costs. Dealership only skips shared pricing and external searches. Accept or override individual costs. Once a deal completes, managers can record invoices. Future estimates reflect actual spend without rewriting the offer or original estimate. See [recon estimates](../modules/recon-estimates.md).

## 1. Participants and vehicle lifecycle

```mermaid
flowchart TD
  D[Dealer] --> I[Scan or manual vehicle intake]
  I --> Q[Draft and condition evidence]
  Q --> S[Submit with idempotency key]
  S --> V[Valuation or no available value]
  V --> F[Eligible cover feed]
  C[Cover agent] --> F
  F --> O[Offer or decline]
  O --> T[Dealer records outcome]
  T -->|Acquired| K[Transfer to stock]
  K --> Z[Mark sold]
  T --> H[History]
  S --> R[Supplier reports and market comparisons]
  S --> N[Audit and notifications]
```

A cover is an offer, not a completed acquisition. Admin and group management act within their permitted scope. Access requests and invitations precede authorized dealership use; account status and scope are resolved on sign-in and API calls. Regional-manager work is not assumed merged.

### Closing a trade into stock (#1385)

Choosing the stock option keeps the agreed-price input and saves the existing stock buyer kind. Both layouts show the price in the confirmation action once entered. Selecting an open cover instead still shows the buyer's name and rechecks that cover before saving. Viewing the vehicle timeline or a comparison without offers does not change the outcome.

## 2. Submission sequence

```mermaid
sequenceDiagram
  participant U as Dealer
  participant A as API
  participant V as Valuation adapter
  participant M as Media adapter
  participant D as Docstore
  U->>A: Save draft or submit vehicle
  A->>A: Validate identity, condition and scope
  A->>D: Check idempotency
  A->>V: Resolve valuation
  A->>M: Prepare media
  A->>D: Guard dealership and insert submission
  A->>M: Claim uploads and store new media under the sweep lock
  A->>D: Commit manifest, submission and related events
  A-->>U: Authoritative submission result
```

POST /submissions requires dealer role; an idempotency key protects repeated submit attempts, and a repeat returns the stored car without its supplier report (#1510). Inspected vehicles require valid condition ratings and service history; unseen/manual-entry cases have separate rules. Catalogue selection requires verified reference data and offers the last 20 model years (#1019); an older car is typed in. Source code describes immediate TransUnion trade value or none, rather than deliberately leaving submissions pending. The frontend must not treat a network timeout as definite failure or success.

### Submission timings (#923)

For a successful new save, [create_submission](../../backend/routes/submissions.py) records elapsed time for valuation, media preparation and the guarded write. The write includes sweep wait, sweep hold through commit and the time spent storing blobs. These intervals overlap. Separate catalogue and manual cases using the manual flag, upload count, panel and recon flags, and count and size of prepared blobs. These sizes exclude encryption overhead and previously uploaded media. [Photo uploads](../../backend/core/photo_store.py) record processing, lock and storage intervals separately at debug level. Neither record includes identifiers, media contents, valuation figures or supplier responses.

## 3. States, time and exceptions

```mermaid
flowchart LR
  P[Pending or incoming] --> D[Priced or declined]
  D -->|After archive window| A[Archived]
  P --> R[Retracted for resubmit]
  D --> R
  R --> N[New submission version]
  D --> O[Deal outcome recorded]
```

The diagram is conceptual: bucket and outcome are distinct fields, not one state machine. core.deals computes incoming, priced, archived and retracted buckets. Code defaults: cover-feed eligibility 14 days from submission, or the 1 to 30 the dealer chose (#1063); archive window 30 days from creation for priced/declined records. Closed, retracted or resubmitting cars cannot take new covers. Invalid dates fail closed for new covers. Lock and re-read eligibility before committing offers; preserve prior version history on resubmit.

An idle sign-out during a valuation sends nothing to the server and creates no record (#714). The form returns when the same
person signs in again in that tab. The quick "has anything changed" answer (core/live_changes.py) is given only to a
sign-in the server has seen live, so an ended one gets no updates.

The web [session keeper](../../mobile/src/features/session/SessionKeeper.tsx) now applies the same idle warning and active
renewal to cookie sessions. An in-flight valuation save still defers the local idle cutoff. Signing out removes the
selected reference immediately, so a late renewal cannot restart the workflow. Reads returning 401 after sign-out stay
quiet. Expiry of a current session still explains the return to sign-in. Verify this with two tabs, including a sign-in
to another account before the old request completes.

| Action | Source | Integrity concern |
| --- | --- | --- |
| Save/delete draft | routes/drafts.py | Owner/context, media lifetime |
| Submit/resubmit | routes/submissions.py | Duplicate request, reference, version |
| Place/decline cover | routes/cover.py | Agent visibility, eligibility, unique offer |
| Record deal | routes/submission_edits.py | Outcome, permissions, audit |
| Transfer/return stock | routes/stock.py | One stock item per submission |
| Mark sold | routes/stock.py | Sale amount and inventory history |
| Admin delete | routes/admin_submissions.py | Authority, trash and audit. An admin can no longer decline to price a car ("Cannot Offer", #1614); cars declined earlier keep the status and read as Check valuation |

Supplier reports and notification delivery are separate workflows; failure must remain visible. Check duplicate submit, competing covers, expired/retracted records, closed outcomes, group switching, retries and failed supplier responses.

Sources: [submissions](../../backend/routes/submissions.py), [deals](../../backend/core/deals.py), [cover](../../backend/routes/cover.py), [stock](../../backend/routes/stock.py), [drafts](../../backend/routes/drafts.py). Update on state, actor, expiry, eligibility or event changes.


## 5. Detailed route and persistence map
Paths relative to /api; each route must apply its own authorization.
| Action | Endpoint | Persistence / invariant |
| --- | --- | --- |
| Access application | POST /access-requests | access_requests and outbox; not automatic login |
| Admin creates dealer | POST /admin/dealerships | dealerships |
| Admin invites user | POST /admin/dealerships/{id}/users | users, role and home |
| Legacy dealer's first dealership | start-up, or a dealer request with no home | dealerships, users; bound ID numbers re-sealed in the linking write, matched on their ciphertext (#363) |
| Group membership | PUT /admin/users/{id}/dealer-group | users, live group scope |
| Dealer permissions | PATCH /admin/users/{id}/permissions | users; stored flags read FOR UPDATE in the write transaction, so overlapping changes merge (#1085) |
| Draft save | POST /drafts or POST /drafts/checkpoint | submission_drafts, scoped media. A car sent before its first draft was saved is known again when that draft is sent later (#1499) |
| Stage photo | POST /photo-uploads | photo_uploads, blob claim |
| Submit | POST /submissions | submissions, media; unique idempotency |
| Resubmit | POST /submissions/{id}/resubmit | old/new version, claim and retraction; the same unique idempotency (#1499) |
| Cover feed | GET /cover/submissions | sanitized eligible records, exclude own group |
| Offer | POST /submissions/{id}/covers | unique submission/agent pair |
| Feed decline | POST/DELETE /cover/submissions/{id}/decline | cover_declines |
| Reject offer | POST /submissions/{id}/covers/{cover_id}/decline | offer state |
| Outcome | PATCH /submissions/{id}/deal | deal and cover settlement |
| Transfer | POST /submissions/{id}/transfer-to-stock | stock_items, submission backlink |
| Return | POST /submissions/{id}/untransfer-from-stock | stock and submission |
| Mark sold | POST /stock/{id}/mark-sold | sale fields |
| Admin delete | DELETE /admin/submissions/{id} | trash, related records, audit |

### Interrupted valuation (#1385)

The dealer's wizard writes to [draft checkpoints](../../backend/routes/drafts.py). If the first response is lost, a retry with the same dealer-scoped create key applies the latest form to the original untouched revision. A row edited since creation or moved to trash returns 409. Updates compare the previous save time, and cleanup after submission or reset uses the same revision check. A form whose last answer was lost numbers its saves, so its next save or cleanup is recognised as its own and goes on, also after an automatic sign-out and signing in again (#1499). A late save never replaces a newer one, and an edit from another device still wins. If another device has edited or deleted the row, reopen Saved drafts to see the latest version. The older full-form endpoint remains available to older apps. Deploy server support before the updated clients.

Generated titles follow vehicle details and include a registration or masked VIN suffix where available. An explicit custom label stays fixed. [API tests](../../backend/tests_docstore/test_draft_checkpoint.py) exercise ownership, repeated creates, stale updates and deletes, media reuse, tied page boundaries and labels.

### Dealer worklist and access decisions (#990)

Opening the worklist still requires the owner's vehicles and, for an eligible agent, the giving queue and active covers. The amount batch depends only on the first list. A failed amount read keeps the existing incomplete state. Access denials continue to clear the affected scope. Trading Desk operations independently enforce the current permissions on the server.

## 6. Exact business rules and state boundaries
Four inspected ratings 1–10; service history required; unseen bypasses inspection requirement and clears marked panels. Rounded weighted condition = 30% mechanical + 25% cosmetic + 25% interior + 20% history. Reconditioning total is rounded sum of amount_zar. Panel names unique, state Scratches/Dents/Resprayed/Needs replacing, whole-number paint readings 1–5000 microns. Extras are normalized to known options. Manual entry uses FREETEXT M&M code; catalogue path requires verified catalogue. Registration and manufacture year are distinct.

An unseen car's `unseen` flag is in the covering dealer's view and the shared link's fields ([cover_view](../../backend/core/cover_view.py), #1330), so every screen that draws its condition and recon shows only "Subject to View" (owner, 18 Dec 2026).

TU quote freshness 24 h, future skew 120 s, default TU_LOOKUPS_PER_HOUR 40. Accepted quote must match vehicle/user context; invalid accepted quote 409, not silently no-value. The value is for the variant the dealer picked: when TransUnion matches the VIN to another variant, the car's own M&M code is asked, and a quote for another code is refused (#1591). It is from the newest TransUnion guide that is out: a quote from an older guide is refused too, and the dealer gets the new price first (#1593). The accepted trade can be TransUnion's own estimated figure, when its normal prices are 0; the car then has `tu_values_estimated: true` beside the figures (#1013). Reference counter increments atomically; skip duplicate, TA-prefix; old FB references remain. POST uses unique idempotency key; a retry after unknown response must recover authoritative result, not create a new key. The key is tied to the vehicle's details and dealership (#1499): a car sent after a lost answer is never taken for the car before it. The app then sends it under a new key. The same car with changed details is refused with its reference, and the dealer changes it from My Valuations.

Resubmit (the dealer's Edit, #1117) is allowed on an owned record whose deal is still open (pending or priced, no outcome, not archived), not already retracted, no sold stock, from the dealership that loaded it. Active covers need the dealer's confirmation as in a condition change (#873): under the cover-state lock the record is read again and the covers are bound to a token. The confirmed covers are cancelled (reason "vehicle details changed") in the same transaction that inserts the new version, with one logged event each and one push and email per covering dealer, linking to the new version. First claim under cover-state lock marks old record retracted/in-progress. Subsequent work builds the next -vN reference and the TransUnion value outside any transaction. Then one transaction, under the cover-state lock again, re-checks the claim, dealership, open outcome, exact confirmed covers and unsold stock. It inserts the new version and its media, cancels the covers, removes the stock item and finalises the original, conditional on its own claim. The stock item is the one the car links at that moment, locked; it is trashed only while unsold and linked to this car, and the stock routes take the same locks, so a sale and an edit never both succeed. An error before that commit releases the claim. The same transaction moves the car's bought reports to the new version while the VIN is unchanged, and queues its saved-search scan (#1499). The claim is refused with 423 while a report for the car is being fetched. While a claim is held, deal and offer writes are refused. A claim with no new version older than 15 minutes (a request that died) is released on the next edit.

Cover amount bounds R1,000–R100,000,000; note max 1000, history cap 50; same agent updates existing offer. Feed expiry after the car's own days from submission (`feed_days`, 14 unless chosen), archived priced/declined after 30 days from creation; list window and outcome not one status. Cover state lock serializes offer, outcome and resubmit claim. A closed car's cleared sale leaves its winning cover accepted, so recording the sale again to the same dealer, with another price for instance, changes no cover and sends that dealer nothing more (#1616). No-deal reason vocabulary: Kept it for stock; Sold to a dealer elsewhere; Covers too low; Trade-in fell through; Loaded by mistake (#1616); Other. Buyer kinds cover/outside/stock. Stock unique submission_id; stock number application check is distinct from database uniqueness. Inspect failure between multi-step stock updates; don't assert atomicity if not demonstrated.

```mermaid
sequenceDiagram
 participant D as Dealer
 participant A as API
 participant P as PostgreSQL
 participant V as Valuation supplier
 D->>A: Submit idempotency key and form
 A->>P: Check scope and existing request
 A->>V: Resolve accepted quote
 alt Quote invalid
 A-->>D: 409 reconcile before retry
 else Valid or no accepted quote
 A->>P: Guarded submission write
 A-->>D: Persisted identity and price state
 end
```

### Browsing covers given

Updated on 14 December 2026 for #856. This review covers the paged read and its fallback.

The [agent history route](../../backend/routes/cover.py) pages the signed-in agent's offers before loading cars. Home uses compact activity cards and History uses the full card projection. Missing cars leave gaps in their original pages. Both views preserve the next-page indicator from offers. A matching array of identifiers cannot stand in for a specific car. When this agent has unusual sort values or NULs, the route rechecks lossless records before slicing. That fallback can read a longer history for the affected agent. The ordinary page transfers at most one extra offer and one car per displayed offer.

```mermaid
flowchart TD
  A["Signed-in pricing agent"] --> B{"Legacy values in this agent's history?"}
  B -->|Yes| C["Recheck exact ownership and sort lossless values"]
  B -->|No| D["Read the requested page in index order"]
  C --> E["Select offers and determine whether more follow"]
  D --> E
  E --> F["Load unique matching cars for this page"]
  F --> G["Return allowlisted cards in offer order"]
```

## 7. Operational configuration and tests
| Variable | Function |
| --- | --- |
| TU_LOOKUPS_PER_HOUR | Default 40 paid lookups/user/hour |
| REWARDS_ENABLED | Off default; feature and earnings switch |
| LIVE_LISTINGS_ENABLED / MARKET_LISTINGS_STORE | Supplier reading vs separate storage permission |
| PHOTO_UPLOAD_HOURS / PHOTO_UPLOAD_MAX_MB | Staged media expiry 24 h, max 8 MiB |
| TRASH_RETENTION_DAYS | Default 0, verify actual purge policy |
| APP_ECONOMY_MODE | Alters polling/background schedules, not business eligibility |
| KREDO_SPECS_PATH | Catalogue path override |
| STORED_DOCUMENTS_ENABLED | Versioned reports switch |
Source tests: test_deal_expiry, test_cover_decline, test_give_cover_lists, test_buy_in_lock, test_car_reads, test_tu_catalogue_year, test_paid_lookups, test_rewards_races, test_draft_photos, test_submission-related checks in test_api_core. Test names are evidence of coverage areas, not proof of success. For new state transition document actor, previous state, condition, persistent fields, lock, replay key, event, compensation, and UI retry. Preserve historical state during data migrations.


### Following a write into background work (14 December 2026, #112 and #926)

The API work that persists an action and its audit event is timed under `api`.
Later `job_loop.run_tracked` passes use their own task context, so a seal scan or
log scan can be compared with request traffic over the same interval. These aggregate
readings contain no submission ID and cannot establish which write caused a pass.
Completion of a database call leaves the transaction, after-commit actions, job
deadline and business state transitions under their existing owners.

A pass that is cancelled at shutdown rolls back its open transaction. `job_loop.stop` cancels the loops and waits for them, and cancels again after 5 seconds if one missed the request (#1539).

### Startup before a trading workflow

With `DB_SCHEMA_MODE=runtime`, the application checks its login, the prepared collection list and required unique rules before serving requests. A trading workflow cannot create missing tables on demand. A submitted change and its audit entry still commit together. The later checkpoint update uses a restricted function. The optional comparison contract has no installed storage adapter and adds no remote calls.

## 4. Source-defined submission and valuation state

[services/tu_valuation.py](../../backend/services/tu_valuation.py), [submission_builder.py](../../backend/services/submission_builder.py), [submissions route](../../backend/routes/submissions.py), [core/deals.py](../../backend/core/deals.py) define the current lifecycle. The old admin-priced workflow remains for legacy records; do not interpret current status=priced as proof an administrator priced the vehicle or a non-null valuation exists.

```mermaid
stateDiagram-v2
 [*] --> Draft
 Draft --> QuoteLookup
 QuoteLookup --> QuoteShown: Valid positive trade value
 QuoteLookup --> NoValue: Unavailable or no value
 QuoteShown --> Submitted: Matching quote accepted
 QuoteShown --> QuoteLookup: Invalid quote 409
 NoValue --> Submitted: No quote named
 Submitted --> OpenCover: Priced status immediately
 OpenCover --> OutsideFeed: the car's days in the feed are over
 OutsideFeed --> Archived: 30 days since submission
 OpenCover --> Outcome: Dealer records outcome
 OutsideFeed --> Outcome: Existing active cover accepted
 Submitted --> Retracted: Eligible resubmission
 Retracted --> Submitted: New version record
```

State diagram is conceptual; actual record status, computed bucket, cover eligibility and deal.done are separate dimensions. New submission sets status=priced, priced_at, price=trade or null, price_source=transunion, price_notes=null, price_history entry action transunion/no_valuation. If quote accepted stores tu_quote_id, trade, retail, list price, mm code, result code, fetched_at. quote_problem checks same user, dealership, freshness24h (future skew120s), normalized VIN, mileage, manufacture year when both present, licence-disc plate/register when provided, standard condition G/current guide, finite positive trade. Invalid named quote ->409; no quote accepted explicitly proceeds unvalued rather than silently replacing an accepted value. Pre-submit reuse uses canonical lookup identity and scope, matching manufacture year/condition/guide date, scans up to50 matches, takes freshest valid. Per-process lookup lock serializes identical concurrent attempts; no distributed lock across replicas. Fresh hourly cap40/user by monotonic in-memory timestamps; not durable or global. Paid vendor outcomes may be uncertain on transport failure. Reward only when price not null and module enabled; durable reward:<sub_id> enqueue in submission transaction; ledger idempotent per car.

### List buckets and cover time windows

| Condition | Computed behaviour |
| --- | --- |
| retracted true | retracted; remains history, not active list |
| status not priced/declined | incoming (legacy pending) |
| priced or declined, before archive | priced bucket; declined remains decisioned |
| priced or declined beyond archive | archived |
| Invalid date | treated as not archived, warning once/hour per record |
| open_for_cover | deal_open plus inside the car's `feed_days` window (COVER_FEED_DAYS when none) |
| deal_open | pending/priced, not archived/retracted, no resubmit_in_progress, deal.done unset/null |

ARCHIVE_AFTER_DAYS=30, COVER_FEED_DAYS=14, MAX_FEED_DAYS=30 constants; archive anchor created_at then submitted_at then legacy priced_at/declined_at. Date parsed ISO, naive UTC; bad date or overflow not silently hidden. Feed uses the submission date unless a confirmed cancellation restarts the window at `cover_relisted_at`. Archiving waits until the end of the fresh window if later. Cover already given has no expiry timer; an active cover can still be chosen after car leaves feed if deal remains open. list_until stored derived field with `r3.<archive days>.<default feed days>` rule and digest of status/retracted/created_at/submitted_at/priced_at/declined_at/cover_relisted_at/feed_days. Unknown/stale derived value falls back to actual date rule, avoiding false hiding across old/new deploy; backfill200 rows per pass. See performance reference. Resubmit eligible: owner, deal still open (#1117), reference -vN family; not overwrite original. Original withdrawn/retracted and new record linked; verify exact lock/transaction rules before changing.

### Admin queue states (#1126)

The admin queue (`GET /api/admin/submissions?state=`) gives each car one state, from the dealer app's model and the rules above; a car withdrawn for an edit has none.

| State | A car is in it when |
| --- | --- |
| `archived` | `compute_bucket` is archived |
| `done` / `nodeal` | not archived, and `deal.done` is true / false |
| `live` | not archived, no outcome, and `open_for_cover` (inside its days in the live feed) |
| `no_outcome` | not archived, no outcome, and not `open_for_cover` (out of the feed, declined, or being re-submitted) |
| `attention` | overlaps `live` and `no_outcome`: not archived, no outcome recorded, and no TransUnion trade value or declined ("Check valuation"); a finished car never needs attention |

The counts carry `attention_reasons` beside `state_counts`: `no_value` (no current TransUnion trade value) and `check` (declined), from the same snapshot; a car can count in both. Each row's `tu_trade_current` is null when that rule finds a newer answer without a price over the stored trade value. The cockpit uses them for the Overview's "Needs your attention" rows and its queue tabs, and no screen speaks of waiting for a price.

Done and no-deal cars leave those states once they archive (30 days), so the five states split the queue with no overlap, and `attention` is counted on top. Covers have no timer, so a `no_outcome` car keeps its covers.

### Last cover activity on the owner's list

Get cover on a computer shows what last happened to each of the dealer's open cars. [deals.py](../../backend/core/deals.py) `_cover_activity` describes only the latest cover event:

| Latest cover | `last_cover_activity` | Shown as |
| --- | --- | --- |
| None | null | Awaiting cover |
| Active, never changed, the only cover on the car | first | First cover |
| Active, never changed, other covers exist | new | New cover |
| Active, its stored `last_price_change` has the time of the latest update and the current price | raised or lowered | Price raised or Price lowered |
| Declined by the owner | declined | Cover declined, with the time of the decline |
| Renewed at the same price, closed, or no usable stored price change (older covers) | updated | Cover updated |

A renewal never repeats an earlier price change, and a cover without a usable stored change never claims a direction. A decline has its own time, `declined_at`, and that time decides whether it is the latest event; giving a new price removes it. The label adds two small fields, `last_price_change` and `declined_at`, to the covers the list already reads. It makes no extra query and does not read the cover history. It is built only when the list is asked for it; see [API](api-architecture.md). Test: [test_cover_activity.py](../../backend/tests_docstore/test_cover_activity.py).

## 5. Historical cover, negotiation and deal outcome invariants

### Opening dealer lists (#914)

The [Home dashboard](../../mobile/src/redesign/home/DealerDashboard.tsx) distinguishes exact
numbers from the records available to inspect. Short previews link to My Valuations or Give
Cover. The server checks membership again when loading preview cards. A changed membership
invalidates the exact counts for that read. The dashboard records its read time in SAST and
retains the existing sign-in and acting dealership boundaries during refresh.

[Worklist selection](../../backend/core/dealer_worklist.py) counts the newest eligible window by outcome. A true deal status means Deal Done and false means No Deal Done. All other values mean In Progress. A declined valuation still in progress also appears under Check valuation. This extra count overlaps In Progress. The count of all vehicles excludes retracted cars. Only the selected page goes through image projection and cover enrichment.

My Valuations initially requests 1,001 small candidate rows to detect the 1,000-car cap. When legacy rows fail the date or retraction checks, the read widens until the cap can be decided. History uses the indexed creation time order and preserves insertion order on ties. [Regression coverage](../../backend/tests_docstore/test_my_submissions_cap.py) exercises both cases.

The [admin cockpit](../../backend/routes/admin_submissions.py) reads only the counts on the Overview and every other view, and the selected queue state, 40 rows at a time, on the submissions screen (#1126). A search reads its state whole, without photos, and each row asks for its photo when it comes on screen (#1459). Its CSV export reads the matching state without photos. The [dealer History export](../../mobile/src/redesign/history/useHistory.ts) keeps the cap warning and includes matches beyond loaded pages. [Synthetic tests](../../backend/tests_docstore/test_dealer_worklist.py) measure list packing and compression separately from database and network time.

```mermaid
flowchart TD
  A["Select scoped dates and outcomes"] --> B["Count chips across the capped window"]
  B --> C["Choose a status and up to 40 IDs"]
  C --> D["Reapply scope and load display fields"]
  D --> E{"More matches?"}
  E -->|Yes| F["Continue on scroll or request"]
  F --> A
  E -->|No| G["Show the complete filtered window"]
```

Home makes the dashboard and worklist available while the bounded received-cover batch and monthly activity finish. A partial view never qualifies for reuse. The monthly count and Recent activity use compact offer pages with the same ordering and continuation rules as full History. The client deduplicates by cover ID and reads at most five pages. Recent activity can join the worklist's vehicle read while it is in flight.

My Valuations and [Trading desk Receiving](../../backend/routes/trading_desk.py) select the current dealer's vehicles on every request. Receiving passes those rows through [the existing bounded worker pool](../../backend/core/cover_view.py) for image checks and metadata removal. Both routes then [compare the final image](../../backend/core/list_thumbnails.py) with keys offered by the client. Search, counts, filters, cursor progression and cover facts use the fresh rows. Image reuse reduces repeat transfer while the database still reads the list projection. [Route checks](../../backend/tests_docstore/test_trading_desk.py) include permission boundaries, edited mileage and photo removal.

On a computer the desk is a board with one row for each car (#1544). A dealer reads their own cars' covers against trade there, and opens the car to act on them. The board records nothing: a cover is given on the car's own Give cover page, and an outcome on the dealer's own vehicle page. It never picks a buyer or a price.

The menu learns which sides of the Trading desk a dealer may open from the session answer (#1444), decided by the same `desk_access` as `GET /api/trading-desk/access`. The app asks that route again when it comes back to the front, and every Trading desk request still checks access.

```mermaid
flowchart TD
  A["Read scoped rows and current facts"] --> B{"Receiving page?"}
  B -->|Yes| C["Clean images in bounded workers"]
  B -->|No| D["Compare eligible image keys"]
  C --> D
  D -->|Match| E["Return the key with a null image"]
  D -->|Other| F["Keep the current image or its absence"]
  E --> G["Restore confirmed images in the current session"]
  F --> H["Display current rows"]
  G --> H
```

Give cover still records a visit on focus and foreground. The first watch notification skips a repeated download only if Waiting, Given and Declined started at the same matching version. A poll during the load waits for its result. A changed version, incomplete baseline or explicit Retry reads again without recording a second visit. A dealer who has loaded more than the first 40 cars keeps them all through that read, with the open car and typed amount (#1499). Cards for hidden and already-covered vehicles are filtered before image processing. See `mobile/__tests__/redesignGiveRefresh.test.tsx` and `backend/tests_docstore/test_live_changes.py`.

[cover.py](../../backend/routes/cover.py), [submission_edits.py](../../backend/routes/submission_edits.py). One cover per agent user/car (unique index). Pricing agent cannot cover any own/group dealership. Feed eligibility checked before and under same cover_state_lock as deal outcome and decline; write_guard rechecks dealer reach. Cover amount strict integer R1,000–R100,000,000, note max1000, history cap50. Existing cover active can change/renew; accepted/closed refused 409; same price version may still change terms. Owner acceptance specifies expected_price_zar and expected_version (updated_at or created_at), compare current cover on same vehicle, active and not withdrawn; reject stale price/version409, not just price. Legacy null status treated active. Do not use cover agent identity to infer dealer financial rights.

```mermaid
sequenceDiagram
 participant D as Dealer manager
 participant C as Cover route
 participant L as Dealership and cover locks
 participant S as Submission and cover records
 participant O as Outbox
 D->>C: Outcome or offer mutation
 C->>L: Validate and acquire applicable locks
 L->>S: Re-read current car and cover
 S-->>C: Status, expected price and version
 alt Valid accepted cover
   C->>S: Save outcome, accept winner and close other open covers
   C->>O: Queue winner notification
 else Conflict
   C-->>D: 409 reload and choose again
 end
```

PATCH /submissions/{sub_id}/deal: dealer owner/manager only (not admin edits), Stage0 dealer_offer_zar separate from purchase; history appends genuine changes {price_zar,at,by_user_id,by_name}; dealer_offer_at latest change. Stage1 done true/false/null, purchase_price_zar; purchased_at is set when the deal is recorded (#1499: a correction keeps it, and undoing the deal clears it, as with sold_at). Manual override clears auto-expired flag; done not true clears sold/recon/sale/buyer; buy-in retained but recorded done-deal buy-in locked against change under rule. Stage2 sold true/false/null, recon_cost_zar and sale_price_zar; validate requirements and status. buyer.kind cover/outside/stock, cover_id only for cover; no_deal_reason enum Kept it for stock, Sold to a dealer elsewhere, Covers too low, Trade-in fell through, Loaded by mistake, Other. A car loaded by mistake closes as any other no deal and stays in the lists, but `COUNTED` and `counted_sql` in core/deals.py leave it out of the deal outcomes figures, the regional report, the weekly summary and the dealer rating (#1616). Buyer retained only for done true; reason only done false. _settle_covers: chosen cover accepted and other open closed, push only winner; other outcome closes open/accepted; cleared outcome reopens eligible covers only if deal_open. On an archived car they stay closed, but a sale to one that its outcome closed or accepted can still be recorded, at the price and version the dealer saw; never to a declined or expired cover, or one of a removed account (#1616). The response is {ok, deal} with no profit block, and a car carries no deal_profit (#833). No financial ledger equivalence.

### Recovering a deleted record (14 December 2026, #364)

The administrator restore operation validates every protected record in a bundle before the first insert. A legacy identity or bank value is sealed on the way back. A verified report retains its relationship to the vehicle. If validation fails the operator sees a conflict, the original entry stays recoverable and no partial vehicle or related record appears in the live workflow. Resolve the reader configuration or conflicting data before retrying. See [data governance](data-governance.md) for the recovery boundary.

## 6. Stock silo and recovery boundaries

[stock.py](../../backend/routes/stock.py): dedicated stock_items, not a live view of submissions. Transfer manager on owner dealership or admin, source priced_at present or committed dealer offer positive, no existing stock_item_id, normalized uppercase stock number unique per dealership. Snapshot year/make/model/derivative/mm code/mileage/VIN/colour/condition/my offer; source photos remain in submission. Required additional stock number and target sell price. Stock edits do not rewrite valuation. source link stock_item_id, stock_number, transferred_to_stock_at/by. Sale sets sold, sold_at, sale_price_zar, recon_cost_zar, buyer_name/notes, days_to_sell computed from entered sale date not today, updated_at. Active list excludes sold; age buckets 0–30/31–60/61–90/90+/unknown, capital/expected profit rollups only where applicable. Export scoped and spreadsheet-formula prefix escaped. Untransfer refuses sold, moves stock record to trash then unsets source link, emits stock.returned. Since #1117's review, transfer, untransfer, mark-sold and stock edit each run in one transaction holding the dealership write lock and then the car's cover-state lock (`_car_stock_lock`), the order an edit of the car takes them. Under the locks they re-read the car and the locked stock row, refuse a car being saved as a new version or already replaced (409), and write conditionally: transfer links only an unlinked car, untransfer trashes only an unsold row and unlinks only the same link, a sale updates only an unsold row and fails on zero matches, an edit of the stock row reports a trashed row as gone. The edit of the car trashes only the unsold row its car links now (never one read before the wait) and stops unless exactly that row went. The business events are emitted after the commit. Restoring a trashed stock row and retrying after a crash are not reconciled automatically. A restored trash stock item may need source-link reconciliation; not assumed automatic.

```mermaid
flowchart LR
 S[Submission] -->|Eligible transfer| T[Stock snapshot]
 T -->|Stock edits| T
 T -->|Mark sold| X[Sold stock record]
 T -->|Unsold untransfer| R[Trash entry]
 R -.->|Reviewed restore| T
 R -->|Source link unset separately| S
```

Regression: stale quote, no quote, duplicate submit key across scope, retraction race, old list_until rule, end-of-window dates, stale cover same-price terms, concurrent cover and deal, accepted cover closure/notification, manager-only mutations, stock uniqueness, sale/untransfer race, trash restore links, projection of buyer/recon/private fields. Named events and their guarantees in [audit](audit-and-logging.md), API errors in [API](api-architecture.md). No new tests executed.

## Current dealer trading contracts (#909)

Checked against [main at `6256543a`](https://github.com/seantunley/tradeapp/commit/6256543a) on 16 December 2026. This section supersedes the older dealer flow above for the redesigned app. The checkout does not establish which build or feature switches a hosted environment runs.

### My Offer and the outcome

The [dealer outcome editor](../../mobile/src/redesign/vehicle/model.ts) submits a done sale with the agreed sale amount and a buyer. The buyer can be an identified cover, a dealer outside TradeAPP, or stock. The chosen cover carries the price and version shown on the screen. No buyer is chosen for the dealer: the covers page also opens with nobody picked, even from a link to one cover, and Accept waits for a pick (#1499). Selecting No deal sends the reason. The [deal route](../../backend/routes/submission_edits.py) checks manager and dealership access, rereads under the shared cover-state lock, and commits the outcome and resulting cover changes together. A stale winning cover or a car being saved as a new version is refused. My Offer is a distinct saved amount with change history.

The redesigned editor omits purchase price. The deal API still accepts and keeps historical purchase and sale fields (a recorded buy-in stays locked once the deal is done), but nothing computes or shows a profit. [#833](https://github.com/seantunley/tradeapp/issues/833) removed the profit figures, the profit analysis PDF route and its stored-document kind. The deal outcome counts have no profit total, and the Deal outcomes report shows My Offer for each car (#1609, in review). Existing `purchase_price_zar` values and stored profit PDF rows are left in place, unread.

### Vehicle and price changes

Rechecking and cancelling covers when a condition or vehicle version changes is transactional. [The confirmation helper](../../backend/core/condition_covers.py) compares the current open cover set with the confirmation received from the editor under the car lock. A stale confirmation returns 409 so the dealer can review again. A confirmed change cancels the affected covers, queues notices and records the vehicle and cover changes. Creating a replacement vehicle in [the submission route](../../backend/routes/submissions.py) retires the old record and copies only the allowed context into the new version. The old covers remain on the old record for history. Cover price revisions keep their own history, and outcome selection uses the revision the dealer last reviewed.

### Deal log and Trading Desk

The [Deal Log](../../backend/routes/deal_log.py) is an on-demand vehicle read for the owning dealership's managers and in-scope group managers. [Its formatter](../../backend/core/deal_log.py) combines cover history and allowlisted business events into chronological entries. It does not return raw audit documents. The [Trading Desk](../../backend/routes/trading_desk.py) is a separate read worklist protected by its access flag and dealership pilot scope. Receiving pages list scoped vehicles and cover summaries. Giving and deadline pages apply cover-agent permission and exclude the caller's own dealership group. A desk read has no authority to place or amend an offer. The usual vehicle and cover routes still enforce those actions.

## Dedicated module contracts

[Public valuation portal](public-valuation-architecture.md); [Rewards and referral ledger](rewards-architecture.md). See these source-depth references for module-specific configuration, state, APIs, concurrency and acceptance conditions.

## Today's platform activity on Home (#811)

The activity strip shows submissions across the platform and the day's count of covers placed.
The dealer's own worklist and recent activity remain separate. The strip label opens the daily list.
An event with an authorised submission link opens its vehicle. Other events open the list without
revealing a dealer or public lead link. Cars are named by year, make and derivative (#1552).
The feed cannot place or change a cover.

```mermaid
flowchart LR
  Home[Dealer Home] --> Day{Current SAST day?}
  Day -->|No| Refresh[Clear old activity and refresh]
  Day -->|Yes| Strip[Activity strip]
  Strip -->|Label or anonymous event| List[Today on TradeApp]
  Strip -->|Authorised link| Vehicle[Vehicle detail]
  Strip -->|Refresh failed| Retry[Open list to retry]
```

The shared changes check signals new, removed or amended activity independently of dealer lists.
A price revision does not add another cover. A quiet Home never schedules a separate ticker read.

## Home counts and outcomes (#941)

[Dashboard selectors](../../mobile/src/redesign/home/dashboardModel.ts) reuse the scoped
[Home reads](../../mobile/src/redesign/home/useHome.ts). The in-progress counter includes
open cars with and without covers. Available excludes standing covers and expired windows.
New today is the subset created today in SAST, falling back to the submission date.
Cars covered this month counts distinct vehicles with a cover created in the current SAST
month. The final history page may include older records which do not count. When history
fails, the current month's active vehicles are a lower bound with a retry. A plus sign
marks incomplete counts. Active and closed filters require a complete standing list.
Rows missing from an incomplete standing list show status unavailable. Pending and
failed initial loads cannot produce a zero.

Receiving cover counts each in-progress submission once, split by positive or zero open
covers. Giving cover splits available vehicles by the agent's recorded previous view.
The percentage uses the corresponding counter as its denominator. Missing statuses and
truncated lists suppress the percentage and mark counts as minimums. Empty lists show
an empty state. Each deadline list reuses the Worklist window (future through exactly
24 hours), orders vehicles soonest first and displays deadlines in SAST. These vehicles
overlap the status counts. They do not form a third group. In Cover history on the same list, a cover
cancelled because the vehicle changed reads **Cancelled** and **Vehicle changed**, as it does under Covers given (#1499).

```mermaid
flowchart TD
  Scope[Scoped submissions] --> Done{Deal done is true?}
  Done -->|Yes| Month{Outcome in selected SAST month?}
  Done -->|No| Skip[Exclude from total]
  Month -->|No| Skip
  Month -->|Yes| Buyer[Group once by buyer kind]
  Buyer --> Groups[Stock, cover, outside or unclassified]
  Groups --> Total[Ring and searchable outcome lists]
  Total --> Vehicle[Own vehicle detail]
```

Use sold date, then purchase date, then update date as in Home's existing monthly summary.
Deals done defaults to **Last 30 days**, covering today and the previous 29 calendar days
in South Africa. The picker lists **This month** next, followed by five earlier months. An unknown buyer on a
dated, completed deal is shown separately. No-deal reasons never determine these categories.
The queue and covered lists link to cover detail. Neither list changes a price or records
an outcome. See [Home tests](../../mobile/__tests__/redesignHome.test.tsx) for SAST boundaries,
count reconciliation, role checks, navigation and ticker controls.

Collapsing Analytics changes only panel visibility. The [Home analytics read](../../backend/services/home_analytics.py)
includes archived deals for the ring, buyer groups and detail lists. The cumulative chart and
conversion stay on the current calendar month for the rolling view. Selecting a calendar month
aligns those metrics with the ring. Conversion divides completed deals by recorded outcomes in the period. Manual no-deals use the update time. Automatic expiry is excluded.
For non-draft, unretracted valuations created in the period, the average includes zero-cover vehicles.
Each cover counts once when first placed in the period, regardless of later edits or closure.
The median uses only vehicles with a valid first placement. Month to date compares equal elapsed
SAST time in the preceding month, capped at month end. Historical months compare full months.

Below-offer comparisons require a saved positive customer offer and a lower positive top open
cover. Clearing an offer removes the comparison. Waiting starts at submission and requires 24 hours
without any cover, including closed ones. Exclude vehicles at or beyond their feed deadline and those the server has marked unavailable. Today's changes compare consecutive known prices, date
changes at the successor version and ignore same-price renewals. A retained latest change is counted
once even if also present in history. Open a row to inspect its vehicle without changing its outcome.

## Inspecting a vehicle (#965, #1012, #1033)

In Detailing select one or more services. Other requires a description. Each service may have a price, instructions and evidence. Selecting Valet is disabled when the vehicle already has a manual Valet line. Its price is included once. Adding, changing or clearing private detailer instructions is audited and leaves covers intact. Changing the service selection, price or Other description with active covers requires the same confirmation as a changed panel, even when the instructions change too. Cancel keeps the draft. Confirm records the condition update and a cancellation event for each affected cover in the same transaction.

In Tyres & Rims choose either part at a wheel position. Tread depth is optional and independent of the tyre price. In Mechanical choose a system and record symptoms, Requires diagnosis or an explicit all-clear. An untouched system has no finding. In any section Other can accompany a preset and requires a description before completing the inspection. The recon total includes individual parts and manual repairs.

After Photos select the panel, conditions and an optional cost in whole rand. The editor retains existing paint readings until removed and accepts no new paint measurements. A price alone can mark a panel. The next step lists panel costs read-only and takes any other repairs. On submission each priced panel generates one linked repair line. Edits match that line by panel ID to retain its assigned supplier. Removing the cost removes the linked line. Edit & Re-submit restores the panel cost and excludes generated lines from manual inputs. The backend rebuilds the linked lines once.

Start on Exterior, then switch to Interior for seats, door trims, carpets and boot lining. Open Dashboard for cabin controls and the roof lining. Choose damage or set a whole-rand amount before adding evidence. Saved pictures remain available when a finding is cleared. Each interior price generates an Interior / Trim line. A second view of the same part uses the original finding.

### Changing the overall condition (#1037)

The dealer changes it with Edit on a computer, which opens Submit. The saved ratings of the four areas stay when the overall word changes; **Reset all ratings** replaces them with the suggestions for the new word, and each can be changed on its own before the vehicle is sent again. A changed word or area cancels active covers after confirmation, as other condition changes do. The next Trust Report prints the new word and areas.

## Regional invitation storage at startup

The [regional invitation](../../backend/routes/regional_managers.py) writes a dedicated account and password setup token together. [Startup](../../backend/core/startup.py) prepares the token table in advance. The recipient chooses a password using the emailed link and completes MFA during sign-in.

The invitation email goes through the provider chosen in the cockpit ([#1297](https://github.com/seantunley/tradeapp/issues/1297)). While email is off, paused or not set up, the request answers 503 before creating the account. A send that fails after the account exists returns `invitation_sent: false`, and the account stays pending.

## Car names in messages (#1020)

Cover messages, saved-search alerts and reports name a car with [car_name.py](../../backend/core/car_name.py). The stored make, model and derivative stay exactly as the catalogue has them, because lookups need them; only the name shown is shortened. `model_label`, which the listing searches use, is unchanged.

## Condition changes with active covers (#873)

When a changed inspection, service history, extras, panel or recon line is saved, the
[condition route](../../backend/routes/submission_condition.py) asks for confirmation only
if active covers exist. No screen of the app calls that route since its edit buttons went (#1330) and the sheets
behind them were removed (#1499): the dealer edits the vehicle in Submit, which asks the same question (#1117). Cancel keeps the draft. Confirmation cancels each active cover, restarts
the live feed for the car's own number of days and queues dealer notices. The dealer must check the updated vehicle
before covering it again. A photo on its own, a private note edit, a mileage edit or an unchanged save leaves covers intact.
A completed deal and its accepted cover keep their outcome. The original submission date and the
dealer's own purchase offer stay unchanged. See the [deal log](audit-and-logging.md) for the closure trail.
Managers open that log on a computer from the Deal log row at the foot of the car page's Valuation timeline card, which
shows the four steps with their dates and is always in view (#1101, #1530); the phone car page has no Deal log (#1107). Each step is still recorded by the server as it happens, wherever the log is opened from.
The log gives no line of its own to bookkeeping fields that travel with a TransUnion value, such as when it was
fetched, its M&M code and, from #1120, how the car was found (`tu_values_found_by`, and from #1182
`price_found_by` for the set valuation) and, from #1596, why the M&M code was used (`tu_values_vin_match`): the
value's own line covers them.

## Opening photos on repair lines (#609)

For an owning dealership or admin, [the light detail read](../../backend/routes/submissions.py) can return links inside the existing repair lines. Each image loads on demand. The assignment and amount stay on the same line. An edit that changes a line’s binding displaces the old image. Original media still comes from the separate authenticated read during edit and re-submit. Existing apps and covering dealers retain the inline flow.

```mermaid
flowchart TD
  A[Read authorized repair lines] --> B{Eligible client, viewer and storage phase}
  B -->|No| C[Keep existing display values]
  B -->|Yes| D{Matching stored display copy}
  D -->|No| C
  D -->|Yes| E[Return a signed photo link]
  E --> F[Verify access and line binding on image request]
```

## Notification layer (#866, stage 1)

No trading workflow changes its steps or outcomes. Stage 1 added the cockpit's test message. #1130 adds emails beside the existing pushes: a new or re-priced cover to the car's dealer, a decline, a win or a condition cancellation to the covering dealer, and a day-before email when a car leaves the live feed. Each is queued with the change that causes it (or straight after it, where the push is), and sent later by the outbox, so a provider failure never undoes a cover, a decline or an outcome. Deal and report notices still use their current senders. Each workflow moves to the layer one family at a time in stage 4, as [notifications](notifications-architecture.md) section 5 lists.

A message has one attempt count, the outbox's, which its delivery copies (#1038). When the outbox gives up on a message, the delivery closes with it, so no workflow ever waits on a message that will not be sent.

## Submitting with recon photos (#1029)

Each photo on the reconditioning step uploads straight away. On Submit for cover, the app sends references for the uploads that finished. The [submission route](../../backend/routes/submissions.py) claims them together with the car photos inside the write, so one car uses each upload once. A draft still stores its own photos, and opening it uploads them again. The submission timing record counts recon uploads in its upload count.

## The car's own province (#1558)

1. The dealer loads a car. Province starts as the dealership's, and the dealer can pick another for this car.
2. The car goes to the live feed. Other dealers see that province on its card and page, can filter Give cover by it, and get saved-search alerts for it.
3. Editing the car can change it. The new version is matched with saved searches again, as for any edit.

Changing it doesn't alter the dealership's record or its other cars.

## Days in the live feed (#1063)

The dealer chooses how long a car stays in the live feed on the last step of [Submit](../../mobile/src/redesign/submit/Frame.tsx): 7, 14 or 21 days, or another whole number from 1 to 30. 14 is already picked. The server checks the range, because a car archives after 30 days.

```mermaid
flowchart TD
  L[Load a car] --> D{Days chosen}
  D -->|None sent| F[14 days]
  D -->|1 to 30| C[The chosen days]
  F --> S[Stored on the car as feed_days]
  C --> S
  S --> G[In Give cover until the last day]
  G -->|Condition change with covers| G
  G --> O[Off the feed, covers stay open until the outcome]
```

[core/deals.py](../../backend/core/deals.py) works every date out from the car's own days: the feed's end, whether a cover can be given, and the archive date of a relisted car. A condition change that cancels covers restarts the same number of days. Sending a car again may change the number; an app that does not send one keeps the original car's. The choice cannot be changed in any other way. Cars loaded before this have 14 days. Home lists today's price changes on a car for as long as it is in the feed, including one put back in it.

## Title holders beside owners (#1087)

When an ownership report completes, its owners and title holders are stored as one timeline, newest first; rows of the same date keep the report's order. Reports stored before this change are derived again once by the start-up worker (derivation version 5), without ordering anything. A delivery holding only title holders is still waiting for owners: ownership enrichment can resume in a later service window; completed submission reports display available facts immediately. A later delivery that lists no owner is derived by the background worker, which keeps the owners already on record and adds the title holders.

## Sharing a car's valuation details (#1092)

The dealership that loaded a car can share its valuation details with any dealer while the car is in the live feed. Sharing is free.

```mermaid
flowchart TD
  V[Vehicle page, car in the live feed] --> S[Share: WhatsApp, Email or Copy link]
  S --> L[Link, 24 hours or until the car leaves the feed]
  L --> P[Read-only valuation details, no sign-in]
  P --> G{Give cover}
  G -->|Signed in| C[The car's Give cover page]
  G -->|Signed out| I[Sign in, then the car's Give cover page]
  G -->|Not registered| R[Sign up: request access]
```

If the browser won't open WhatsApp after the wait for a new link, the sheet shows the link and asks for a second tap (#1499).

The page never shows ownership details, covers or offers. A cover given after signing in is an ordinary cover: the sharing dealership sees it and can sell to that dealer, as with any other cover.

### Previous and Next on a direct Give cover link (#1385)

The route reads the requested car independently of the navigation queue. The queue returns IDs only, with the same dealership exclusions, open feed window, personal declines and existing cover checks as the standalone list. Cars needing a new price come first. An unavailable queue leaves the requested detail usable. The in-feed phone view keeps its own filtered order.

## Admin looking at one car (#1126)

```mermaid
flowchart TD
  L[Submissions list] --> C[Car page: one detail read]
  C --> T[Summary, Vehicle, Photos, Reports, Covers: from that read]
  C --> D[Documents: read when opened]
  C --> H[History: read when opened]
  C --> E[Earlier valuations card, on request]
  E --> C
```

Staff open a car, see its values by source, and move between tabs without reloading. The TransUnion lookups list says how each lookup asked (by VIN or by M&M code) only where that was recorded; for the car's own valuation it uses the way the car keeps with that value, and otherwise says nothing (#1182, #1184). Documents and History fetch their own data the first time they open and keep it while the car stays open. Closing the earlier-valuations card returns to the same car. Deleting a car and opening the dealer's account are the only actions that leave the page.

## Investigating an Operations job (#1192)

Open Operations → Incidents and select the job. For a current failure, compare its latest error with the affected queue. For a previous server, compare the handover and the replacement’s last successful run. An acknowledgement records who is investigating. It leaves the recovery check active. Once confirmed, the incident moves to resolved history. The operator can inspect the original reason without replaying a billing or notification action.

## Home and Give cover counters (#1196)

Reopening Give Cover within a visit uses the baseline on the user record read during authentication. A missing, malformed, future or expired timestamp requires the locked check. Concurrent clients starting a new visit see the same previous visit. The first candidate’s picture travels with the vehicle lookup. Later candidates still request thumbnails separately.

Home selects the owner’s text fields during the scoped date scan, ordered by creation time and ID (#1302). It widens the scan if legacy rows leave gaps and keeps one eligible row beyond the cap to signal truncation. Cover counts include all offers. The follow-up comparison uses the highest open amount and the dealer’s offer, including the nested deal value. Opening Worklist still requests full vehicle cards and cover activity. The agent’s offers and declines now share one database read before the existing vehicle checks.

For the Home dashboard, `GET /api/cover/submissions?worklist=1&window=40&dashboard=1` and `GET /api/cover/mine?window=40&dashboard=1` return `submissions`, `change_version` and `truncated`. Both require cover access and repeat the ordinary window membership check for the acting dealership. Waiting includes the feed deadline, open cover count and personal view status. With `totals=1` its `available` count is the Give Cover tile, so the tile and the Waiting tab always count the same cars (#1493). Given keeps the agent's own offer. Both preserve plate and VIN search through the existing disclosure rules. The dashboard omits images, price guides, province and report checks. Historical cover activity remains a separate paged read. The existing partial count markers still apply.

[List enrichment](../../backend/routes/cover.py) requests one standing count per visible car with offers. With no standing offers the card receives zero. Legacy offers without a status still count, declined and cancelled offers do not. A row requiring a legacy string recheck uses the previous exact projection. The queue ordering, visit tracking, saved cars and ability to submit an offer remain independent of this count.

## Refreshing Give Cover and moving to the next car (#1237, #1240)

When a refresh is needed, [Give Cover](../../mobile/src/redesign/give/useGiveCover.ts) requests Waiting, Given and Declined together. The API determines the visible cars, visit status and current offers before checking whether the client already holds each thumbnail. A replaced image arrives with its new key. A removed image has no key and stays empty. Changing dealerships clears the image map.

Preparing the next car's identity and thumbnail when idle makes no request and records no view. On Details the list stays on screen until one fresh read resolves. The pager also waits for that vehicle before showing any new photo or controls. A refusal shows an error without a preview. Only the separate Place cover shortcut accepts a local draft on a revisioned card. A changed inspection discards that amount and a matching response is required before review or submission.

### Flat-file upload errors (#369)

`POST /api/admin/vehicle-specs/upload-flatfile` says what failed in its own words and never appends an exception's text: an unreadable file ("Could not read the file. Is it the monthly flat-file (.csv or .xlsx)?"), a bad CSV row, missing columns (named from `MissingColumns.columns` in `scripts/import_kredo_flatfile.py`), or any other conversion failure ("The flat-file couldn't be converted. Nothing was changed."). The detail is logged. Nothing is staged or changed on any of them. Tests: `test_error_text_hidden.py`, `test_catalogue_checksum.py`.

## VIN match warning (#1044)

A dealer is warned when the car picked doesn't match its VIN. The warning can always be skipped, and a car is never refused because of it.

| Checked | From | Warns when | Says nothing when |
| --- | --- | --- | --- |
| Make | The VIN's maker code | The code belongs to another make | The code is unknown, or more than one badge uses it |
| Year | The VIN's year letter: 10th character, 11th for Ford | It is two or more years from the year picked | The maker is not known to write one, such as BMW, Mercedes-Benz, Toyota, Suzuki and Renault |
| Model | The vehicle code in the dealer's own fresh TransUnion lookup of that VIN, for the dealership the car is for (the accepted quote itself, when there is one) | It names another model | No such lookup, a newer lookup found no car, the lookup was asked by a vehicle code (#1120) and records no other vehicle for the VIN (`vin_vehicle`, #1591), its origin is not recorded, or it named no known car. A typed model needs one word in common |

Make and year are compared when the dealer leaves the first step, before the TransUnion lookup is made with a wrong year. The model is compared at Submit, after the lookup. Every mismatch saved is logged, with whether the warning was skipped or never shown (an older app). When the app's last check couldn't answer, the log says so instead: it isn't known whether a warning would have been shown, and the log notes when the dealer had already skipped one for the same car. The check is a diagnostic: a lookup log or catalogue read that fails or takes over 3 seconds gives no model verdict, is logged without the VIN, and the car is saved. A recorded finding is written in the same transaction as the car.

Two years was the owner's choice on 14 December 2026: a car is often built in one year and sold as the next year's model. On the development server's 20 cars, 13 gave a year: 11 were the year picked and 2 were one year off. None would have been warned about.

## Ownership report without its ownership section (#1114)

A car's ownership report whose delivered document has no ownership section at all (`not_included`) gets a 15-minute wait inside a service window (#1449). Its hold is written with the delivery. When the hold is due and the owners are still missing, the system re-orders the report once (`routes/cartrust_reorder.py`), as the dealer who ordered it and free to them, after checking again that the dealer, the car and the VIN are still allowed. The first report stays in place, now waiting on the re-order, and is checked again after 15 minutes in an eligible service window. The report remains available during the check and call. Parts of either order update it like any later delivery. If the owners are still missing, the hold closes and TradeAPP staff get one admin finding and one support email with the car, the VIN and both orders' times and client GUIDs. The same alert follows a re-order that could not be placed, one whose outcome is unknown (never sent again until staff reconcile it with the supplier), and a report that reached the 30-minute limit before its re-order. A check that finds the evidence changed to unreadable or "no record" drops the hold and leaves the report to the 30-minute rule. This is the only time the system orders a report. It starts only from the check job (one pass reads every due open hold, so none is dropped), never from a page, poll or retry. The paid send is one fenced step: the claim, the pinned first order, VIN and dealership, the report still `not_included` with its hold open, the car not retracted, the dealer's authorization read on that locked data, and the hour's quota slot are all checked or taken in one transaction before the supplier is called. Every write that closes or alerts a hold names the exact state, attempt, GUID, phase and due time it read, so a stale reader changes nothing; a soft-deleted car or a draft is never ordered. An acceptance that arrives after recovery has called the outcome unknown is stored on the record with a finding and an email, and never sent again. It happens at most once per report and at most `KREDO_AUTO_REORDER_PER_HOUR` paid sends in a rolling hour across the platform, counted durably when a send is dispatched; when that limit is reached, staff get one alert an hour. A full quota defers an unsent claim to the next eligible service hour. Standalone VIN reports open on delivery, keep their 30-minute duplicate guard and have no automatic reorder. `history_arriving` tracks enrichment; `submission_report_arriving` gates first delivery only.

## Give cover personalisation (#1159)

Setup offers a familiar opening twelve, themed collections and a searchable catalogue. A pass can replace a bubble. Undo restores the previous vote. The agent sees how many loaded Waiting cars match before saving. The make menu on Waiting can change just one make while preserving the other preferences. Reopening setup refreshes available makes. A catalogue change during editing returns the user to the makes step to check the remaining draft.

Waiting applies explicit preferences before its discovery limit. Cars that can take another price after a declined or cancelled cover stay at the top. Inside each group, favourites outrank liked stock, including favourites that conflict with a pass. When enabled, distinct vehicle views and non-cancelled covers within the signed-in agent’s current reach break ties. A cover replaces that vehicle’s view. Open, decline and give-cover eligibility are rechecked independently. Reset removes the saved choices and disables learning on save. Existing operational records remain intact.

See [Give cover preferences and recommendations](../modules/cover-picks.md) for the contract, ordering, test coverage and rollback.

## Regional managers open cars, view only (#1054)

Regional managers can look at a dealership's valuations; the workflow itself does not change. They cannot submit, give or accept a cover, record an outcome or order a report. [submissions.py](../../backend/routes/submissions.py) changed in one place: when a regional manager opens a photo link, the photo is chosen as for a covering agent from another dealership, so the licence disc and the inspection photos stay with the dealership that loaded the car. The same route refuses the link once the car is a draft, a replaced version or deleted. The outcome shown to them is counted as in the regional report: a car closed automatically counts as no outcome yet.

## Stock transfer under the lock (#1137)

Inside `_car_stock_lock` every stock write first checks the user is still a manager. Transfer re-reads the car under the car's lock and checks again that it is valued (`priced_at` or a dealer offer) and that the stock number is free at the dealership. A car whose `stock_item_id` is an explicit null counts as not in stock. An edit checks a changed stock number again under the lock.

## Workflow events commit with their step (#326)

Placing, re-pricing and declining a cover, recording an outcome (and the accepted cover), moving a car into or out of stock, marking it sold, and an admin deleting a submission now each write their named event in the step's own transaction. A step whose event can't be written does not happen.

## List photo and sign-in tab order (#1275, #1276)

Give cover: a car opened from the feed starts on the photo its card shows (#1275). Sign-in: Tab goes Email, Password, then "Forgot password?" (#1276).

## Alert centre and a switch for every push (#449, #1282)

No step or outcome changes. Before its push, an accepted cover ([deal](../../backend/routes/submission_edits.py)), a declined cover, a cover cancelled after a condition change ([condition covers](../../backend/core/condition_covers.py)) and an outside buyer's reply now each check the dealer's own switch (#1282); before, those pushes always went. Every push is also kept in the dealer's alerts ([notify_outbox](../../backend/core/notify_outbox.py), [start-up](../../backend/core/startup.py) carries the old choice over). Details: [notifications](notifications-architecture.md#alert-centre-built-449).

## Building the visible cover list (#1302)

Standing-only reads exclude concluded cars before card preparation. The visible list still follows the original offer sequence. Thumbnail sanitisation overlaps the report and standing-count reads, which run serially with one another. Both branches must succeed. This preserves transaction ordering and prevents an incomplete card from being presented as a confirmed result.

## From Waiting to the first photo (#1312)

Test a fresh visit and a later page. Open a row as soon as its thumbnail appears. The preview should remain visible while the authorised detail and first display photo arrive. Change dealerships or replace the row with the same car ID during loading and verify the earlier handoff disappears. Skip two pictures quickly and deliver the middle picture last. The selected picture and its number must agree. Check a failed image still offers a retry.

## Reading paged worklists (#1304)

First visits mark the Waiting baseline once. Following pages preserve it. New work, previous offers and declines are rechecked before returning each card. A saved item outside the current page can be requested separately. Committed writes publish scoped change signals after releasing the transaction connection. A failed publish cannot undo a dealer action and the minute version boundary forces a refresh.

## Finding older valuations (#1385)

The [dealer selector](../../backend/core/vehicle_page.py) counts records matching the dealership scope, search and timeframe before applying the selected outcome. A declined valuation with no decision still belongs to In Progress and Check valuation. Retracted originals stay out of both lists. A pending vehicle remains in My Valuations regardless of age. Priced and declined vehicles leave that list after their archive deadline, including any relist extension. History retains archived cars. The [route](../../backend/routes/submissions.py) rechecks scope for the selected IDs and resolves legacy registrations using the same rules as My Valuations.

## Saving a draft while files are cleaned up

A draft's new photos are stored before the save takes the photo lock, and the background clean-ups hold that lock only while they delete a batch (#1499). Saving or submitting a car just after a server restart no longer answers "The system is busy" because of a clean-up.

## Lists before their photos (#1459)

On phones My Valuations keeps the filters in place while the first card loads. A short opening list can bring the small photos of one or two cars with it (#1474). Otherwise a dealer sees the cars, their status and their figures first, and the photos follow for the rows on screen. Counts, search, sorting, paging and opening a car do not wait for a photo. If a photo request fails, the row stays usable with an empty frame and the photo is asked for again when the row comes back on screen.

## Read and display performance (#1444)

My Evaluations retains dealer scope on both reads. The first detail page and admin queue snapshot can now each use one statement for string dates and IDs. Later pages still honour offsets. Classification and the lookahead row determine counts and truncation as before.

Direct links start fetching screen code during session resolution. Worklist and cover queries still originate from mounted, scoped screens. No early request submits or changes a cover.

## Phone list navigation (#1444)

My Valuations and History keep their search and page controls inside the scrolling list. Deal Outcomes loads the selected bucket as it is scrolled; its figures and counts cover every car in the report. Selecting a card still opens the vehicle by ID.

## Loading and response times (#1444)

[Home totals](../../backend/services/home_analytics.py) use only authorised vehicle IDs to narrow offer placement and revision scans. Legacy values take the document path. Give Cover batches one dealership’s view markers with card metadata after eligibility checks. A combined dealership view still uses the existing user and dealership filters.

## Give Cover lists (#1444)

[Card assembly](../../backend/routes/cover.py) reads the selected vehicles, own offers and declines, applicable views, seller provinces, report presence and standing counts in one statement for ordinary rows. It rechecks deal state and scope. A saved vehicle can be Waiting, Given or Declined. Each returned vehicle must still qualify for one of these groups. The same visit lock and audited update handle simultaneous opens.

Declined shares Waiting’s live-feed expiry checks. A repeat opening still reads the current agent’s offers and declines before a card is shown. An applicable offer, closed deal, changed scope or expired feed removes the vehicle. A Next preview does not count as a view or authorise a price change.

Waiting starts from the cars that are still open, so it grows with them and not with every car ever loaded (#1444). The sweep that expires deals left without an answer has PostgreSQL pick them out on the light copy ([`_unanswered`](../../backend/core/deals.py)), so cars that already have an answer are no longer sent to the API. Given, Declined and Saved start from the agent's own cars. When a car changes, other dealers' lists reload only if something they can see changed, and with many dealers online their reloads are spread over up to 20 seconds. The dealership that owns the car, and the agent whose cover it is, see it at once.

## Admin steps that ask who you are (#1459)

In the cockpit, adding a person, accepting an application, changing permissions or a sign-in email, resetting a password, making or replacing a partner key and deleting for good ask for a passkey or authenticator code when the last one is over 10 minutes old. Several of these in a row ask once. Cancelling leaves everything as it was, and an open form keeps what was typed. The Security actions on the Operations screen, blocking an address included, now work the same way (#1499); before, they were shown as unavailable. So do its kill switches, stopping a query, thresholds, ownership history hours, and assigning an incident or retiring a server. Acknowledging an incident needs the security operator but no recent check, as before.

## Partners, adverts and the catalogue in the cockpit (#1499)

- **Partner month.** A [partner's usage](../../backend/routes/partner_api.py) is counted over the calendar month in South African time, for the partner and in the cockpit. A vehicle lookup is counted only when the supplier was really asked: the five-minute hold on a repeat after a failed answer is for dealers' orders, and a partner's call never uses it (#1579). A limit of 0 is no limit. Switching a revoked partner on again gives it a new key in the same step, so the revoked key never works again. That asks for a passkey or authenticator code like the steps above.
- **Adverts.** A booked slot is not shown to dealers yet. A cleared advert goes back only into an empty slot.
- **Make catalogue.** A tick changes that make or model only, on top of what is stored. **Hide these** and **Offer these** ask first.
- **Voucher requests.** The alert to administrators opens the requests on a phone too.

## Ownership service hours (#1449)

Vehicle reports can arrive before their ownership section. The initial delivery unlocks the available report. Ownership can appear later from either request. For VIN purchases the same stored service start drives list status, detail, PDF access and duplicate checks. A populated result can release either wait early. See the [service calendar and checks](../modules/ownership-hours.md).

## Picking the Trust Report's reports (#1479)

The owning dealer ticks the reports to include, or uses Run all, and generates the PDF. Reports the car already has are reused; the others are ordered. The PDF waits while one is on its way, and prints only the bought report sections. A later pick adds to them. A report the car has can be switched off for one PDF, which then names it as left out (#1649).

A car's ownership data bought as finance history alone shows a dealer the title holders, never the owners ([dealer view](../../backend/core/cover_view.py)). Bought as the ownership report alone, it shows the owners, never the title holders. The arrival alert names what was bought: "Finance history ready" for finance history alone, otherwise "Ownership history ready". In the first case the car's page still offers the ownership report, and ordering it opens the data already held, with one charge and no new supplier order. See the [reporting reference](reporting-architecture.md#the-trust-reports-picked-reports-1479).

## Helpdesk and trading updates (#1472)

Support agents and managers work from the ticket queue. [Session validation](../../backend/core/auth.py) skips the trading audience cache for these roles. The [change feed](../../backend/routes/changes.py) returns a null version for helpdesk credentials before opening a stream or calculating activity counters. The shared-store branch also checks the live role. This prevents a support session from observing dealership activity through the trading watcher. [Access tests](../../backend/tests_docstore/test_helpdesk_staff.py) check the poll response for both roles.

The ticket's transaction also queues one notice for staff devices (#1562): everyone for a new ticket, the assignee and the managers for a dealer's reply, and only the new assignee when somebody else assigns it. The change and its notice commit together or not at all.

## Daily billing pass after a deploy (#1465)

A deploy between two billing passes sends nothing early: the [sync worker](../../backend/billing/sync.py) waits for the next 15:00 SAST. The operator's view now matches that. The billing job shows the last finished pass and the next planned one instead of an unknown state. A pass that is due, stopped at its limit, or falls on a month's last day still runs at once, and shows as running. **Sync now** is unchanged.

## Editing a car that has reports (#1499)

- **Same VIN.** The bought reports, an ownership report still on its way and the Trust Report's picks move to the new version. So does an answer that was paid for but couldn't be saved. Nothing is ordered or charged again.
- **Another VIN.** The reports are about the old VIN, so they stay with the old version. After saving, the dealer reads which ones didn't move.
- **While a report is being fetched**, which takes seconds and at most a few minutes, the edit is refused and nothing is lost. The dealer saves again a little later.
- **A replaced version** can't order reports.
- **Saved searches.** The new version is matched again. Nobody is alerted twice about the same car.

The rules and their locks are in [report_carry.py](../../backend/core/report_carry.py). See also the [reporting reference](reporting-architecture.md#reports-of-an-edited-car-1499).

The TransUnion value lookups on Home and on the admin phone ask for the year of production. The VIN's year letter is used only when it can mean one year ([vin_match.py](../../backend/core/vin_match.py)). The lookup used to work a year out by a North American rule, so a 2014 Polo was looked up as a 1984 car.

## Ordering an ownership report without a plate (#1459)

An ownership order needs the car's number plate. When the car has none and no readable barcode text, the order reads the stored licence disc photo with the same decoder as the scanner. If the disc shows another car's whole VIN, however it is spaced, the order stops with a request for this car's own disc. The car keeps the plate it had and nothing is ordered. A disc whose VIN can't be read in full gives no verdict, so its plate is used. Reading the photo has a time limit that always holds (#1456), so a slow read ends as no plate found instead of keeping the dealer waiting. See [the API contract](api-architecture.md).

The saved barcode text is held to the same rule (#1493). When the text shows another car's whole VIN, even one written with spaces, and Registration is empty or was copied from that disc, the order stops and asks for this car's own disc. Scanning the right disc in Edit also replaces a Registration that came from the wrong one. Correcting Registration to this car's plate also lets the order go ahead.

## Fewer database round trips (#1444)

- **Opening a car** ([submissions](../../backend/routes/submissions.py)): the car first, then everything beside it in one statement. A covering dealer's view and the admin's take the same path with their own fields.
- **Lists**: My Valuations, History and the paged vehicle list choose the cars, then read them with their covers and the covering dealers in one statement. The page never goes outside the caller's scope.
- **Giving a cover** ([cover](../../backend/routes/cover.py)): the car and the agent's own cover are read together under the lock. The answer is the cover as written. The owner's alert is stored with it, and the worker sends the push.
- **Long lists**: Current valuations, Deal outcomes and Cover deadlines read one page. PostgreSQL chooses, counts and sorts the cars, and only the page's cars are read. The rules for what is open, standing or closed are the ones the whole lists used.
- **Covers given and the trading desk** ([trading desk](../../backend/routes/trading_desk.py)): waiting cars come from the statement Give cover opens with, so there is one set of rules for what is open.
- **Drafts** ([drafts](../../backend/routes/drafts.py)): the revision check and the save share one transaction without a savepoint.
- **Earlier valuations** ([admin](../../backend/routes/admin_submissions.py)): PostgreSQL finds the cars with the same VIN, whatever its case. Before, every car's listed fields were read to find them.
- **Outcome counts and the admin's Home** ([stats](../../backend/routes/stats.py)): PostgreSQL counts the outcomes and adds up the covers. The same statement names the priced cars that have waited past the archive period with no outcome, and only those are looked at for closing. A car closed in that read counts as no deal in the same answer.

Statuses, the days in the feed, who may accept a cover and what each person may see are unchanged.

## Photos for the rows on screen (#1444)

On Valuation History, covers given, the trading desk, Get cover, Home, cover deadlines and a regional manager's cars, the rows and their figures appear first and the photos follow for the rows on screen. Nothing waits for a photo: a dealer can search, open a car or change a price straight away. If a photo can't be read, the row keeps an empty frame.

## Covers that stand, and the cars in Give Cover (#1499)

These rules correct lists and records that disagreed with the cover rules above. No table, column or index changed.

- **A swipe ends when the dealer covers the car.** [Placing a cover](../../backend/routes/cover.py) removes the dealer's own swipe in the same transaction. A swipe left over from before is ignored when the cover is newer, so a car whose cover the owner declined, or a condition change cancelled, comes back to Waiting. A swipe made after the owner declined the cover puts the car under Declined.
- **A switched-off dealership's cars leave Give Cover.** Nobody there can sign in to sell or decline. While a dealership is switched off, archived or deleted, its cars are in neither Waiting nor Declined, take no new cover or price, send no saved-search alert, and their shared links show nothing. A cover that already stands stays under Given and can't be changed. Switching the dealership on brings everything back.
- **A cover belongs to the dealership it was given for.** The owner sees that dealership by its present name, also when a group manager covers for a branch. A new price moves the cover to the dealership the manager is acting for. A condition change tells the group manager too.
- **A removed dealer's covers close.** When an account is deleted, by an admin or by the dealer, or archived by an admin, the open covers close in the same transaction and each car's owner gets a push notice and an alert. A cover that an outcome had already settled is marked, so undoing that outcome leaves it closed. Restoring the account reopens nothing. After an archived account is restored, a cover that an outcome had settled follows that outcome again.
- **A cover saved without a status is open.** The owner can decline it, as they could already sell to it.
- **The dates of a sale belong to the sale that stands.** A correction keeps them. Undoing the outcome, or recording no deal, clears them, and the next sale gets its own.
- **A car that closes by itself is nobody's doing.** A daily job closes every car whose time is over (#1499). Until then it happened only when somebody opened the outcomes list or the Overview, so a car nobody looked at kept its covers open. Those pages still run the close for their own cars, so their figures are right between two passes. It is recorded as the system's. The [deal log](../../backend/core/deal_log.py) reads "Closed automatically, no outcome recorded" by TradeAPP, also for closes recorded earlier under the reader's name. The rating trial doesn't count it as a recorded outcome.
- **An edited car counts once.** The admin Overview leaves out the withdrawn version, in the day's count and in the week's.
- **A stock sale needs a real date.** A date alone means that day. Other text is refused with 400. Every stock event names the dealership it belongs to.

```mermaid
flowchart TD
  S[Dealer swipes the car away] --> D[Declined]
  D -->|Gives a cover| G[Given, swipe removed]
  G -->|Owner declines, or a condition change cancels| W[Waiting again]
  G -->|Dealer's account is deleted or archived| C[Closed, owner told]
  G -->|Car's dealership switched off| F[Stays in Given, can't be changed]
  F -->|Switched on again| G
  W -->|Swiped again| D
```

## How a car loaded unseen is completed after its deal (#1533)

A car loaded "Vehicle unseen" is valued as if perfect and shown to others as "Subject to View". Once its deal is done the dealership has usually seen it, so the app offers the recon, service history and condition steps then (owner, 25 Dec 2026).

```mermaid
flowchart LR
  A[Loaded unseen] --> B[Deal done] --> C{Add the condition and recon?}
  C -->|Skip| D[Car unchanged. Button stays in Condition and recon]
  D --> E
  C -->|Add details| E[Recon, Service history, Condition]
  E -->|Save| F[Same record completed. No valuation]
  F --> G[Every dealer who can open the car sees it. Covering dealers are told]
```

- **Same record.** The [condition route](../../backend/routes/submission_condition.py) checks again, under the car's cover lock, that it was loaded unseen and its deal is done. It then sets `unseen` to false and stores the answers. The price, its history, the deal, the covers, the reference and the dates stay as they are, and no version is made.
- **What was already recorded stays.** Recon, marks and inspection photos can be saved while the car is unseen. The save starts from them, under the lock: saved recon lines keep their photos, and saved inspection photos can be added to but not replaced.
- **Once.** After that the car is an ordinary seen car: a second save is refused (409).
- **Who sees it.** Every dealer who can open the car, in place of "Subject to View" (owner, 25 Dec 2026). A new Trust Report shows the details and no longer carries the "Vehicle unseen" banner; one already built is a stored version and does not change. The report is charged once per car, so a new one costs nothing more.
- **Who is told.** The dealers whose covers stood until the deal: the one accepted and those closed by it. Covers declined, cancelled or withdrawn earlier are not told.
- **Photos last.** The notices are written before the photos are stored, so the photo store's lock does not cover them. With 50 covering dealers it was held for 4 ms in place of 219 ms (local database, median of five).
- **If the outcome is reopened later,** the covers it closed reopen as they do for any car, at the price and version they were given on the car unseen, and can be accepted without the dealer confirming them again. A [test](../../backend/tests_docstore/test_unseen_completed.py) records this. The car's `cover_revision` has moved, so a page opened before must be read again before a new cover is placed.

## After the UX check of 25 December 2026 (#1536)

My Valuations opens on the cars still being worked on. Its dropdown also shows recent cars with a deal done or no deal, until they are archived (#1606). Valuation History holds every finished car: `finished` on the vehicle page selects them, sorted by when the deal was recorded. A car that closed without an outcome uses the date it was loaded.

On the desktop Give cover page, declining a car opens the next one in the queue. Without a queue it returns to the list. A declined car is left out of Previous and Next. The queue answer carries `saved_ids`, so Save for later works on the page as it does in the list.

Outcomes read "Deal done" and "No deal" in the deal log and on screen. The Trading Desk says "active" for a cover that stands, and "Closing times" for the days left. These are wording changes only: the stored statuses and the rules behind them are the same.

## Which services a car is due on Submit (#1569)

The step shows one block for each service the car should have had by its mileage. How often it is serviced comes from a list by make, model and engine. The dealer can change it, and is asked when the car isn't in the list. Ticking is optional: Skip, no tick, an unseen car or "No Service History" stores nothing. Changing a submitted car's history to "No Service History" clears what was ticked. The ticks don't change the ratings, the weighted condition or the valuation. A car loaded unseen gets the same blocks when its details are added after the deal.

## Where a car was loaded (#1563)

1. The vehicle step of a new car says that the device's location is saved with it. A saved draft says so on the step it opens at.
2. The next Continue, or Submit on the last step, asks the device once. The dealer keeps working while it answers.
3. Each save of the draft carries the position once it is known. One that comes after the last save is saved as the dealer leaves the form. The draft keeps the first one (owner, 28 December 2026).
4. Submit sends the position, or the reason there is none: refused, not available, or no answer yet. It waits at most 100 ms from when the device was asked.
5. The car gets the position its draft kept, else the one sent. A car started in one place and finished in another shows the first. This also covers a saved draft opened on its last step and sent at once.
6. When another car's disc is scanned into the same form, or another car is typed over it, the device is read again at the next press and the last car's position is not used, even if the draft couldn't be saved since. A VIN corrected on the same registration is the same car. The server checks the car too, for a second form left open on the same draft.
7. The car is saved either way, with the reason when neither has a position. An edit keeps the position of the first version.

## Moving a person and reopening an application (#1612)

An admin moves a person from their page in Cockpit > Accounts: choose the new dealership, confirm, and pass the sign-in check. The person signs in again and starts there with neither Manager nor Give Cover. What stays behind and what is refused is in [tenancy](tenancy-architecture.md#moving-a-person-to-another-dealership-1612). A declined application can be reopened from the Declined filter until its purge date, and the applicant's email and dealership name can be corrected on Accept ([onboarding](../modules/dealer-onboarding.md#putting-an-application-right-1612)).

## Taking an answer or a buyer back (#1613)

- **Outside sale.** A manager can remove the linked buyer while no request waits and none was answered. The deal, its price and its reason stay. A waiting request is withdrawn first. After a reply the way is Change outcome, then recording the sale again.
- **Warranty and plans.** An edit can clear these answers. The new version stores them as not answered, and the Trust Report prints "Not answered" instead of "Expired / None".
- **Refusals.** Declining a cover and recording My Offer or an outcome need a manager. The refusal says to ask a manager at the dealership, or TradeApp support for manager access ([cover.py](../../backend/routes/cover.py), [submission_edits.py](../../backend/routes/submission_edits.py)).

## Advertising plan lifecycle (#216)

An admin selects a proposed location and prepares a sponsored card in [Advertising](advertising-architecture.md). A new campaign or a copy starts as a draft. The admin can mark it Planned or Paused. Ended is a display status after the last South African calendar day. No state starts delivery. A conflicting plan for the same dates and placement produces a warning. A second admin may approve a submitted campaign and reserve inventory at a frozen daily price. Pausing holds inventory and releasing frees it. The simulator uses current group membership and province to rotate eligible offers. Only explicit simulator sessions can create test impressions, engagements and clicks. No charge or order is created.

The [ads router](../../backend/routes/ads.py) locks the plan number and checks the revision before saving. A stale edit or removal requires refreshing. Moving a plan to Trash keeps its creative. Restoring requires an empty number. Original bookings keep their own duration rules and can supply an image to a separate draft without being extended. A legacy image correction defaults to zero months. Replacing a running legacy booking with another dealership preserves the old dates and picture in Trash until the slot is free for restoration.

## A car with a police assigned VIN (#1632)

A VIN that starts with AAPV changes no step: the car is submitted, covered, reported on and closed like any other. Its owner and the dealers pricing it see a badge and a note that its reports may miss earlier history, because every report is ordered on the new VIN. Nothing is stored for it and no order is blocked.

## Revision history

| Date | Version | Change |
| --- | --- | --- |
| 2026-12-16 | #909 | Reconciled deal, condition, cover and Trading Desk behaviour against the cited source. |
| 2026-12-16 | #1159 | Added the make discovery and stale selection recovery flow. |
| 2026-12-15 | #1159 | Documented explicit priorities and behaviour-based ties in Give cover. |
| 2026-12-14 | 3.7.1 | Documented dealer list image reuse and Receiving image checks (#586). |
| 2026-12-14 | 3.7.2 | Added the dealer status counts, page selection and complete export flow (#586). |
| 2026-12-14 | 3.12 | Opening photos on repair lines in review for #609. Scope limited to this change. |
| 2026-12-09 | 1.0 | Initial living reference; refresh with relevant changes |
| 2026-12-09 | 2.0 | Expanded implementation contracts, configuration and verification |
| 2026-12-09 | 3.0 | Source-depth implementation, configuration, sequence/state and failure contracts |
| 2026-12-09 | 3.1 | Cross-referenced dedicated module contracts |
| 2026-12-12 | 3.2 | Added the last cover activity rules (#891); only that section was re-verified |
| 2026-12-12 | 3.3 | Added the read-only Home activity flow and its navigation rules (#811) |
| 2026-12-12 | 3.4 | Documented dealer Home counts and monthly outcome grouping (#941). Only this flow was inspected. |
| 2026-12-12 | 3.5 | Added Inspecting body panels and the panel pricing rules (#948). Only this section was checked. |
| 2026-12-13 | 3.6 | Added what an idle sign-out does to an unfinished valuation (#714). Only that paragraph was checked. |
| 2026-12-13 | 3.7 | Updated inspecting a vehicle for #965. Review limited to this section. |
| 2026-12-14 | 3.8 | Added the startup and checkpoint implications of #365 and #325. Only that path was reviewed. |
| 2026-12-14 | 3.9 | Documented save timing boundaries and media ordering in review for #923. |
| 2026-12-14 | 3.10 | An accepted quote can carry TransUnion's estimated figures (#1013). Only that sentence was checked. |
| 2026-12-14 | 3.7.1 | Documented browser expiry while a valuation is open (#71, #320). Source review limited to session handling. |
| 2026-12-14 | 3.11 | Dealer worklist and access decisions (#990). Reviewed the changed contract only. |
| 2026-12-14 | 3.13 | Updated inspecting a vehicle for wheel and mechanical findings (#1012). Only this section was checked. |
| 2026-12-14 | 3.14 | The years a car can be picked from (#1019). Only that sentence was checked. |
| 2026-12-14 | 3.15 | Added “Car names in messages” (#1020). Only this section was checked. |
| 2026-12-14 | 3.16 | Added “Submitting with recon photos” (#1029). Only this section was checked. |
| 2026-12-14 | 3.17 | Updated the Deals done period and monthly comparison rules (#1017). Reviewed this section only. |
| 2026-12-14 | 3.18 | Condition changes with active covers (#873). Checked this change only. |
| 2026-12-14 | 3.19 | Updated relisting and the list deadline rule (#873). Checked these paths only. |
| 2026-12-14 | 3.20 | Documented Detailing in the vehicle condition section (#1033). Reviewed this section only. |
| 2026-12-14 | 3.21 | Clarified private note edits with active covers (#1033). Reviewed the inspection workflow only. |
| 2026-12-14 | 3.22 | Added the notification layer's stage 1 boundary (#866). Only this section was checked. |
| 2026-12-13 | 3.23 | Regional invitation storage at startup (#748). |
| 2026-12-14 | 3.24 | One attempt count for a message, and the delivery closed when the outbox gives up (#1038). Only this section was checked. |
| 2026-12-14 | 3.25 | Changing the overall word and the four areas (#1037). Only this section was checked. |
| 2026-12-14 | 3.26 | Added the dealer's choice of days in the live feed (#1063). Only this change was reviewed. |
| 2026-12-15 | 3.27 | Dealer permission changes merge under a row lock (#1085). Only this row was checked. |
| 2026-12-15 | 3.28 | Ownership timeline includes title holders (#1087). Only this change was reviewed. |
| 2026-12-15 | 3.29 | Sharing a car's valuation details (#1092). Only this change was reviewed. |
| 2026-12-15 | 3.30 | The phone car page no longer opens the deal log (#1107). Only this change was reviewed. |
| 2026-12-15 | 3.31 | Editing a car loaded for cover: who may, the cover confirmation and the new version (#1117). Only this change was reviewed. |
| 2026-12-15 | 3.32 | Edit and re-submit: one final transaction, the claim held against deal writes, stale claims released (#1117 review). Only this change was reviewed. |
| 2026-12-15 | 3.33 | Stock transfer, untransfer, sale and edit take the dealership and car locks and refuse a car being replaced; the edit trashes only its car's unsold, locked stock row (#1117 second review). Only this change was reviewed. |
| 2026-12-15 | 3.34 | Cover and feed emails beside the push (#1130). Only the notification section was checked. |
| 2026-12-15 | 3.35 | Admin queue states (#1126, in review). Only this section was checked. |
| 2026-12-15 | 3.36 | Admin looking at one car (#1126). Only this change was reviewed. |
| 2026-12-16 | 3.37 | The deal log gives how a TransUnion value was found no line of its own (#1120, third review of PR 1122). Only this sentence was checked. |
| 2026-12-16 | 3.38 | The deal log keeps `price_found_by` quiet too (#1182). Only this sentence was checked. |
| 2026-12-16 | 3.39 | Admin car page: the lookups list says how a lookup asked only where recorded (#1184). Only this sentence was checked. |
| 2026-12-16 | 3.40 | Added the job investigation and acknowledgement workflow (#1192). |
| 2026-12-16 | 3.41 | Home and Give cover counters (#1196, scoped review). |
| 2026-12-16 | 3.42 | Give Cover refresh, preview and selection (#1237, #1240). |
| 2026-12-16 | 3.43 | Flat-file upload errors in plain words, exception text logged only (#369). Only this paragraph was checked. |
| 2026-12-16 | 3.44 | Added “VIN match warning (#1044)”. Only this section was checked. |
| 2026-12-16 | 3.45 | A mismatch logged after a check that couldn't answer says so (#1044 review). Only this section was checked. |
| 2026-12-16 | 3.46 | An ownership report without an ownership section: a durable hold from delivery, one automatic re-order with a reconciled outcome, a durable staff alert, a durable hourly limit (#1114, review). Only this change was reviewed. |
| 2026-12-14 | 3.47 | Added “Regional managers open cars, view only (#1054)”. Only this section was checked. |
| 2026-12-16 | 3.48 | A regional photo link ends with its car (#1054 review). Only this section was checked. |
| 2026-12-16 | 3.49 | The deal response and the car carry no profit block; the profit figures were removed (#833). Only this section was checked. |
| 2026-12-16 | 3.50 | Admin queue: attention reasons and counts-only reads outside the queue (#1126). Only these paragraphs were checked. |
| 2026-12-16 | 3.51 | Admin queue review: the trade value that stands now, and partial counts said to be partial (#1126). Only that paragraph was checked. |
| 2026-12-16 | 3.52 | A legacy dealer's first dealership re-seals bound ID numbers (#363). Only that table row was checked. |
| 2026-12-16 | 3.53 | Stock transfer and edit recheck under the lock (#1137). Only that section was checked. |
| 2026-12-16 | 3.54 | Workflow steps and their named events commit together (#326). Only this section was checked. |
| 2026-12-17 | 3.55 | Give cover photo and sign-in tab order (#1275, #1276). Only this section was checked. |
| 2026-12-17 | 3.56 | Alert centre and a switch for every push (#449, #1282). Only this section was checked. |
| 2026-12-17 | 3.57 | Resend removed: emails sent at once go through the cockpit's email provider (#1297). Only this change was checked. |

## External dealer confirmations (#991)

The seller can record a sale immediately, then request purchase confirmation separately. A response updates only the buyer evidence and deal log. It cannot change cover settlement, move a sale into another month or change the seller’s price. Selecting a different buyer replaces the request. Editing an address book contact invalidates pending requests without rerouting them.

The same request can run before the outcome (#1478). A manager adds an external cover while the deal is open, and the outside dealer confirms the car and the amount. The reply updates only that cover: it settles nothing and closes no TradeAPP cover. A material vehicle change, a new amount, edited dealer details or a recorded outcome ends an open request, and reopening the deal doesn't revive it. Recording the outcome is still a separate step in which the manager may choose that dealer.

See the [outside sales reference](../modules/outside-sales.md) for the state transitions, controls and test evidence.

## Finishing an inspection with Ava (#1450)

A dealer can enter findings manually or start Guided assistance or Note-Taker. Both voice modes explain recording before the microphone starts. Guided assistance ends with detailing and leaves photos to the ordinary photo step. Finishing once returns validated observations to the panel marks and repair costs on the Recon step. The dealer answers the ratings on the Condition step. The steps run Vehicle, Photos, Recon, Service history, Condition, so the photos are normally taken before the inspection starts (#1476). Submitting checks every step again. A draft saved under the earlier order reopens at the same step number. A missing boot badge belongs on the boot with a description. An unlocated badge goes to Other exterior. Separate repairs keep their own explicit prices. The dealer can edit the form before submission. Neither voice mode places a cover or orders a report.

A dealer can listen to a saved recording from the draft. Once the vehicle is submitted, playback belongs to the authorised vehicle view. The [private recording](../modules/inspection-recordings.md) is independent of the [observation workflow](../modules/inspection-assistance.md). A playable clip does not prove that every spoken observation reached the form.

### Private TradeApp Cover Certificate (#1379)

The certificate unlock follows a successful server-side cover placement, not a price typed into the form. Withdrawn, expired, declined, cancelled or invalid covers and closed/archived/retracted cars are refused. A standing cover is not itself expired merely because new covers are no longer accepted (#454). An amended active cover invalidates the earlier PDF fingerprint.

### Ordering a report never records its cost (#1500)

The report catalogue (`core/report_catalog.py`) holds each report's name and the makes it supports. It has no prices: what a dealer is charged is set in Billing (`billing/items.py`), and what TradeAPP pays its supplier isn't written on the car's report order.

### A make the supplier no longer covers (#1601)

An order for a make that isn't in the report's list is refused before the supplier is called, and nothing is charged. Factory options left the list for Volkswagen, Audi, Skoda and Seat on 29 December 2026, and VIN Reports no longer offers them Spec Decode or Service History. A report the car already has stays on its page and in its Trust Report. To bring a make back, add it to the three lists: `services/outvin_client.py`, `core/report_catalog.py` and the app's `useVehicleIdentity.ts`.

## Dashboard cover threshold at year boundaries (#1671)

The 30-day dashboard aggregate uses its original indexed UTC text window. Before a row can count toward the ten-vehicle disclosure threshold, the pricing time must be a JSON string with an ISO date prefix and a valid timestamp. A compact number such as 20261222 can sort inside a December-to-January text range after conversion. It must contribute neither a vehicle nor a price. The regression locks the clock at 1 January and checks the suppressed and visible totals on opposite sides of the threshold.
