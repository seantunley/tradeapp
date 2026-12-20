# Recon estimates and actual repair costs

## Identity and scope

TradeAPP Engineering owns `recon-estimates` for [#1414](https://github.com/seantunley/tradeapp/issues/1414). This contract was source-verified on the feature branch on 20 December 2026 against upstream main `087f43ae817d0b770032aa9120db479006f8d8d6`. Review, deployment and live provider availability remain unconfirmed. [Technical library](../architecture/technical-reference.md).

A dealer can estimate the cost of preparing a vehicle for sale. A manager can compare that estimate with invoiced costs after completion. A reminder to check a component carries no repair charge. The dealer decides which costs to include.

## Architecture

```mermaid
flowchart TD
  A["Inspection form"] --> B["Dealer estimate API"]
  B --> C["Repair matching and pricing"]
  C --> D["Dealership rates and eligible invoices"]
  C --> E["Comparable market prices"]
  F["Manager cost editor"] --> D
  A --> G["Automatic search after opt-in"]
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
  A->>S: Claim scoped work under dealer lock
  A-->>D: Return current lines and status
  A->>A: Search outside transaction
  A->>S: Save evidence for current claim
  A-->>D: Return provisional average on poll when corroborated
  R->>A: Review sources and submit decision
  A->>S: Check revision and record decision with event
  D->>A: Refresh estimate
  A->>S: Read eligible prices
  A-->>D: Return suggested amounts for dealer decision
```

## Implementation

1. The [preference](../../mobile/src/redesign/recon/preference.tsx) starts off for each user and acting dealership on the device. The [inspection hook](../../mobile/src/features/submit/useReconSuggestions.ts) waits 450 ms after edits, cancels stale requests and polls pending work through the read-only estimate action.
2. The [dealer route](../../backend/routes/recon.py) reads the dealership province and defaults to an approved repairer for an active factory warranty, otherwise independent. The dealer can override this. A service plan prompts a coverage check.
3. [Pricing rules](../../backend/services/recon_pricing.py) map each marked part to one operation. A dent and scratch on one panel can share a repair. A previous respray alone creates no charge. Tyre replacement needs a size. An uncertain fault can remain unpriced.
4. [Suggestions](../../mobile/src/redesign/submit/ReconSuggestions.tsx) let the dealer choose work and apply one or several amounts. Accepted amounts enter the existing `recon_zar` field. Existing entries are preserved.
5. The [manager editor](../../mobile/src/redesign/recon/management/Entry.tsx) opens costs from Suppliers and invoice entry from a completed vehicle. [Cost routes](../../backend/routes/recon_costs.py) record actuals independently of the submission and its offer.

### Price selection

Market first uses the existing inspection provider to search for dated South African fitted prices, even if a dealership rate exists. After initial opt-in, the client checks cached evidence and schedules missing work after a further 1.2 seconds without edits. It holds back local fallback prices until the search finishes or polling stops. Dealership only skips external research for that vehicle. A mark without a repair operation never starts a search by itself.

Use at most one price per site, up to four sites. Each source must appear in the completed search. Fitted prices require a date within 180 days. For ranges use the midpoint. Exclude midpoints outside half to twice the median, require at least two remaining and decline an average if the highest exceeds twice the lowest. Show their arithmetic mean rounded to whole rand, range, count and latest date. Prices of R2 200, R2 400 and R3 500 give a provisional R2 700. Staff rejection removes the evidence from future estimates without changing accepted amounts.

Without a comparable market average, try a dealership rate, completed invoices, a verified supplier quote and finally a single staff-approved market price when available. Match the repairer tier and relevant vehicle, part, paint, province and tyre attributes. Replacement parts require closer matching than comparable bodywork. Ignore future dates and local prices older than 365 days.

Within the most specific matching rate group, prefer the last 90 days. For invoices, use that shorter window when it supplies at least three samples. Broader matches need at least three retained invoices. With five or more observations, exclude midpoints farther from the median than the larger of three median absolute deviations or 30% of the median.

### Cosmetic price guides

The same request groups searches by trade. For independent resprays, panel repairs with paint, polishing, paintless dent removal, rim refinishing and full valets, search by work and area first. Widen to South Africa when necessary. Parts, mechanical work and approved repairers remain ineligible for this fallback.

After local evidence and a single reviewed fitted price, a guide may combine one fitted observation with published service prices or use guide prices alone. It needs two distinct sites and the same spread checks. Conflicting fitted prices block the fallback. Remove the same guide range reused from one URL for different operations within a batch. A guide may lack a date or VAT detail. Known dates must be within 365 days. Return `guide: true`, low confidence and `as_of: null` if any retained price is undated. Ask the dealer to confirm local cost and VAT separately for each repair. Exclude these lines from bulk acceptance.

Local suggestions use the median of retained midpoints, rounded half up to whole rand. The invoice mean is a separate benchmark, including alongside a market average. For example, three eligible invoices of R900, R1 000 and R1 400 yield a R1 000 local suggestion and a R1 100 average. The range spans retained endpoints. Wide ranges, old evidence and weak invoice matches lower confidence. Market estimates always have low confidence. Missing evidence yields a null amount.

## Data model

The [transactional document store](../../backend/docstore/runtime.py) uses two collections with [unique IDs](../../backend/unique_indexes.py) and [query indexes](../../backend/query_indexes.py).

| Collection | Contents and access |
| --- | --- |
| `recon_costs` | Dealer-scoped `rate` and `actual` records. Actuals identify the submission, condition revision and line index and retain the original estimate. Date indexes include dealership and kind, with a separate operation-specific path. Deleted rows carry a timestamp. |
| `recon_research` | Expiring claims, sources, decisions and photo hints. Research keys include dealer, normalised vehicle, requested operation and label. Queue reads use status and submission time. Reads enforce `expires_at` independently of [cleanup](../../backend/core/startup.py) on `purge_at`. |

## API and events

Paths below include the API prefix. Requests require authentication and the appropriate role. Use one active dealership for dealer and manager calls.

| Method and path | Contract |
| --- | --- |
| POST `/api/recon/estimate` | Send `vehicle` with make and model and up to 80 distinct `marks`. Each mark specifies a panel, 1–16 valid states and optional work. Returns lines, repairer, checks, research status and photo availability. |
| POST `/api/recon/research` | Same body. Claim missing work automatically when the estimate returns `search_required`. Set `vehicle.pricing` to `local` to disable research. With no marked work a manual request can ask for vehicle checks. |
| POST `/api/recon/photo` | Send `panel` and `image`. Returns a hint for the dealer to verify. |
| GET, POST `/api/recon/rates` | Managers list or add prices in whole rand. A supplier quote needs a supplier and reference. |
| PUT, DELETE `/api/recon/rates/{rate_id}` | Managers replace or retire a rate using its revision. |
| GET `/api/recon/actuals/{submission_id}` | Managers load completed condition lines and any saved actuals. |
| PUT, DELETE `/api/recon/actuals/{submission_id}/{index}` | Save or remove an invoice line with the cost and condition revisions. |
| GET `/api/recon/summary` | Managers compare actuals and estimates by vehicle, agent and supplier. Variance equals actual less estimated. Margin impact reverses that sign. |
| GET `/api/admin/recon-research` | Administrators list outstanding reviews using offset and limit, default 20 and maximum 50. |
| POST `/api/admin/recon-research/{item_id}/review` | Submit revision and decision. The transaction records `recon.research.approved` or `recon.research.rejected`. |

Unknown input fields and contradictory all-clear marks fail validation. A forbidden role or scope returns 403. On a 409, reload the affected record and reconcile the edit.

## Configuration

Local pricing requires no external credentials. [Research](../../backend/services/recon_research.py) uses the existing server-only `OPENAI_INSPECTION_API_KEY` in `APP_STAGE=development` and the inspection admission limits. Missing credentials or another stage disable paid actions. Restart the API after changing environment values. [Owner usage reporting](running-costs.md) has separate access controls.

## Security and privacy

The manager write path rechecks authority under the dealership lock. The research path sends selected vehicle attributes, a mileage band and requested work. It excludes invoice references, dealer contacts, registration and VIN fields. A matched URL shows the search consulted a page. Staff must verify the published amount, scope and unit, reject starting prices and confirm labour and VAT for fitted prices. Guide sources retain their label after review. Only multi-site averages may appear provisionally. A single guide cannot set a price. Individual fitted prices and predefined checks require approval. Source links stay in the staff queue.

An explicit [photo hint](../../mobile/src/redesign/submit/ReconPhotoHint.tsx) uses a copy of a panel photo. The server decodes a bounded static image and produces a JPEG up to 1 024 pixels on its longest side. The hint cache stores no photo. Gallery upload rules and Ava remain independent.

## Performance and scale

Rate storage is capped at 300 active rows per dealership. Invoice matching samples up to 64 exact and 64 comparable records, deduplicates them and checks submission status in a batch. The rolling 365-day summary considers up to 2 000 actuals and signals truncation. Reopened, withdrawn or revised submissions cannot supply stale observations.

One research request claims up to eight missing items including checks. The client schedules at most three batches per stable request and offers a manual continuation. Each batch polls at most twelve times over 100 seconds. The search read timeout is 90 seconds with a 95-second worker deadline. Photo analysis retains its 45-second timeout and one-day cache. A single isolated development search took 67.3 seconds. Measure deployed latency and throughput separately.

## Reliability and failure

A claim lasts two minutes. A late worker must still own the current unexpired revision. Search results without eligible evidence cache for three days. A failed request cools down for five minutes. Review evidence expires within 30 days, shortened to seven days for any group containing a guide or sooner at the first price age limit. Rejected evidence stays out of estimates. A dealer can enter costs manually at any time.

## Monitoring and operations

Check the [admin queue](../../mobile/src/features/admin-recon/ReconReview.tsx) for outstanding reviews. Verify each date, operation, source and unit before approval. Use the owner cost view for missing usage and research search counts. A missing amount can reflect insufficient evidence, a pending review or absent tyre size. Inspect these before requesting more research.

## Deployment and recovery

Follow #1103 for owner preparation and the restricted database role check before merge. Release backend support before clients. Verify manual entry and a scoped price before enabling paid development tests. If reverting, withdraw dependent clients first and preserve cost records. Restore suppliers, submissions and costs together. Reconcile revisions and invoices before relying on rollups. Recovery times remain unmeasured.

## Testing

Use a throwaway PostgreSQL database for [manager access and invoice tests](../../backend/tests_docstore/test_recon_costs.py). Check [pricing](../../backend/tests_docstore/test_recon_pricing.py), [review and cache behaviour](../../backend/tests_docstore/test_recon_research.py) and [photo handling](../../backend/tests_docstore/test_recon_photos.py). Run the client suites for [acceptance](../../mobile/__tests__/reconSuggestions.test.tsx), [manager tools](../../mobile/__tests__/reconManagement.test.tsx) and [admin decisions](../../mobile/__tests__/adminReconReview.test.tsx). Keep live billing and device verification separate.

## Known limitations and decisions

The estimate supports valuation. It cannot confirm hidden faults, guarantee plan coverage or authorise workshop work. A single actual per condition line cannot represent multiple separate invoices without consolidation. Margin impact measures only the change in recon cost.

## Revision history

| Date | Version | Change |
| --- | --- | --- |
