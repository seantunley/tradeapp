# Recon estimates and actual repair costs

## Identity and scope

TradeAPP Engineering owns `recon-estimates` for [#1414](https://github.com/seantunley/tradeapp/issues/1414). This contract was source-verified on the feature branch on 20 December 2026 against upstream main `087f43ae817d0b770032aa9120db479006f8d8d6`. Review, deployment and live provider availability remain unconfirmed. [Technical library](../architecture/technical-reference.md).

A dealer can estimate the cost of preparing a vehicle for sale. A manager can compare that estimate with invoiced costs after completion. A reminder to check a component carries no repair charge. The dealer decides which costs to include.

## Architecture

In the Get cover wizard, [Recon](../../mobile/src/redesign/submit/StepRecon.tsx) is its own step after Photos (#1476). It holds the inspection, the panel editor and the repair cost lines. The overall condition, ratings, paint and accident answers are on the later [Condition](../../mobile/src/redesign/submit/StepCondition.tsx) step. The estimate and its sources are unchanged.

On a saved vehicle, [recon sections](../../mobile/src/redesign/ReconSections.tsx) (#1589) group the saved lines under Bodywork, Mechanical, Tyres, Detailing and so on, each with its own total. A section starts closed and opens its lines when it is pressed. The vehicle page, Give cover, the shared page and the regional view use the same list. The grouping is done on the screen from the lines already loaded: it adds no request and changes no saved amount.

```mermaid
flowchart TD
  A["Inspection form"] --> B["Dealer estimate API"]
  B --> C["Repair matching and pricing"]
  C --> D["Dealership rates and eligible invoices"]
  C --> E["Reviewed public prices by province and repair"]
  C --> J["Provincial invoice benchmarks"]
  F -->|Manager opts in| J
  F["Manager cost editor"] --> D
  A --> G["Search missing prices after an edit or explicit request"]
  G --> H["Development search service"]
  H --> I["Administrator review"]
  H -->|Two or more comparable sites| E
  I --> E
```

The existing inspection provider supports two optional actions. Model research uses web search. A separate photo request returns a short inspection hint. Neither action changes the dealer's recorded amount.

```mermaid
sequenceDiagram
  participant D as Dealer
  participant A as Recon API
  participant S as Document store
  participant R as Reviewer
  D->>A: Mark repairs with market pricing enabled
  A->>S: Match invoices, benchmarks, rates, quotes and cached prices
  A->>S: Claim missing work under dealer lock
  A-->>D: Return current lines and status
  A->>A: Search outside transaction
  A->>S: Save evidence for current claim
  A-->>D: Return pending dealer claim IDs
  D->>A: Check status by ID while pending
  A-->>D: Return pending flag only
  D->>A: Refresh estimates once work finishes
  R->>A: Review sources and submit decision
  A->>S: Check revision and record decision with event
  D->>A: Refresh estimate
  A->>S: Read eligible prices
  A-->>D: Return suggested amounts for dealer decision
```

## Implementation

1. The [preference](../../mobile/src/redesign/recon/preference.tsx) starts off for each user and acting dealership on the device. The [inspection hook](../../mobile/src/features/submit/useReconSuggestions.ts) waits 450 ms after edits, cancels stale requests and polls only the status of pending claims. Committing a complete tyre size on blur refreshes prices without scheduling paid work. Incomplete sizes stay out of searches.
2. The [dealer route](../../backend/routes/recon.py) reads the dealership province and defaults to an approved repairer for an active factory warranty, otherwise independent. The dealer can override this. A service plan prompts a coverage check.
3. [Pricing rules](../../backend/services/recon_pricing.py) map each marked part to one operation. A dent and scratch on one panel can share a repair. A previous respray alone creates no charge. Tyre replacement needs a size. An uncertain fault can remain unpriced.
4. [Suggestions](../../mobile/src/redesign/submit/ReconSuggestions.tsx) show the sum of priced repairs still to review alongside the recon amount already in the valuation. The suggested sum includes guides and explicitly identifies the portion from planning allowances. Unpriced work and reminders add nothing. Open a repair to inspect its source, range and confidence or change the work. Only accepted amounts enter the existing `recon_zar` field. Existing entries are preserved.
5. The [manager editor](../../mobile/src/redesign/recon/management/Entry.tsx) opens costs from Suppliers and invoice entry from a completed vehicle. [Cost routes](../../backend/routes/recon_costs.py) record actuals independently of the submission and its offer.

The manager’s [Accuracy tab](../../mobile/src/redesign/recon/management/Books.tsx) compares estimated and invoiced totals on a common scale for invoiced repairs. The percentage compares their difference with the estimated total and is omitted for zero budgets or no variance. Overruns count repairs, not vehicles. The chart uses the existing summary response.

### Price selection

Smart pricing looks up a market price for every marked repair and suggests that first (owner, 25 December 2026, [#1568](https://github.com/seantunley/tradeapp/issues/1568)). The dealership's own evidence is suggested only when the market gives no usable price: completed work, then an eligible provincial benchmark, a dealership rate, a verified supplier quote and sparse invoices, in that order. A market suggestion still names the dealership's own invoice average when there is one. While a repair is being looked up its line reads "Checking…", so a saved price is never shown and then replaced. **Dealership only** sends no market request and uses the same order of own evidence.

Completed work at the active dealership counts as follows. Three distinct matching vehicles or five comparable vehicles for broader cosmetic work can establish a price. Use the last 90 days, one vote per vehicle per matching tier and the median after outlier removal. The highest retained price cannot exceed 1.6 times the lowest. Three paired positive budgets allow a median percentage variance in the explanation. Recalculate from eligible invoices on each read so a correction, withdrawal or condition revision changes future suggestions. Never reapply the historical discount to the amount already paid.

A saved price no longer prevents a paid lookup. Cached research does, and so does a saved "no result" (three days). One exception: a "no result" saved before #1568, when most prices were lost, is looked up once more. Decisions, prices and claims from before it stand, so a rejected price stays rejected and nothing is paid for twice. A search takes about a minute, so the later Submit steps say how many prices are ready to review and link back to Recon. The inspection can read results across steps. A changed finding or pricing selection schedules work after a 450 ms read debounce and 1.2 seconds without further edits. Opening a restored draft, returning to the wizard and retrying a read do not buy a search. A manual button can request missing work. Completed lines remain visible during other searches. Dealership only skips external and network pricing.

### Provincial benchmarks

Managers can join or leave in Suppliers → Recon costs → Provincial benchmarks. Joining includes existing eligible invoices in the 90-day window. Participation starts off. Recheck the acting manager under the dealership write guard and reject stale revisions. Only participants can receive a benchmark. Match independent cosmetic work by province, body type, panel and operation, with paint matched for resprays and painted repairs. Exclude the requesting dealership and check current dealership and submission eligibility.

Each contributing dealership must have at least two distinct completed vehicles. Use up to three per contributor. Require five other dealerships and ten vehicles. Use one median per dealership, discard the outer quarters of those medians and suppress excessive spread. Round the retained range and centre to R50. Report a vehicle count rounded down to tens and the calculation date. No invoice, agent, customer, workshop, vehicle or dealership identifier reaches the client. The bounded read considers up to 1 000 participating peers and 400 recent matching invoice lines. It can miss rare work. Withdrawal affects subsequent lookups and leaves accepted costs intact.

### Market evidence

Use at most one price per site, up to four sites. Each source must appear in the completed search: in a search's list of sources, or as a page the search opened itself. The search adds a tracking tag to an address (`utm_source=openai` or `utm_source=chatgpt.com`) and may point at a passage. Both are dropped before comparing, with a last slash. Until #1568 only the second tag was accepted, so most pages and their prices were lost. Any other query is refused. Fitted prices require a date within 180 days. For ranges use the midpoint. Exclude midpoints outside half to twice the median, require at least two remaining and decline an average if the highest exceeds twice the lowest. Show their arithmetic mean rounded to whole rand, range, count and latest date. Prices of R2 200, R2 400 and R3 500 give a provisional R2 700. Staff rejection removes the evidence from future estimates without changing accepted amounts.

Without a comparable market average, use a single staff-approved market price, then a price guide, and only then the dealership's own evidence. Match the repairer tier and relevant vehicle, part, paint, province and tyre attributes. Replacement parts require closer matching than comparable bodywork. Ignore future dates and local prices older than 365 days.

Within the most specific matching rate group, prefer the last 90 days. For invoices, use that shorter window when it supplies at least three samples. Broader matches need at least three retained invoices. With five or more observations, exclude midpoints farther from the median than the larger of three median absolute deviations or 30% of the median.

### Cosmetic price guides

The same request groups searches by trade. For independent resprays, panel repairs with paint, polishing, paintless dent removal, rim refinishing and full valets, search by work and area first. Widen to South Africa when necessary. Parts, mechanical work and approved repairers remain ineligible for this fallback.

After a single reviewed fitted price, and before the dealership's own evidence, a guide may combine one fitted observation with published service prices or use guide prices alone. It needs two distinct sites and the same spread checks. Conflicting fitted prices block the fallback. Remove the same guide range reused from one URL for different operations within a batch. A guide may lack a date or VAT detail. Known dates must be within 365 days. Return `guide: true`, low confidence and `as_of: null` if any retained price is undated. Ask the dealer to confirm local cost and VAT separately for each repair. Exclude these lines from bulk acceptance.

A local fallback uses the median of retained midpoints rounded half up to whole rand. The invoice mean is a separate benchmark. The range spans retained endpoints. Wide ranges, old evidence and weak invoice matches lower confidence.

If no stronger figure exists, the same external request may return a separate planning allowance for independent cosmetic work. Require a completed search and a positive whole-rand range with upper bound no more than three times the lower bound. Suppress it for two or more cited observations, rejection, or after three days. It has no price date, zero evidence samples and a separate confirmation. Exclude it from publication, grouped acceptance and invoice learning. Missing figures remain null.

## Data model

The [transactional document store](../../backend/docstore/runtime.py) uses two collections with [unique IDs](../../backend/unique_indexes.py) and [query indexes](../../backend/query_indexes.py).

| Collection | Contents and access |
| --- | --- |
| `recon_costs` | Private rate, invoice and versioned network participation records. Query indexes cover dealership, operation and date plus the provincial body-type sample. |
| `recon_research` | Dealer-scoped evidence and planning allowances, vehicle checks, photo hints and reviewed public service prices. Eligible independent work reuses an operation by province, body type and relevant paint or wheel size. Other claims retain vehicle fitment and use only price-relevant attributes. Paint, parts and tyre size affect the operations that need them. Mileage bands apply only to checks. Staff approval of two or more public prices writes a separate expiring record with only the operation, price evidence and expiry metadata. No private source identifiers or reminders are published. Reads check expiry independently of [cleanup](../../backend/core/startup.py). |

## API and events

Paths below include the API prefix. Requests require authentication and the appropriate role. Use one active dealership for dealer and manager calls.

| Method and path | Contract |
| --- | --- |
| POST `/api/recon/estimate` | Accept vehicle and up to 80 distinct marked parts. Return estimates, checks and research status. Each line has `search_pending` and optional `market`, `learned`, `network`, `guide` or `indicative` flags. Pending responses include `pending_ids`. |
| POST `/api/recon/status` | Accept one to 81 opaque claim IDs. Return only `pending` for live claims in the acting dealership. No evidence or price reads. |
| PUT `/api/recon/network` | Manager supplies boolean `enabled` and integer `revision`. Returns updated rate book including participation. Stale writes return 409. |
| POST `/api/recon/research` | Same body. Claim missing work automatically when the estimate returns `search_required`. Set `vehicle.pricing` to `local` to disable research. With no marked work a manual request can ask for vehicle checks. |
| POST `/api/recon/photo` | Send the `panel` query parameter and a binary JPEG body up to 1 MiB. Returns a hint for the dealer to verify. |
| GET, POST `/api/recon/rates` | Managers list or add prices in whole rand. A supplier quote needs a supplier and reference. |
| PUT, DELETE `/api/recon/rates/{rate_id}` | Managers replace or retire a rate using its revision. |
| GET `/api/recon/actuals/{submission_id}` | Managers load completed condition lines and any saved actuals. |
| PUT, DELETE `/api/recon/actuals/{submission_id}/{index}` | Save or remove an invoice line with the cost and condition revisions. A deleted workshop is accepted only on the invoice that already names it, so correcting an amount keeps the name (#1613). |
| GET `/api/recon/summary` | Managers compare actuals and estimates by vehicle, agent and supplier. Variance equals actual less estimated. Margin impact reverses that sign. |
| GET `/api/admin/recon-research` | Administrators list outstanding reviews using offset and limit, default 20 and maximum 50. The first page also carries `decided`: at most the 20 newest decisions still in force (#1614). |
| POST `/api/admin/recon-research/{item_id}/review` | Submit revision and decision. The transaction records `recon.research.approved` or `recon.research.rejected`. |
| POST `/api/admin/recon-research/{item_id}/withdraw` | Submit revision, the decision being taken back and its `reviewed_at` as listed. Returns the item to the queue and records `recon.research.withdrawn`. A decision that changed or expired returns 409. |

Unknown input fields and contradictory all-clear marks fail validation. A forbidden role or scope returns 403. On a 409, reload the affected record and reconcile the edit.

## Configuration

Local pricing requires no external credentials. [Research](../../backend/services/recon_research.py) uses the existing server-only `OPENAI_INSPECTION_API_KEY` in `APP_STAGE=development` with a dedicated two-slot search pool, failure breaker and separate hourly budgets of 90 per user, 360 per dealership and 1 800 overall. Two concurrent searches can occupy two of the four short-request slots per worker. Photo and condition requests share a two-slot limit within that same pool. [Ava voice sessions](ava.md) use separate reservations shared across workers. A voice call can start while all four short-request slots are occupied, subject to its own capacity, hourly quotas and failure breaker. The [concurrency test](../../backend/tests_docstore/test_recon_research.py) holds both searches open, fills the two remaining slots and checks that a voice start leaves the pool full and a fifth short request is refused. Missing credentials or another stage disable paid actions. Each finished search logs one line of counts (`Recon research finished`: jobs, results offered, results kept, allowances) with no address, vehicle or dealership. Restart the API after changing environment values. [Owner usage reporting](running-costs.md) has separate access controls.

## Security and privacy

The manager write path rechecks authority under the dealership lock. The research path sends selected vehicle attributes, a mileage band and requested work. It excludes invoice references, dealer contacts, registration and VIN fields. A matched URL shows the search consulted a page. Staff must verify the published amount, scope and unit, reject starting prices and confirm labour and VAT for fitted prices. Guide sources retain their label after review. Only multi-site averages may appear provisionally. A single guide cannot set a price. Individual fitted prices and predefined checks require approval. Source links stay in the staff queue.

An explicit [photo hint](../../mobile/src/redesign/submit/ReconPhotoHint.tsx) sends a resized JPEG up to 768 pixels on its longest edge. The server decodes a bounded static image and produces a JPEG up to 1 024 pixels on its longest side. The hint cache stores no photo. Gallery upload rules and Ava remain independent.

## Costs for Other findings (#1450)

A dealer can give a specific amount for an uncatalogued item such as a missing badge. Keep the amount on that mark and include it once in the recon total. Without an amount, the finding remains available for manual pricing. Generic slots can represent entirely different work from vehicle to vehicle. `useReconSuggestions.ts` skips those slots and `backend/services/recon_pricing.py` returns no operation for them, preventing unrelated comparisons and paid research. Named catalogue work keeps the existing pricing sequence.

## Performance and scale

Rate storage is capped at 300 active rows per dealership. Invoice matching samples up to 64 exact and 64 comparable records, deduplicates them and checks submission status in a batch. The rolling 365-day summary considers up to 2 000 actuals and signals truncation. Reopened, withdrawn or revised submissions cannot supply stale observations.

One research request claims up to eight missing items including checks. The client schedules at most three batches per stable request and offers a manual continuation. Each batch polls at most twelve times over 100 seconds. The status read projects a single matching pending flag. When it clears, the client refreshes the estimate once. Without claim IDs the dealer can refresh manually. Estimate reads count against the detail budget. Status polls use the lightweight poll exemption. Successful reads skip the permanent request trail. Refusals and research writes retain normal auditing. The search read timeout is 90 seconds with a 95-second worker deadline. Photo analysis retains its 45-second timeout and one-day cache. A single isolated development search took 67.3 seconds. Measure deployed latency and throughput separately.

## Reliability and failure

A claim lasts two minutes. A late worker must still own the current unexpired revision. Search results without eligible evidence cache for three days. A failed request cools down for five minutes. Review evidence expires within 30 days, shortened to seven days for any group containing a guide or sooner at the first price age limit. Rejected evidence stays out of estimates. A dealer can enter costs manually at any time.

A wrong decision can be withdrawn while its evidence has not expired (#1614). The item goes back to the queue with the same evidence, revision and expiry. A withdrawn approval is marked `withdrawn`, so its prices are not shown even provisionally until staff decide again. The request names the exact decision by its `reviewed_at`, so a dialog left open since an earlier approval gets 409 instead of undoing a later one. The same transaction deletes the copy shared with other dealerships, but only the one this decision published: both carry the same `publication` ID, and a later approval from another dealership may have replaced the copy at the very same prices. A decision from before that ID goes by its prices and expiry. Prices are read from the table on every estimate, so nothing else holds a copy. Withdrawing buys no search, because the item still answers for its own dealership. Another dealership that used the shared copy has no price for that work afterwards, and its next inspection edit or manual request can search as usual.

## Monitoring and operations

Check the [admin queue](../../mobile/src/features/admin-recon/ReconReview.tsx) for outstanding reviews. Recently decided, under the queue, lists the newest decisions with Withdraw. Verify each date, operation, source and unit before approval. Use the owner cost view for missing usage and research search counts. A missing amount can reflect insufficient evidence, a pending review or absent tyre size. Inspect these before requesting more research.

## Deployment and recovery

Follow #1103 for owner preparation and the restricted database role check before merge. Release backend support before clients. Verify manual entry and a scoped price before enabling paid development tests. If reverting, withdraw dependent clients first and preserve cost records. Restore suppliers, submissions and costs together. Reconcile revisions and invoices before relying on rollups. Recovery times remain unmeasured.

## Testing

Use a throwaway PostgreSQL database for [manager access and invoice tests](../../backend/tests_docstore/test_recon_costs.py). Check [pricing](../../backend/tests_docstore/test_recon_pricing.py), [review and cache behaviour](../../backend/tests_docstore/test_recon_research.py) and [photo handling](../../backend/tests_docstore/test_recon_photos.py). The review tests point every server module at their own database with the shared `use_test_db`, so a module first loaded during one of them does not keep that database for the tests after it. Run the client suites for [acceptance](../../mobile/__tests__/reconSuggestions.test.tsx), [manager tools](../../mobile/__tests__/reconManagement.test.tsx) and [admin decisions](../../mobile/__tests__/adminReconReview.test.tsx). Keep live billing and device verification separate.

The review and cache tests swap the app's database for their own. They load `core.running_costs` before the swap, because a module first loaded during it keeps the test's database, and the running costs tests then fail when they run later in the same process (#1499).

## Known limitations and decisions

The estimate supports valuation. It cannot confirm hidden faults, guarantee plan coverage or authorise workshop work. A single actual per condition line cannot represent multiple separate invoices without consolidation. Margin impact measures only the change in recon cost.

## Fewer database round trips (#1444)

The [rates](../../backend/routes/recon_costs.py) and the lists they are chosen from are one statement after sign-in, and the invoices list takes one statement less. Rates, matching and who may change them are unchanged.

## Revision history

| Date | Version | Change |
| --- | --- | --- |
