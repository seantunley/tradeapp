# External integrations and failure handling

## Development hosting on 31 December 2026

The development API alone reads the six Kredo, OutVIN and inspection settings from its protected development configuration. Callback HMAC verification stays mandatory. The public voice trial has separate credentials and limits. A provider TLS check confirms the network path only. Live supplier acceptance and paid usage require separate evidence.

[Current architecture, verification and recovery](../modules/aws-development.md) · [#1653](https://github.com/seantunley/tradeapp/issues/1653)

## Earlier reference and implementation details

> **Historical baseline — 9 December 2026; not yet re-verified against current main (12 December 2026).** Do not treat this reference as a current deployment or business-rule certification. Reconciliation is tracked in [#909](https://github.com/seantunley/tradeapp/issues/909).

**Living reference — v3.0 | 2026-12-09**  
**Inspected baseline:** [main @ 7f4dd8cc](https://github.com/seantunley/tradeapp/tree/7f4dd8cc5cb00583186e71567c43f6e9a03ce164). Code and repository evidence only; no live configuration or test certification. Proposed controls are explicitly identified. See [maintenance index](technical-reference.md).

## Uncatalogued repairs (#1450)

The client excludes generic Other slots in `pendingRepairs`, and the server returns no pricing operations for those IDs in `options_for`. A badge or clip recorded there can retain the dealer’s spoken or typed amount. Its free text does not trigger a market search or select a supplier rate for an unrelated repair. The recording upload and playback paths use TradeApp media storage, without an additional AI request.

## Recon searches and photo hints (#1414)

A research call sends limited vehicle attributes and marked work. Dated fitted prices and separately labelled cosmetic guides must match consulted South African sources. A planning allowance has no supporting quote, stays private and requires confirmation. The separate photo request uses a bounded binary JPEG. Searches use dedicated concurrency, quota and failure counters. Invoice evidence stays internal. Withdrawing a staff decision (#1614) sends nothing to the supplier: the evidence already paid for goes back for review. See [recon estimates](../modules/recon-estimates.md).

## Adapter boundaries

```mermaid
flowchart LR
  R[Permission-checked API routes] --> S[Supplier adapters]
  S --> T[TransUnion valuation]
  S --> K[Kredo catalogue and reports]
  S --> C[CarTrust reports]
  S --> V[VIN and manufacturer services]
  S --> M[Market listing services]
  S --> N[Email and push]
  S --> D[(Persist permitted result)]
```

Repository service inventory includes [tu_valuation](../../backend/services/tu_valuation.py), [kredo_client](../../backend/services/kredo_client.py), [cartrust_store](../../backend/services/cartrust_store.py), [market_listings](../../backend/services/market_listings.py), and VIN adapters for BMW, Ferrari, Porsche, Land Rover, Mercedes and others. Presence of an adapter does not establish active contract or provider account. AI service adapters also exist; their enabled status, data sent and policy require separate confirmation.

For each active integration maintain owner, purpose, request schema, data classification, credential variable names, timeout/retry policy, quota and cost, entitlement, retention, webhook authentication (if applicable), failure UI and test environment. Do not log raw credentials or private supplier reports. On timeout distinguish unknown outcome from failed transaction, especially paid orders; reconcile before retry. Verify supplier contracts and live settings separately. Update when a provider or integration contract changes.


## 2. Provider and configuration inventory
| Integration | Code | Configuration names | Control / failure |
| --- | --- | --- | --- |
| Kredo catalogue and data | services/kredo_client, routes/kredo | KREDO_BASE_URL, KREDO_API_KEY, KREDO_USERNAME, KREDO_PASSWORD, KREDO_SPECS_PATH | Verified catalogue; provider errors not valid data |
| TransUnion valuation | services/tu_valuation | TU_LOOKUPS_PER_HOUR default 40; Kredo connection as applicable | Quote freshness 24 h; accepted mismatch 409 |
| CarTrust order/callback | routes/cartrust, services/cartrust_store | KREDO_CALLBACK_SECRET or KREDO_API_KEY, KREDO_CALLBACK_IPS, KREDO_CARTRUST_HMAC_HEADER/TIMESTAMP_HEADER, KREDO_CARTRUST_MAX_AGE_SECONDS, KREDO_CARTRUST_PDF_HOSTS, CARTRUST_COST_ZAR | Auth, replay lease, allowed PDF hosts, status reconciliation |
| OutVIN | services/outvin_client | OUTVIN_API_BASE, OUTVIN_USERNAME, OUTVIN_PASSWORD | Explicit not-configured behavior |
| BMW | services/bimmervin_client | BIMMERVIN_API_BASE, BIMMERVIN_CLIENT_ID, BIMMERVIN_CLIENT_SECRET | Credential and paid lookup control |
| Mercedes | services/mbtools_client | MBTOOLS_API_BASE, MBTOOLS_API_KEY | Provider-specific response validation |
| Market listings | services/live_listings, market_listings | LIVE_LISTINGS_ENABLED, MARKET_LISTINGS_STORE | Reading and retaining separately authorized; default store off |
| Email | notifications (Postmark or SMTP), core/util, notify_outbox | The cockpit's sealed provider settings or POSTMARK_SERVER_TOKEN / the SMTP set, EMAIL_FROM_ADDRESS, EMAIL_FROM_NAME, SUPPORT_EMAIL | Durable delivery and retries where queued |
| WhatsApp | core/saved_searches | WHATSAPP_TOKEN, WHATSAPP_PHONE_NUMBER_ID, WHATSAPP_TEMPLATE | Approved template, skipped/logged if unconfigured. The app offers it only when it is set up and the dealer has a usable number (#1613) |
| SMS | scan links | The BulkSMS token set up in Cockpit > Notifications (#1610) | Scan link shown if unavailable |
| Push | push_direct, web_push | FCM_SERVICE_ACCOUNT_FILE, APNS_KEY_FILE/KEY_ID/TEAM_ID/BUNDLE_ID/SANDBOX, WEB_PUSH_VAPID_PRIVATE_KEY/CONTACT | Device preferences and scoped payload |
| AI adapters | services/ai_guard, ai_settings, ai clients | OPENAI_API_KEY, ANTHROPIC_API_KEY, GEMINI_API_KEY/GOOGLE_API_KEY, AI_TOKEN_ENCRYPTION_KEY, AI_LIMIT_USER_HOUR/DEALERSHIP_HOUR/TOTAL_HOUR | Quota, guarded outputs, explicit provider configuration; no commercial personal subscription mode |

Railway name evidence and defaults in [configuration register](configuration-register.md); provider contracts, secrets, prices and actual enablement not verified. Do not call paid providers to test documentation.

## 3. CarTrust callback protocol
```mermaid
sequenceDiagram
 participant P as Provider
 participant A as Callback route
 participant D as Delivery store
 participant S as PDF fetcher
 P->>A: Signed timestamp and JSON body
 A->>A: Source, size, signature, freshness and JSON checks
 A->>D: Claim delivery with lease and dedupe
 A->>S: Fetch allowed report host
 S-->>A: Validated PDF or failure
 A->>D: Apply fenced update and mark delivery
 A-->>P: Acknowledge or retry status
```
Code constants: default callback age 900 s; retention 2 × age + 300 s; lease 120 s; body max 1 MiB; JSON depth 32; PDF whole download timeout 30 s; certificate retry max 8; lease margin 20 s. Missing callback secret refuses 503; legacy signatures ignored in production. Header names configurable; no HMAC skip in commercial environment. Apply newer data only with current fence; do not blindly retry a paid order whose status is unknown. Review signed timestamps, provider reference mapping, duplicate callbacks, unmatched deliveries, download host allowlist, invalid content and retry/dead status. Test sources test_cartrust_callback, test_cartrust_callback_hardening, test_cartrust_at_rest, test_paid_lookups, test_outvin_not_set_up, test_market_listings, test_live_listings_limits.


### Report content during recovery (14 December 2026, #358 and #364)

The recovery path reuses the report storage validator for inline callback payloads, ownership summaries and files. It covers submission reports, standalone orders and unmatched callbacks both live and inside a trash bundle. Legacy clear content passes through the existing minimisation rules before sealing. Verification failures keep the source unchanged. The process performs no report orders, downloads or new billable checks. Object references remain intact and need separate storage verification before retiring any key.

## 4. Supplier identity, concurrency and accounting

[services/kredo_client.py](../../backend/services/kredo_client.py) lazy singleton; KREDO_BASE_URL default https://api.kredo.co.za, API_KEY/USERNAME/PASSWORD required (actual secrets withheld). Auth POST private/client/user/auth needs x-api-key and credentials; subsequent calls both key and authorizationToken. Assumes 2h token TTL, refresh buffer300s, HTTP timeout60s. Single-active-token semantics: local asyncio lock double-check; on401 force refresh only if rejected token still current, retry once. Other upstream errors mapped through KredoAPIError; do not retry arbitrary billable requests indiscriminately. Multiple processes can invalidate one another's token: distributed coordination required before HA. No token/headers in logs. Upstream bodies still need sanitized mapping; vendor contract and actual account limits not verified.

TU route pre-submit lookup user/dealer/vehicle-bound, quote24h, future skew120s, standard G, the newest guide that is out (#1593); 40 fresh/hour per user default, local dedupe lock and reuse from persisted logs, not global cross-replica budget. See [workflow](workflow-architecture.md). Partner VIN API distinct high-entropy API key SHA256 lookup, per-client IP/rate limits, bill on successful cache hit too; partner audit ledger best effort and zero rate mismatch documented in [API](api-architecture.md). Report/order retries must reconcile provider order identity, charges and state before replay; do not test live paid calls in CI.

## 5. Market listing outbound and retention contract

[services/live_listings_net.py](../../backend/services/live_listings_net.py) approved HTTPS hosts by site and purpose (page, fetch, image); no arbitrary user URL, trust_env=False, max2 same-site approved redirects, every hop counted. Response body cap4MiB, semaphore2/site, total600 outbound hops/hour/process, per user fresh30/600s, dealership90/600s, tracked identities bounded pruning5000. 403/429/503 -> pause site, honor Retry-After seconds/date with cap24h/default600s, no further hop after refusal. These are local limits not provider quota or permission to scrape. Respect separate data-source contractual permissions, do not circumvent refusal. LIVE_LISTINGS_ENABLED and MARKET_LISTINGS_STORE both needed for persistent trend data; default store off, cache hits/link-only no persistence. External host/permission/limits are source-defined not live confirmation.

**Diagnosing marketplace pauses (#1667)**

Check the market worker's timestamped container logs for `market_http` at the start of the pause. The dealer API can return HTTP 200 while a source is unavailable. A 403 means forbidden, 429 means rate limited and 503 means unavailable. None alone identifies an IP rule. The signal field records an explicit challenge or CAPTCHA header when recognised. A missing signal does not rule out filtering. The retry flag reports header presence, including invalid values. Pause seconds show the requested delay after validation, before attempting shared storage. A zero here means this status requests no pause.

An explicit challenge on HTTP 200 or an approved redirect produces `reason=provider_challenge`. Ordinary successful responses and approved redirects stay quiet. A redirect to a disallowed address produces `redirect_rejected`. A third redirect produces `redirect_limit` if its address is approved. A challenge on a failed response appears in the same warning as the failure. No redirect destination is logged.

Use UTC time, provider, verified outbound IP at that time and any validated Cloudflare Ray ID or UUID request ID to ask the provider for the matching decision. `market_transport` records a transport exception class separately. No URLs, response text, cookies or raw exception messages are added. The standalone worker adds a masked console handler for network warnings if its only handler queues records in memory. Container retention determines availability. Respect existing pauses and request budgets.

```mermaid
flowchart LR
 A[Authorized search] --> B[Fresh-search budgets]
 B --> C[Approved site requests]
 C --> D[Bounded response parsing]
 D --> E[Dealer response]
 D -->|Fresh successful and store enabled| F[Bounded background storage]
 F --> G[(market_listings)]
 H[Eligible open car searches] --> J[(market_searches)]
 J --> K[Daily bounded recheck]
 K --> C
 G --> L[Retention sweep]
```

[market_listings.py](../../backend/services/market_listings.py) keyed (source,listing_id) unique, one transaction/advisory lock per advert; merge newer observation only, failure/cancel rollback advert, background store max2, deadline60s. Price/mileage history only changes, cap50; submission_ids last20; probable cross-site vehicle fingerprint (mileage band20,000km) not authoritative identity. Vehicle facts, area and link only, no seller/photo/notes. gone only complete successful own-search absence and unseen>=14d; unobserved not gone. Retain unseen730d (owner confirm policy); deletion batch500, regardless store switch. Daily recheck while deal_open, max18 searches/pass, examine100, page25, job budget20/10min; economy daily shared wake. No exact whole-site coverage or sale inference. Persisted listings/searches excluded ordinary audit hook intentionally; separate metadata and job evidence. Verify stale observations, duplicate advert, partial read, rate refusal, disabled store, retention and background cancellation.

### Model identity and simultaneous catalogue reads (#982)

Advert matching checks the entire model segment and allows a numeric generation suffix (#876). Corolla and Corolla Cross remain distinct. Drive selection uses the submission's stored code or complete make, model and derivative. All matching specifications must agree. Overlapping readers for the same account and car share one lookup, capped at 64 tracked identities. Additional distinct searches use the normal lookup. Cancellation removes only the departing caller until none remain.

## 6. Adapter inventory and maintenance boundary

| Adapter | Source | Integration responsibility / failure |
| --- | --- | --- |
| Kredo | [kredo_client.py](../../backend/services/kredo_client.py) | Auth/token lifecycle, values/reports; 401 retry once |
| TU | [tu_valuation.py](../../backend/services/tu_valuation.py) | Quote canonical identity, freshness, reward |
| CarTrust | [cartrust_store.py](../../backend/services/cartrust_store.py), [cartrust_files.py](../../backend/services/cartrust_files.py) | Sealed callback and supplier PDFs, migration and file refs. `reseal` moves a report file to a new encryption key without asking the supplier again (#1499) |
| Ownership derivation | [cartrust_ownership.py](../../backend/services/cartrust_ownership.py) | Derive permitted ownership history; no raw supplier output to blind agent |
| OutVIN | [outvin_client.py](../../backend/services/outvin_client.py) | Factory data adapter; separate partner accounting. For partners, one paid call per VIN at a time, a definite "no data" kept 7 days and an outage never kept (#1459). A failed lookup's log line gives the reason in our own fixed words, or the error's type; for a 429 it says whether the vendor named a quota or too many requests, and the seconds to wait when it gives a plain number. The vendor's own text is never logged (#1575). After a failed or empty answer a dealer's order for the same VIN is not sent again for five minutes; it gets the same answer (#1579). Partners are never answered from that hold, so each of their recorded supplier calls is a real one. The hold is in the server's memory, so a restart ends it. The makes it covers are our copy of the supplier's list of active brands, read on 29 December 2026. Volkswagen, Audi, Skoda and Seat were still listed on 16 August 2026 and are gone from it, so no report from this supplier is offered for them (#1601). The supplier hasn't confirmed why |
| BMW | [bimmervin_client.py](../../backend/services/bimmervin_client.py) | Manufacturer equipment/vehicle data |
| Ferrari / Porsche | [ferrari_vin.py](../../backend/services/ferrari_vin.py), [porsche_vin.py](../../backend/services/porsche_vin.py) | Manufacturer VIN-specific data |
| Mercedes | [mbtools_client.py](../../backend/services/mbtools_client.py) | Manufacturer data |
| Land Rover | [landrover_osh.py](../../backend/services/landrover_osh.py) | Service history; Chromium runtime dependency |
| AI | [ai_settings.py](../../backend/services/ai_settings.py), [ai_guard.py](../../backend/services/ai_guard.py), [ai_schemas.py](../../backend/services/ai_schemas.py) | Configured provider, bounded validated results; not source of factual guarantee |
| Listings | [live_listings.py](../../backend/services/live_listings.py), [live_listings_net.py](../../backend/services/live_listings_net.py) | Search, safe destinations, budgets and response mapping |
| Email/push | [notify_outbox.py](../../backend/core/notify_outbox.py) | Durable event delivery, at least once |

For each supplier change document exact permitted input fields, credential names/rotation, endpoint purpose and legal processing, timeouts, quotas, concurrency, charge boundary, error mapping, response allowlists, storage/retention, vendor status probe (nonbillable), idempotency/reconciliation and tests. This adapter inventory does not certify every adapter's detailed external contract. Provider documentation/contract values and live credentials deliberately excluded from public Git. Review raw exception paths and logs when adding supplier; ops httpx telemetry doesn't prove all external SDK calls. No new provider transactions initiated.

## Dealer Home lookups (#941)

The [direct lookup](../../backend/routes/market_values.py) checks the same user, dealership,
VIN, registration, mileage, manufacture year, condition and guide period before charging.
The [quote service](../../backend/services/tu_valuation.py) reuses fresh paid answers including
a definite no-match (MSG039) and a recognised vehicle awaiting prices. An upstream failure
is retryable. A reused answer without a valid trade value still cannot be accepted as a price.

TransUnion sometimes returns `TradePrice` and `RetailPrice` as 0 and puts the figures in `EstimatedTradePrice` and
`EstimatedRetailPrice` of the same reply (#1013). The lookup then uses that pair, unadjusted, as the trade and retail,
before and after submission. The lookup log and the car's latest answer record it as `estimated: true`, and the car keeps
`tu_values_estimated` beside the figures: set when a quote is accepted and on each priced lookup, and left as it is by an
answer without a price. A figure that is not a finite positive number counts as no price. A normal price
is never paired with an estimated one. The second price guide stands in only when the reply has neither.
See [supplier call regression tests](../../backend/tests_docstore/test_paid_lookups.py).

## TransUnion's guide month (#1593)

TransUnion prices a car from a monthly guide, and brings the next month's out before the month ends, on no published
day. Until #1593 TradeAPP asked for the calendar month's guide, so late in a month its figures were a month behind other
systems. The owner decided on 28 December 2026 that TradeAPP uses the newest guide that is out, and that only the admin panel
shows which one that is. Paid lookups that day for one car (a 2019 Range Rover Sport 3.0D HSE, 190 kW) gave:

| Guide asked for | Trade | Retail |
| --- | --- | --- |
| November 2026 | R595 400 | R732 100 |
| December 2026 | R589 900 | R726 700 |
| January 2027 | R584 100 | R722 300 |
| February 2027 | None | None |

A guide that isn't out yet answers normally with every price 0, so the lookups find a new one themselves
([tu_guide.py](../../backend/services/tu_guide.py)). From the 20th of a month (`TU_NEXT_GUIDE_FROM_DAY`), a paid lookup
asks for the next month's guide first when nobody has in the last 4 hours. A trade or retail price means it is out, and
every lookup uses it from then on. No price means the same lookup asks again for this month's guide. A paid check always
counts, also when its car has no price in either guide: the next one is 4 hours later. Someone over their hourly limit is
refused before the check is claimed, so they never use it up.

- **Kept.** The month found, when, and when one was last looked for are one row in `operations_settings` (`tu_guide`).
  `guide` is on each answer, logged lookup and quote; `tu_values_guide` is on the car, beside its figures.
- **Never an older price for a new car.** Once a newer guide is out, a logged answer from the older one is not reused,
  and a car can't be submitted with it: the dealer gets the new price first.
- **Cars already loaded** keep the figures of the guide they were looked up in until a person presses Refresh or Look up
  again: a new guide never changes them on its own (owner, 28 December 2026). The admin car page shows its month.
- **Cost.** At most one extra paid lookup every 4 hours for the whole platform, only from the 20th, only while cars are
  being looked up, and none once the new guide is found. It counts against that person's hourly limit. Each fresh or
  reused lookup also reads the one small settings row.

See [the guide tests](../../backend/tests_docstore/test_tu_guide.py).

## The guide price and the adjusted price (#1595)

TransUnion's reply holds the guide's trade and retail, and the same pair adjusted for the car's mileage and condition. The
guide price is the car's value everywhere: dealers see it, covers are compared with it and the valuation is set from it.
The adjusted pair is for admins only (owner, 28 December 2026). It is read by `tu_supplier`, kept as `adjusted` on the
logged lookup and `tu_values_adjusted` on the car, and removed from every reply to a dealer together with TransUnion's
whole answer (`ADMIN_ONLY` in [cover_view.py](../../backend/core/cover_view.py)). For a car looked up before it was kept,
the admin's read takes it from the whole answer on the car, when that is the answer its prices are from.

## Who answers for TransUnion

Today Kredo passes each lookup on to TransUnion. The owner plans to use TransUnion directly in 2027, so
[tu_supplier.py](../../backend/services/tu_supplier.py) is the only module of the lookup that knows who is asked and how
the reply looks. Its `ask` takes the car, the guide month and an optional M&M code, and returns plain figures. The rules
on the variant, the guide month, reuse, acceptance, the hourly limit and one payment per answer never see the supplier.
The module's opening text lists what a new supplier's `ask` must keep. The move itself is not built.

Kredo's name stays in two places that are not rules: the endpoint's address (`/api/kredo/tu-values`) and the `source`
label on a reply, which older versions of the app still use.

## TransUnion by M&M code (#1120)

TransUnion answers MSG039 ("no vehicle code linked") for some VINs, so the car gets no value. It matches others to
another variant than the one the dealer picked. In both cases the [lookup](../../backend/routes/market_values.py) asks
once more with the car's M&M code in the request's `mm_code` field, alongside the VIN and registration. Paid tests on development (15 December 2026) found:

- `mm_code` is the field name TransUnion reads.
- TransUnion values the code it is sent, even when the VIN matches another car. The code is therefore sent only after
  the VIN's own answer, never with every lookup: sending it first would hide a wrong pick. On development, 4 of 20
  valued cars had a chosen derivative different from TransUnion's VIN match.
- TransUnion's codes are 8 digits. The catalogue stores some without their leading zeros, which TransUnion doesn't
  recognise, so the code is padded ([`mm_code_of`](../../backend/services/tu_valuation.py)). A code is 6 to 8
  digits and nothing else: all 53,999 codes in the catalogue are (115 of 6 digits, 12,315 of 7 and 41,569 of 8,
  measured on the local copy on 16 December 2026).

**Another variant (#1591, owner's decision of 28 December 2026).** The VIN's answer names the code it valued. When that
isn't the picked car's code (`_not_its_car`), its prices are another variant's: they are never shown, kept on the car or
accepted as its value, and the car's own code is asked. A 2019 Range Rover Sport 3.0D HSE (190 kW) had been matched to
the 3.0 HSE (250 kW) petrol: R648 800 trade, against R589 900 by its own code. When TransUnion has no price for the
picked code, the car has no TransUnion value. The answer carries `vin_vehicle`, the variant the VIN had been matched to,
and the last step of loading a car tells the dealer. The model warning (#1044) reads it too.

"No car" means a confirmed MSG039 with no trade or retail price, read from either reply shape (`_vin_missed`). A priced
reply without its code, or an empty reply, keeps what the VIN gave and is never asked again by the code.

Cost: a second paid call only for a car with a code whose VIN finds no car, or another variant (7 of the 25 catalogue
cars valued by VIN on development, 28 December 2026). A VIN already answered for the same inputs goes straight to the
code. Stored answers and quotes record `mm_used`, the code asked by. Such an answer
fits only a car with exactly that code: not another code, and not none, so removing the code (manual entry) asks the VIN
again rather than reusing the code's price (`_misfits`). A quote by code values only a car with that code. A car's
earlier "no car" answer, from before it had a code, is asked again once by the code.

Concurrency: the pre-submit lock is by the VIN inputs, not the code, so requests naming equivalent codes, or one with
a code beside one without, take turns and reuse each other's answers. When the VIN missed and the code was asked, the
quote log keeps both paid answers, so a later request without a code reuses the VIN's "no car". A car's lookup checks
the car's code again after waiting on another lookup's claim, and saves the answer only while the car still has the
code it was asked for; otherwise it replies "details changed" (409).

The returned code is checked. TransUnion values the vehicle it resolves, so a reply asked by a code counts only
when its own `VehicleCode`, padded the same way, is the code asked (`answers_its_code`, `_for_its_code`). A reply
naming another code, or none, has its prices and code dropped before anything is shown, stored or logged as a
quote. It is kept as an answer without a price, so it is not paid for again, and the car's last good valuation is
left alone. Only a bounded log line records it, with no figures or codes. Quote acceptance and reuse apply the
same rule to stored rows (`quote_problem`, `_misfits`).

How the car was found is kept with its value: `tu_values_found_by` is `mm_code` or `vin`
([`found_by`](../../backend/services/tu_valuation.py)), written with the last good valuation by a priced lookup
and by submission with an accepted quote. An answer without a price leaves it alone, like the figures. A quote
logged before the code was recorded doesn't say, so the field is left unset. No supplier call is added.
Why the code was used is kept with it, as `tu_values_vin_match` (#1596): the variant TransUnion matched the VIN to, or
its confirmed "no car". When it is empty the reason isn't known, and the admin page claims none. Dealers aren't sent it
(`ADMIN_ONLY`).

Where it was never recorded, nothing says "VIN" (#1182). Submission also keeps `price_found_by` with the
car's set valuation, which later lookups don't change. A reused stored answer or quote from before `mm_used` was
recorded leaves `mm_used` out of the reply. A failed lookup records the code it asked by (`tu_values_failure.
mm_used`, null for the VIN), so the admin's lookup history can say which call failed.

The VIN's own answer is kept before the code is paid for: on the car, without another variant's prices, in the same
conditional write that confirms the request still holds the claim and the car still has that code (otherwise 409 or
503, and no second call); in the quote log for the pre-submit form. If the second call then fails, a retry goes straight to the code and the
VIN is not paid for twice. See
[the regression tests](../../backend/tests_docstore/test_tu_mm_fallback.py).

## Dedicated module contracts

[AI provider controls](ai-processing-architecture.md); [Licence-disc scanning](licence-disc-scanning-architecture.md). See these source-depth references for module-specific configuration, state, APIs, concurrency and acceptance conditions.

### Home analytics data boundary (#941)

The [analytics summary](../../backend/services/home_analytics.py) reads stored submissions
and cover versions. It never requests a guide value or a marketplace report. A customer offer
is the dealer's recorded amount. Neither a trade estimate nor a retail value substitutes for it.
Only explicit cover requests contribute to platform make totals. Public enquiries stay separate.

The dashboard's [owner totals](../../backend/services/home_analytics.py) use stored open
covers and the dealer's latest offer. Clearing an offer suppresses any legacy amount.
The [queue totals](../../backend/core/cover_browse.py) count views for the authenticated
agent within the visible dealerships. Neither request marks a car viewed, starts a
valuation or adds a call to an external service. The Home tile counts (#1476) come from the
same two answers and stored records only. The Give Cover tile uses the queue total, the cars
waiting for this agent's cover (#1493).

## Notification providers (#866, stage 1)

The notification layer (`backend/notifications/`) sends email through Postmark's HTTPS API by default, or through the owner's outgoing mail server over SMTP when an admin picks it (#1127; Railway blocks SMTP below Pro), and SMS through BulkSMS. Each channel sends through one account at a time, installed in the cockpit or taken from the Railway variables, with no automatic failover. The SMTP adapter connects to a checked public address, verifies TLS and calls `MAIL`, `RCPT` and `DATA` separately. The `354` reply to `DATA` is its point of no return. The Postmark adapter checks its server token by reading the server record (`GET /server`) without sending, posts one message per request and holds any request that may have reached Postmark. The BulkSMS adapter checks the token against the account profile without sending. A BulkSMS request that may have reached the provider is held, never repeated. Emails sent at once (`core/util.send_email`) use the same provider (#1297). The scan link's SMS is sent at once through the same BulkSMS settings (#1610).

The Home deal picker reuses the dealer's current summary when switching between the
last 30 days and this month. The server selects earlier completions from the same scoped
submission rows, including archived valuations. The extra rows carry vehicle identifiers,
display fields, completion time and buyer category. They stay outside the shared make cache.

## Covering dealer notices (#873)

The [condition change handler](../../backend/core/condition_covers.py) enqueues push and email
for active recipients at the covering dealership. Keys include submission, revision, cover and
channel. The existing outbox handles delivery after commit and retries without blocking the edit.
The Give cover path uses the submission ID. Email uses the configured public address and omits
the link when that address is unavailable. A fresh inspection never orders a paid report.

## Recon photos and the photo store (#1029)

Recon photos reach private storage when they are added, through the same adapter as car photos. Submitting writes no second copy of them. A photo added and never submitted is removed by the existing sweep after its upload expires, as an unused car photo is. The upload calls no outside supplier.

## Inbound delivery counting (#1050)

The [CarTrust handler](../../backend/routes/cartrust.py) marks a duplicate only when the existing claim and certificate retry path returns a duplicate acknowledgement. The [Lago handler](../../backend/billing/webhooks.py) signals the equivalent result after its transaction. The [source meter](../../backend/core/ops_inbound.py) counts requests to the two registered POST templates once each. The NOC separates rejections, server errors and acknowledged repeats from outbound supplier calls. A 2xx response alone cannot establish that a report matched an order or an invoice changed. Both receivers flag signature verification on request state before validating the payload. A signed malformed delivery affects health. Missing and invalid signatures appear among the unverified rejections. [Integration tests](../../backend/tests_docstore/test_ops_inbound.py) replay both signed payloads through the metrics middleware and read the admin snapshot.

## Days in the live feed (#1063)

No supplier call is added or changed. The days are chosen beside the TransUnion reference on the last step of Submit, and changing them does not ask for a new lookup.

## Title holders beside owners (#1087)

The ownership derivation reads the report PDF's TITLE_HOLDER rows (the bank or finance house holding the title) as well as its OWNER rows, each with its role. No new supplier call: stored reports are derived again from the PDFs already held. The dealer allowlist passes `role` as a closed value; names stay as before and ID cells are still dropped. Title holders alone are not owner evidence: such a delivery keeps the status it would have had without them (populated only from owners in the PDF or JSON), so the owner-details wait (#838) and billing are unchanged, and it never replaces owners already stored. Policy: once owners are on record, a later delivery that lists no owner (title holders alone, or owners only in its JSON) keeps the stored owners, their count and last change, and adds its title holders. The callback leaves such a delivery to the background worker, which reads the stored summary and merges. A delivery listing owners replaces the summary as before; one carrying nothing keeps the existing authoritative no-record rule.

## The TransUnion lookup's estimate (#1126)

A car's TransUnion lookup (`POST /api/kredo/tu-values` with `submission_id`) also answers with `value_estimate`, the
estimate dealers see, worked out from the car after the answer by `core.value_estimate.estimate`. The admin car page's
Look up again takes it from the answer instead of reading the car again: that read can start the market guide's own
supplier fetch when a retry is due. No supplier call is added: one small projected read of the car, after the claim is
let go, for a fresh or a reused answer.

## Provider reads for vehicle cards (#1203)

[Live Listings](../../backend/services/live_listings.py) shares raw results between the compact card and the full popup. Projection follows per-car comparison, leaving the full cached rows intact. Existing provider limits and failure pauses apply. An unavailable fresh provider can still take time to answer.

```mermaid
flowchart TD
  A[Validate submission access] --> Q[Check owner and storage eligibility]
  Q -->|Eligible| S[Remember search]
  Q --> R[Read drive and search with existing budget]
  R --> M[Match against this vehicle]
  M --> C[Select compact or full response]
  S --> F[Finish after attempted save]
  C --> F
```

All three sites are read this way (#1607). A failed eligibility check never starts a search on a forbidden car.

## Ownership report without its ownership section: one automatic re-order (#1114)

A car's report whose PDF has no ownership section at all and whose JSON block says "No Record Found" (`not_included`) gets a `hold` record, written with its delivery in the callback's own transaction. Its next check requires a full 15 minutes inside an open service window; the original order time is not overwritten. On 15 Dec, development's TA-000024 got only the first part of its first order; a re-order returned the ownership part in a second callback about 2 minutes later. So this is the one supplier call the system makes on its own: when the hold is due, one re-order of the same report (`routes/cartrust_reorder.py`, through the same `_kredo_order` call as the dealer's order). The dealer who ordered it, their account, their reach for the car and the car's VIN are checked again just before the call; if any no longer holds, nothing is sent and the report is released with the reason recorded. The report remains available throughout the call; only ownership enrichment remains pending. The state of the re-order is kept on the record and moves one way: claimed (the claim pins the first order's client GUID, the VIN and the dealership), dispatching (one fenced transaction: the claim token, the pinned values, the report still `not_included` with its hold open and the car not retracted are matched on the row as it is then, the dealer is authorized on that locked row, and the hourly slot is reserved, with the off switch read again; written before the supplier is called, with a dispatch token), accepted (the supplier's guid and the second hold, one write fenced on the dispatch token), or skipped, failed or unknown. A claim that never reached the call is dispatched by the next check, through the same fenced step, so a recovered claim cannot send outside the hour's limit. A call with no recorded outcome, or one that failed after it may have reached the supplier, is unknown: the hold closes (also when the owners arrive meanwhile), staff are alerted to reconcile with the supplier, and it is never sent again, because the supplier may already have accepted it and ordering twice pays twice. Recovery and every alert are conditional on the exact state, token and deadline they read. An acceptance that arrives after that is stored as `auto_reorder.late_ack` with a finding and an email, never discarded and never sent again. So is an acceptance whose own write or commit fails (#326 review 3): the guid is kept under that dispatch's own token, and recovery later marks the re-order unknown without losing it. If the commit went through and only its answer was lost, the dispatch token shows the acceptance stored, and nothing more is written. The guid is logged the moment storing fails, and the recovery (read, decide by the token, keep) is retried as a whole, so a read failing in the same outage is retried too; a cancellation (shutdown) runs the recovery, shielded, before it goes on (#326 review 4). The re-order opens every table it and its recovery touch before its dispatch transaction. The staff alert (the marker that it was sent, an admin finding and the email to support) is one transaction, so a failure leaves no marker and the next check sends it. The re-order's callbacks and the first order's late callbacks are both matched to the report (the first by `auto_reorder.first_client_guid`, looked up only for a callback nothing else matched), each order keeps its own signing order, and neither is charged to the dealer. Limits: once per report (claimed on the record), `KREDO_AUTO_REORDER_PER_HOUR` in a rolling hour (default 20, 0 off), counted in the database under a lock so it holds across restarts and replicas, and only from the check job, whose pass reads every due open hold in pages by id, so no older or delayed hold is dropped and none waits for a restart. Cost: at most one extra supplier order per affected report. An unsent claim over the hourly limit waits for the next eligible service hour. Standalone VIN reports open on delivery and retain their 30-minute duplicate guard. Only a car's report is reordered.

## Live listings kill switch (#96)

A security operator can stop listing-site reads from the Operations console (Controls, Live listing searches), for example when a site starts refusing reads. `services/live_listings.enabled()` then answers off whatever `LIVE_LISTINGS_ENABLED` says, and dealers get the existing link to open the search on the site. Releasing it hands control back to the setting. The switch never turns reading on where the setting leaves it off.

## Ownership and push details, 16 December 2026

- A later delivery's title holders added to owners on record (`_keep_known_owners`) keep the newest `MAX_OWNERS` (100) rows, so repeated deliveries can't grow the stored summary (#1094). The admin reports card passes only title-holder rows to the timeline for a record without owners, as the Car Feed VIN view does.
- Plate recovery for an ownership order reads the licence-disc original from the photo store directly; the temporary fallback from before the store is gone (#597).
- That recovery had never worked, because the [reader](../../backend/services/kredo_support.py) treated the stored image as an address to download. It now hands the image to the disc decoder, which tries the barcode first and the paid text reader second (#1459). The VIN the decoder reads beside the plate must not be another car's: `OtherCarsDisc` stops the order before the plate is saved or sent. The decoder removes spaces from a VIN the text reader returns before it checks the format, for the scanner too, so a VIN written in groups still counts. A photo that gives no plate, or another car's, is remembered by its digest, up to 500 in the API process, so a dealer who orders again does not pay for a second read. A reader that is switched off, slow or failing is not remembered. A stored link is fetched only from a host in `IMAGE_URL_HOSTS`.
- The saved barcode text gets the same check (#1493). `_kredo_order` passes the car's VIN to `_extract_plate_from_license_disk`, which raises `OtherCarsDisc` when the text holds another whole VIN. The order stops before the photo is read, so nothing is paid for. The app fills Registration in from the scan, so when the VINs differ a Registration that also appears in the text is refused too, and only a different one is sent. A VIN written with spaces in its own field still counts. Text with no whole VIN gives no verdict. Lists and vehicle pages call the reader without a VIN and show the plate as before.
- A push carries the screen to open (`action_url`). The app opens only the paths in [pushOpen](../../mobile/src/features/notifications/pushOpen.ts). `/vin-reports`, sent with "Ownership history ready", was missing, so that tap opened nothing (#1499). A test now reads every path the server sends and fails when the app doesn't know one.
- Android notifications use the brand green `#22C78A`, the same as `mobile/app.json` (#1075).

## Supplier orders and their named event (#326)

The ownership report order, its automatic re-order and the accident and claim history lookup write `report.ordered` in the same transaction as the stored order or answer. The supplier call stays outside the transaction, so a slow supplier never holds a database connection. A re-order the record has moved past records no event, as before.

## The car's own province (#1558)

The province picked for a car stays inside TradeApp. No supplier request carries it, and the market listings searches don't use it. Repair-cost research still sends the dealership's province, where the work is done.

## Which VIN the accident lookup uses (#1509)

`POST /api/kredo/vin-history` calls the supplier with the car's own VIN only. A request naming another VIN is refused with 400 before the call, because the answer is stored on the car and every report on that car prints it. A stored answer less than a day old is returned instead of a new call, even when a refresh is asked for, so repeated requests can't run up the supplier's bill. A refresh also names the answer it replaces (`seen`), so the same request sent twice never pays twice (#1499). Every request must name the car, an admin's too, or it is refused with 400. An admin sees stored answers only and never causes a call.

## Market tile comparison and reuse (#1302)

After vehicle authorisation, the service overlaps catalogue drive lookup with the site search. Matching still waits for the catalogue result. The site cache retains the full rows for the interactive popup. With card_year the response contains counts by match quality, whole-rand median of exact prices, missing attributes and the range of other matching years. A cancelled consumer releases its lookup without cancelling work needed by another reader. Existing link-only sources, budgets and failure handling remain in force.

## Concurrent pricing requests (#1302)

A request waiting for an active local pricing claim can resume when its owner completes. It rereads persisted state, including the claim, before deciding whether a result can be reused. A claim on another process still uses bounded polling. Reference reads join only while outstanding. Check separate years and conditions, cancellations and retries. Direct quote coordination remains process-local.

## Live listing admission during bursts (#1302)

Authorise the vehicle before starting market work. Two callers can share public search criteria, but each still applies its own vehicle comparison. A warm match needs no new site read. Synchronous searches and joiners together can occupy a quarter of API capacity (50 of 200 by default). The market gate precedes the general gate and shares its five-second admission deadline. Up to 12 searches run at once. Once the process is saturated an account with four outstanding searches cannot add more distinct searches. Duplicate callers can still join an existing search.

The initiating request sets the shared job's queue deadline. A direct search can wait two seconds for admission. Independently loading market tiles can wait up to 20 seconds. Both share a 25-second budget for queue and source work. Check and reserve both budgets before sharing a task. Once admitted the job rechecks the switch and converts the reservations to charges. An expired shortened deadline reports local congestion without caching a site failure. Timeouts before admission spend no outbound request. Cancellation of the last waiter releases the work. A site refusal, pause, exhausted allowance or full queue can still prevent a result.

The security operator can compare queue_wait and queue_full with source_read in market timings. The 429 measurement denotes refused work inside the service. The route may still return HTTP 200 with an unavailable result. Count both. These limits are local to one API process. Larger deployments need shared admission and source allowances before increasing replica count.

## Shared provider limits (#1304)

Shared market workers recheck the database switch and the lease before each authorised hop, including redirects. Two concurrent reads per site and 600 hops per hour apply across the deployment. A worker that is told to stop ends a read under way, and asks again every 5 seconds until its loops have ended (#1539). Shared results exclude seller details and free-form notes, except for Cars.co.za, whose list page already carries them ([#1607](#carscoza-listings-1607-in-review)). The optional trends archive omits photo links and, on queued reads, vehicle associations.

For detailed adverts, [market_queue.py](../../backend/services/market_queue.py) checks each optional photo against the source's HTTPS image hosts on publication and again on read (#1331). AutoTrader uses `img.autotrader.co.za`, WeBuyCars `photos.webuycars.co.za` and Cars.co.za `img-ik.cars.co.za`. The temporary result keeps a printable ASCII URL with a nonempty path, limited to 512 characters after removing the query and fragment. The client checks the host again before displaying the photo. Missing photos cause no extra marketplace search.

## Refreshing saved market searches (#1306)

The scheduler reuses searches an owning dealer opened in the past day for still-open cars, prioritising the oldest checks and grouping identical criteria within a pass. It runs every two hours from 05:00 to 19:00 SAST. Up to two distinct searches per pass share the existing site, global and job-user budgets, for a maximum of 16 scheduled searches per day. Dealer requests remain available overnight. A lease winner publishes to Redis before persisting the approved public projection. An audience-specific match is never reused across requests. No new source access is enabled.

## Comparing repeated advert trims (#1317)

Within one search the service compares each pair of advert and vehicle trim labels once. It still checks each advert’s fuel, transmission and vehicle attributes separately, including when two adverts use identical trim wording. Private comparisons never enter the public snapshot. The full result, wider matches and exact matches preserve the original advert order before summarising. Each narrower set is a subset of the one before it, so identical counts allow those sets to share read-only summary figures for the response. Similar matches keep their own figures.

Compare mixed fuel and transmission results, conflicting body types and different derivatives against the same saved observation. Run the 200 concurrent indexed lookups with the original data and threshold. Expect less benefit from adverts with distinct trims. An uncached external search still depends on provider throughput.

## Optional Cars.co.za search through Apify (#1677)

A full ten-row own-year sample with an exact match completes the search immediately. Smaller samples or those without an exact advert can still widen. The shared counter records a separate daily limit outcome and elects one worker to log the first refusal per SAST day. A refusal while reading wider years keeps the usable adverts and the link. The first search to start a paid refresh waits for it instead of returning the previous prices while it runs.

The Market worker can use [cars_apify](../../backend/services/cars_apify.py) for the Cars.co.za source. The [route](../../backend/routes/live_listings.py) and clients retain the ordinary Market contract. The source is still `carscoza`. AutoTrader, WeBuyCars and the sources permitted for estimates are unchanged. The direct site reader described below remains the default.

The [actor](https://apify.com/davidcastro/cars-co-za-scraper/input-schema) accepts both ends of a year range. Two console trials on 1 January 2027 set both ends to the same year. The 2019 Volkswagen T-Cross returned ten different advert IDs in four seconds and the 2015 Range Rover Sport returned seven in three seconds. These are observations from a free account, with dealer details off. They establish neither ongoing access nor an inventory total. Collection and redisplay rights must be confirmed separately before activation.

1. Reuse the existing authenticated search, per-user and dealership limits, shared queue, request deduplication and worker lease. Resolve split Sport badges for Range Rover and Discovery at the tile, search and estimate.
2. Require the shared queue, a worker credential and a positive daily run limit. Check the lease, operational kill switch, pause and global hop budget before each HTTPS request. Reserve a start in Redis before the POST. The counter expires at midnight SAST. Errors after reservation still consume the slot.
3. POST to the fixed Apify actor at tested build `0.1.7` with newest-first ordering, make, model, minimum and maximum year, and recognised fuel and transmission when known. Omit dealer data, submission IDs and raw trim. The actor runs with limited permissions, details and monitoring off, ten listings at most and a USD 0.20 ceiling. A 16-second run timeout and an 18-second server wait fit within the existing 25-second search deadline. Never replay the POST or follow redirects.
4. Only a successful run for this actor may select the dataset. Fetch an allowlist of public fields from a fixed API origin using a validated dataset ID. Retry a transient dataset transport failure or eligible server error once within the existing deadline. Recheck the lease, budget and pause before that GET. Never retry a refusal. A failed run, conflicting delivery count or unusable response returns unavailable. An empty dataset requires explicit confirmation of zero deliveries. No second provider is contacted on failure.
5. Validate the make and model separately ignoring punctuation and spaces, year, rand price, used, new or demo link path and advert ID. Only agent and dealer rows can show dealership names. Keep a main image on the existing approved host. Discard tracking parameters, duplicate IDs, contact fields and unrestricted notes. The shared matching rules determine exact, wider and similar results. A sample never marks missing adverts as sold or removed. A null site total means the app knows only the returned sample size.

Page loads and scheduled refreshes cannot buy a search. Tiles read existing answers and check nearby years first when there is no site total and no exact match. A sheet can request adjacent years and then, if necessary, the production range. Each uncached range costs a separate reservation. See [contract tests](../../backend/tests_docstore/test_cars_apify.py).

## Cars.co.za listings (#1607, in review)

Cars.co.za was a link only: on 5 December 2026 it refused the development server. On 29 December 2026 it answered the same server normally, so it is now read like the other two sites. If it refuses again, the usual pause applies and the pop-up offers its link. Nothing disguises the server to get around a refusal.

**What is read.** `_carscoza` in [live_listings](../../backend/services/live_listings.py) reads the search page its robots.txt allows, 20 adverts a page and at most three pages: the first, then the others together. The site ignores a fuel filter, so `fits` applies fuel and gearbox. An advert whose own make or model names another car is dropped.

**What an advert says.** The list page already carries the condition grade, the roadworthy mark and the seller's note, so no advert page is opened. `carscoza_advert` keeps those three and the same warnings as AutoTrader: stolen and recovered, rebuilt, or accident damaged. Sellers sometimes type other things as the condition ("Cash only"); only a known grade is kept. The warnings are read from the whole note, which is then cut at 2 000 characters for display (AutoTrader's at 4 000). The card shows Condition and Roadworthy ("Not stated" when the seller left it out), and the note opens with a tap. The site has no field for previous owners or service history.

**The name searched.** The site needs its own spelling, so it has a list of its own, [carscozaCatalogue](../../mobile/src/data/carscozaCatalogue.ts): 75 makes and 624 models, read on 29 December 2026. Only the app needs it: it sends the site's name with each search, and a re-check runs the search as the app sent it. The estimate chooses names on the server, and leaves this site out. 1 353 of the catalogue's 11 990 cars have no name there, because the site has none of them.

**The market estimate does not use it** (owner, 29 December 2026). Many dealers put one car on both AutoTrader and Cars.co.za, and counting both would count that car twice.

**Kept like the other two sites** (owner, 29 December 2026). With `MARKET_LISTINGS_STORE` and `MARKET_LOCAL_READS` on, its adverts have the same price history, saved searches, re-checks and database answers. The history holds no note and no seller. A database answer lasts up to 24 hours and keeps the note without anything that may be a contact detail (`without_contacts` in [advert_details](../../backend/services/advert_details.py)): nine or more digits however they are typed, anything around an "@", and anything shaped like a web address read "[see the advert]". It errs on the wide side, so a figure can go too. When something doubtful is left, the note isn't kept at all. A person's name or a social media name can't be recognised. The shared cache holds the whole note for 30 minutes.

**When a missing advert counts as gone.** For every site, a read proves an advert gone only when all its pages gave the same total and that many different adverts were read. Pages can overlap when an advert moves between them.

**Kept results.** `FEATURE_VERSION` is 4, so each is read again once.

## A model number alone names the trim (#1399)

Mercedes-Benz and BMW name a trim by its number: "E 220d", "320i". Read as trim words, such a derivative has an engine figure and nothing else, and `same_trim` refused every pair without a real trim word. So an E 220d Cabriolet advert never matched our E 220d CABRIOLET exactly: the app's default view (exact, the car's own year) showed nothing, and the adverts only appeared under All adverts. Now, when neither side has a trim word, a three-digit model number ("220", "320", "250C") that is the same on both sides is an exact trim; a different number ("E 200") or an extra trim word on the advert ("320i M Sport") is not. A bare engine size ("1.5") still never names a trim. Fuel, gearbox and body are still checked as before.

## Each site's own names and wording (#1582)

A 2019 Range Rover Sport showed no listings: our catalogue files it under the model "Range Rover", so both sites were asked for that. AutoTrader files no Sports there and WeBuyCars only some. The same fault touched most makes.

**The name searched.** [siteModel](../../mobile/src/features/vehicle/siteModel.ts) picks the model from the site's own list ([AutoTrader](../../mobile/src/data/autotraderCatalogue.ts), [WeBuyCars](../../mobile/src/data/webuycarsCatalogue.ts), both read from the sites on 28 December 2026). The derivative leads, a short table covers the cars whose own words don't say where a site files them, and nothing is guessed: a car the site doesn't list keeps our name and finds nothing. Omoda is a make of its own on both sites, and AMG and Maybach are on AutoTrader.

**The market estimate uses the same names.** The server starts its own searches for the estimate, so [site_names](../../backend/services/site_names.py) applies the app's rules there. Its lists are a copy written from the app's by `siteNamesShared.test.ts`, never by hand. That test and `test_site_names.py` compare both sides on every car in the catalogue file, so neither can change alone. Before, the estimate took the name from whatever search was still kept: with none it asked for the wrong car, and a kept Mercedes-AMG search could be used for a C200.

**Several names for one car.** WeBuyCars files one car under more than one name: a Golf 7 under "Golf 7" or "Golf", some Range Rover Sports under "Range Rover", an Omoda C5 under "C5" or "Omoda", and that under Omoda or Chery. [webuycars_models](../../backend/services/webuycars_models.py) lists them. All the names go in the one search request, and an advert counts only when its name and variant are the car's.

**Engine wording.** Land Rover and Jaguar adverts name the engine by code ("SE TDV6", "D180", "P250") where our catalogue gives its power ("3.0D SE (190KW)"). [engine_words](../../backend/services/engine_words.py) turns both into the same facts: power, cylinders, tune, charging and wheelbase. Two adverts that state different facts are never the same car. For the other makes, a stated power more than 4 kW apart a different number of seats, or a different engine size when both give one now rules an exact match out, and a word that means the same thing ("Auto", "2.0T" beside "2.0") no longer does when only one side says it.

**Kept results.** The advert's facts gained seats and power, so `FEATURE_VERSION` is 3 and each kept result is read again once.

Measured against the same saved adverts (up to about 50 a model, so the figures compare with each other only) for the 7,264 versions sold since 2006:

| | AutoTrader before | AutoTrader now | WeBuyCars before | WeBuyCars now |
|---|---|---|---|---|
| Searched under a name the site has | 6,357 | 6,984 | 6,423 | 6,574 |
| At least one exact match | 1,515 | 2,150 | 1,854 | 1,987 |

The cars left are ones the site had no adverts for that day. `siteNamesCatalogue.test.ts` runs every car in the catalogue file through the names and fails when more of them stop matching. When a site renames a model, update its list and, where the derivative doesn't name it, the table.

## Protected image delivery (#1444)

A signed [display request](../../backend/routes/submissions.py) can resolve the vehicle access fields and matching public WebP entry alongside the session. Permission checks still precede any object read or conditional response. Private positions and legacy media use the dedicated lookup. Blob storage and object names stay unchanged.

## Supplier answers and the light copy (#1459)

Stored supplier answers stay where they were on the car's record: `reports`, the factory specification fields, `tu_values_raw`, `market_analysis`, `tyre_estimate` and `vehicle_insights`. They are left out of the light copy that lists and look-ups read. The trade and retail values a list shows are separate small fields and are in it. An adapter that starts to store a large answer on the car should use one of these fields. A new large field would travel with every list read until the copy is given a new definition. Lists also no longer open the full record, supplier answers included, of a car they leave out (#1444).

## Ownership service hours (#1449)

Both the original and replacement callbacks can supply ownership outside normal hours. Before sending a replacement the job checks the current service window and eligibility. A closed or missed window moves work to a fresh check, with a stable offset under five minutes for each submission to spread the opening load. See the [service calendar and checks](../modules/ownership-hours.md).

## Dealership name on a new valuation (#1499)

[The submission builder](../../backend/services/submission_builder.py) reads the car's dealership once by id and stores its present name on the car. The read is of our own database: no supplier is asked, and nothing sent to a supplier changed.

## Ownership orders for the Trust Report (#1479)

The ownership order record (`reports.kredo_cartrust`) now carries `sections`, which says what the order is for: `ownership`, `finance` or both. One supplier call delivers both, because finance history is the report's title holders (#1087).

- The pick list and the car page's order can add a section to an existing order (`add_sections`), with no supplier call. That write is fenced on the order's status. A section added to a delivered order is charged there.
- A pending order placed again after 24 hours without an answer keeps the sections it was for.
- The callback re-reads `sections` after its completion has locked the row, and charges each section once, finance history only when a bank or finance house is on record. Orders from before this change have no `sections` and are charged as the ownership report.
- The callback no longer enqueues the tyre estimate and recall job. That job runs only when it is picked ([processing](ai-processing-architecture.md)).
- New valuations start with an empty `trust_report_sections` list ([submission builder](../../backend/services/submission_builder.py)). It is a few short codes, so it is small enough for the light copy.
- No new supplier, credential or call.

## At most one paid call per need (#1499)

| Supplier call | What stops a second payment |
| --- | --- |
| Ownership order (car page and VIN Reports) | Our `client_guid` is stored before the call. `never_accepted` ([cartrust.py](../../backend/routes/cartrust.py)) releases an order only when it provably never left (`KredoAPIError.not_sent`: the sign-in or the connection failed) or was refused with a 4xx. Any other failure keeps it for staff |
| Factory options and service history, on a car | The order row is the claim. An answer that couldn't be stored is kept on it and delivered by the next request. A row still processing after 10 minutes is taken over with a conditional update |
| Accident and claims, on a car | The claim per car, the stored answer, and `seen` on a refresh, which must also be of an answer a day old or more. A request without a car is refused, an admin's too. An answer that couldn't be stored is kept on the car's order, with its VIN, and used by the next request |
| Any VIN Reports order except ownership | The `request_id` of one press, and for another press within a day the order already there (a lock per person, report and VIN). The new press belongs to that order for good. An answer that couldn't be stored is kept on the order and delivered by that dealer's next order for the same VIN and report. A row still pending after 10 minutes is taken over with a conditional update |
| TransUnion values | The year is asked for and never guessed. `sure_year` in [vin_match.py](../../backend/core/vin_match.py) accepts a year from the VIN only when it can mean one |
| Any of them, for a car that was edited | A replaced version orders nothing (`refuse_replaced`), and an edit waits while an answer is on its way (`refuse_while_fetching`). Both read under the car's row lock |

A report that matches no order is stored in `cartrust_unmatched_callbacks` with its sealed PDF, and staff are told. It used to be stored without its file.

## Live listings read the car's own year first (#1483)

A site search is capped at 75 adverts (`MAX_PAGES` 3). Over every production year of a busy model the cap cut most of the car's own year: on 23 December 2026, a 2023 Ford Ranger Raptor's 2023–2026 AutoTrader search had 615 adverts, and only 7 of the 63 2023 Raptors were read. [live_listings](../../backend/services/live_listings.py) now reads the car's year first, where AutoTrader returned 55 adverts and all 55 matched as exact. It reads the production years only when that year, and the years beside it, have no exact advert. Trim matching is unchanged. The car's dealership saves that first search for the daily recheck, so the recheck keeps fresh what the screens read first. The market estimate (`estimate_comparables`) reads the car's year first too, owner's decision of 23 December 2026. It uses the adverts within 3 years of that year (#371) only when the year has no exact advert, from one more read of the production years. The estimate's wording is unchanged, since adverts of the car's own year are within 3 years of it. The app's recent search for the same year is reused, with the site's own make and model names.

A less common model has the opposite problem: a 2023 Volkswagen Tiguan Allspace had 7 AutoTrader adverts on 29 December 2026, and 66 across 2021 to 2024. With fewer than 25 adverts in the car's own year, the site is read again for 2 years before to 1 year after (#1603, owner). The answers are put together with the own year whole and first, because a site's cap on one read (WeBuyCars gives 24 adverts) could otherwise drop some of it. The same holds when the production years are read after them. An advert keeps the narrower search that found it, so the daily recheck of the own year can still tell when it is gone.

AutoTrader's dealer rating is each person's own choice (#1604): every seller, 3 stars or more (the start value) or 4 stars or more. On that date the same search gave 83, 66 and 22 adverts. Each rating is a separate search, kept separately. Only reads at 3 stars or more are stored as market history, and the daily recheck and the Market estimate always use 3.

## Advert details in the market listings (#1529)

**AutoTrader.** The search page doesn't carry the previous owners, the service history, the last update or the seller's note. [advert_details](../../backend/services/advert_details.py) reads them from the advert's own page: about 29 KB compressed and 0.4 seconds each, measured on 12 adverts on 25 December 2026. Only a link of the form `/car-for-sale/<make>/<model>/.../<number>` on AutoTrader's own host is ever requested, and the page's data must carry the same advert number. Only those four facts, the warning labels and the service interval leave the module; phone numbers, sales people and everything else on the page are dropped.

- The connection to a site stays open for a minute after a read, so the next advert doesn't set one up again (#1540).
- One read serves every dealer for 24 hours. A failed read is remembered for 2 minutes. Details are kept in memory, or in Redis with the shared worker, and never in the vehicle market database.
- Searches come first. A single process reads one advert at a time, which leaves the site's other slot free. With `MARKET_QUEUE_ENABLED=1` adverts wait in their own list (`adverts-ready`), which the worker opens only when no search is waiting. A worker on an older build never sees that list. No advert is read once half of the hour's 600 requests are used.
- The allowances per person and per dealership are separate from the search budgets, so details never cost a dealer a search.
- A 403, 429 or 503 on an advert page rests the whole site, searches included, as any refusal does.
- `LIVE_LISTINGS_ENABLED` and the live listings kill switch stop these reads and the answers already held.

**Warning labels.** `warnings` reads the seller's note for "Stolen and recovered", "Rebuilt" (or the "code 3" status) and "Accident damaged". Denials, rebuilt engines or gearboxes, and a dealer's own advertising are left out. Each is read clause by clause: a denial holds through the list it starts ("not stolen and recovered, accident damaged or rebuilt"), and one "no" at the end answers the whole question ("stolen and recovered, accident damaged or rebuilt? No"), while "no finance available" or "trade-ins welcome" beside a disclosure leaves its label in place. When in doubt there is no label, so a missing label is not proof of a clean history.

**The list itself (#1565).** With `MARKET_QUEUE_ENABLED=1` a request waits up to 2.5 seconds for its search to come out of the shared queue before it answers `pending`. AutoTrader's first page says how many there are, and pages 2 and 3 are then read together, within the limit of two requests at a time for the site.

**WeBuyCars.** `webuycars_condition` in [live_listings](../../backend/services/live_listings.py) takes the condition grade (1 to 5), the category (Certified, Ready or Note), the service history and the roadworthy issues from the search answer already read, so they cost no request. Results saved for later (`market_snapshots`) carry it too. Those saved before the release that added it did not, and were served for up to six hours, so the cards had no grade or condition. `FEATURE_VERSION` in [market_queue](../../backend/services/market_queue.py) now goes up whenever a kept advert gains a field, and a test fails when a field changes without it (#1540). It covers both stores: `market_snapshots`, and the shared result Redis keeps for 30 minutes, which starts with the version it was made in. A result of another version is read again. The admission script replaces it with the job in one step, so everyone else joins that one read. While the site is paused or a limit is reached, the older Redis result is shown instead of nothing. The site's interactive condition report is closed to automated readers in its robots.txt, and TradeAPP doesn't request it. The search answer says nothing about stolen, recovered or salvage cars: none of its fields did for 121 adverts on 25 December 2026.

## Fewer ways to reach a supplier (#1510)

- The market guide's catalogue and value lookups are no longer endpoints. [kredo.py](../../backend/routes/kredo.py) keeps only the background work that finds a car in the guide and stores its values.
- A VIN report asked for twice within a day by the same person at the same dealership calls the supplier once. The order is looked up under a lock, so two requests at the same moment can't both pay. Before, a request without a `request_id`, or with a new one, paid again.

## Fewer database round trips (#1444)

No supplier is called more or less often. [Home's figures](../../backend/services/home_analytics.py) use only the database. They are four statements instead of six: one read finds both the open cars and the cars whose outcome is still listed, and the cover totals counted for the figures also serve the cars shown.

One search covers at most 15 production years. A version sold for longer, such as the Land Cruiser 79 (2009 to 2026), is searched over the 15 years around the car's own year (`within_limit`, #1499). The listings, the queue's own check and the market estimate use the same limit. Such a search used to be refused.

## No supplier is asked when a car loaded unseen is completed (#1533)

The save values nothing and orders nothing: no call to a valuation, history or market supplier is made, and the stored figures stay. The [server tests](../../backend/tests_docstore/test_unseen_completed.py) fail if it values the car. A result worked out from the earlier details, such as a market estimate, is no longer shown once they change, as for any condition edit ([submission_ai.py](../../backend/routes/submission_ai.py)); the save does not ask for a new one. Notices use the existing push and email providers.

## After the UX check of 25 December 2026 (#1536)

Text added to the ownership report spells the brand "TradeApp". Supplier calls, their claims and their cached answers are unchanged.

## Service intervals (#1569)

How often a car is serviced comes from a list in the app, [serviceIntervals.ts](../../mobile/src/features/submit/serviceIntervals.ts), by make, model, engine and, where a maker changed it, year. Nothing is looked up when a car is loaded, so there is no request, no waiting and no cost. The list was checked on 25 December 2026. It answers 21 483 of the 27 916 cars in the catalogue (77%). For the others the dealer is asked how often the car is serviced, and the dealer can change any figure.

The sources are the maker's own South African pages and booklets first, then dealers and the motoring press. Used-car adverts only benchmark prices; they are not a source for facts about a car (owner, 25 December 2026). When a maker changes an interval, change the rule and its line here together.

| Make | Distance in the list | Source |
| --- | --- | --- |
| Volkswagen | 15 000 km | Maker: [service questions](https://www.vw.co.za/en/owners-services/service-and-parts.html/__layer/layers/service---frequently-asked-questions/master.layer) |
| Suzuki | 15 000 km | Maker: [guide](https://content.suzukiauto.co.za/hubfs/Service%20Maintenance%20Pillar%20Page%20CO%20-%20May%202020/Guide%20to%20extending%20the%20lifespan%20of%20your%20car.pdf?hsLang=en) |
| Isuzu KB, D-Max, MU-X | 15 000 km | Maker: [news](https://isuzu.co.za/newsroom/isuzu-extends-service-plans-by-two-months) |
| Hyundai | 15 000 km; light commercial vehicles 10 000 km; Tucson 1.7 diesel 30 000 km. The booklet doesn't say which group the H-1 and Staria people carriers are in, so the dealer is asked | Maker: [2025 booklet](https://cdn.hyundai.co.za/Hyundai_Service_Passport_-_Passenger_Vehicles_2025.pdf) |
| Kia | 15 000 km | Maker: [manual, petrol engines in South Africa](https://ownersmanual.kia.com/docview/webhelp/doc/af7a2e9f-2fe6-45c3-ba58-4ff01242ce3f/topics/chapter8_4.html). Diesel engines were not confirmed |
| Nissan | 15 000 km; Magnite 10 000 km | Maker: [Magnite](https://www.nissan.co.za/content/dam/Nissan/za/Maintenance/Magnite-Service-Schedule.pdf), [NP200](https://www.nissan.co.za/content/dam/Nissan/za/Maintenance/NP200.pdf). Dealer: [Navara](https://www.group1nissan.co.za/nissan-navara-service/) |
| GWM, Haval | 15 000 km | Maker: [2024 guide](https://www.autocitygwm.co.za/wp-content/uploads/sites/7/2024/09/GWM-South-Africa_Vehicle-Warranty-and-Service-Guide_Jan-2024.pdf) |
| Omoda, Jaecoo | 10 000 km, then every 15 000 km | Maker: [Omoda](https://www.omoda.co.za/owners-guide/warranty), [Jaecoo](https://www.jaecoo.co.za/owners-guide/warranty) |
| Chery | 15 000 km | Dealer: [Tiggo 4 Pro](https://www.group1chery.co.za/chery-tiggo-4-pro-service) |
| JAC T8 and T9, 2.0 turbodiesel | 10 000 km, then every 15 000 km. The T9 of 2024, except the Hunter: 10 000 km, then every 20 000 km. Cars from before 2024: every 10 000 km. The T9 plug-in hybrid has no published figure, so the dealer is asked | Maker: brochures for the [T9, December 2026](https://jacmotors.co.za/wp-content/uploads/2026/12/JAC-T9-Brochure-Spec-Brochure-Dec-2026.pdf), the [Hunter, October 2025](https://jacmotors.co.za/wp-content/uploads/2025/10/JAC-T9-Hunter-Spec-Brochure-Oct-2025.pdf) and the [T8, September 2026](https://jacmotors.co.za/wp-content/uploads/2026/09/JAC-T8-2.0-CTi-Spec-Brochure-Sept-2026.pdf); [change of 1 July 2024](https://jacmotors.co.za/jac-motors-extends-service-intervals/). When the T9 went from 20 000 to 15 000 km wasn't announced: 2025 follows the Hunter's brochure of that year |
| Mahindra Pik Up | 10 000 km, then every 20 000 km | Maker: [S11 brochure](https://www.rolamahindra.co.za/wp-content/uploads/2026/08/20430-Mahindra-Karoo-DC-S11AT-PikUp-Brochure-Nov-2025.pdf). Press, for the S6 |
| Mahindra XUV 3XO | 15 000 km | New-car specification: [cars.co.za](https://www.cars.co.za/newcars/Mahindra/XUV-3XO/1.2T-AX7L/) |
| LDV, MG, BAIC, Changan | 15 000 km | Maker: [LDV](https://ldvsouthafrica.co.za/book-a-service/), [MG](https://www.mgmotor.co.za/service-maintenance-plan.html), [BAIC](https://baicwestrand.co.za/wp-content/uploads/2024/06/BAIC-Warranty-Manual-South-Africa-20221014.pdf), [Changan](https://www.changanmotors.co.za/service-plans/) |
| Subaru, Mitsubishi, Opel | 15 000 km | Maker: [Subaru](https://www.subaru.co.za/owners/maintainence-plan/), [Mitsubishi](https://mitsubishi-motors.co.za/?p=6571) (Triton and Outlander Sport), [Opel](https://opel.co.za/owners.html) |
| Land Rover | About 26 000 km; Si4 petrol engines about 16 000 km; Defender 2.2 diesel 20 000 km | Maker: [interval change](https://www.landrover.co.za/ownership/service-and-maintenance/faq-service-interval-change.html) for 26 000 km. The figures by engine were read in search results of the same site, not on a page. Its [general questions](https://www.landrover.co.za/ownership/contact-us/faq.html) say newer cars work out their own service, so it is a guide |
| BMW | About 15 000 km | Retailer: [15 000 km or 12 months](https://www.cfaomobility.co.za/bmw/blog/bmw-service-plans-maintenance-costs-and-ownership-guide/). The [maker](https://www.bmw.co.za/en/service-portal.html) says the car works it out |
| Mercedes-Benz | About 15 000 km | Maker, other markets: [15 000 km](https://www.mercedes-benz-mena.com/static/pdfs/1-2&3-years-warranty_booklet-ice.pdf), [25 000 km](https://mercedes-benz.com.au/passengercars/services/maintenance.html). [15 000 to 25 000 km](https://www.warrantyextender.co.za/extended-service-plans/mercedes-benz/) is usual in South Africa |
| Audi | About 15 000 km | Maker, not only South Africa: [oil service 15 000 km, inspection 30 000 km](https://emea-dam.audi.com/adobe/assets/urn:aaid:aem:1a4901c1-9a50-41e9-964f-c9b24983dd6f/original/as/MY23_Audi_Service_Intervals_website.pdf) |
| Mini | About 20 000 km | Press: [CAR magazine](https://www.carmag.co.za/news/7-cheapest-cars-in-sa-with-a-maintenance-plan-as-standard/) |
| Toyota | 10 000 km for Hilux, Fortuner diesel, FJ Cruiser, Prado, Land Cruiser 200, Quantum and Etios; 15 000 km for the other cars. The list gives the Land Cruiser 300 the 200's figure. The Land Cruiser 70 and Dyna ask the dealer | Press: [CAR magazine](https://www.carmag.co.za/news/heres-how-toyota-sas-revamped-service-plans-work/), [Corolla Cross](https://citizen.co.za/motoring/2637342/toyota-corolla-cross-video-preview-price-south-africa-2021) |
| Ford | 15 000 km | Press: [Dealerfloor](https://dealerfloor.co.za/dont-underestimate-the-value-of-a-good-service?token=n9) |
| Honda | 15 000 km; CR-V 1.5 turbo 10 000 km | Press: [HR-V](https://www.cars.co.za/motoring-news/honda-hr-v-2022-review/127518/). New-car specification: [CR-V](https://www.car-specs.za.net/honda/cr-v/1-5t-exclusive-cvt-february-2024/) |
| Mazda, Peugeot | 15 000 km | Workshops: [Mazda](https://www.autoworks.co.za/car-services/mazda-service/), [Peugeot](https://www.propeugeotspares.co.za/blog/peugeot-service-schedule-intervals-costs-sa/) |
| Volvo | 20 000 km | Press: [CAR magazine](https://www.carmag.co.za/news/volvo-south-africa-introduces-extended-maintenance-plan-for-new-xc60-models/) |
| Renault, Lexus, Abarth, Alfa Romeo, Foton Tunland, Proton X50, Jeep Wrangler | 15 000 km | Press: [Lexus](https://autoworld.co.za/result/Articles/LEXUS-LC-500-WELCOMES-A-SPEC-CHANGE-IN-SOUTH-AFRICA-2507), [Abarth and Alfa Romeo](https://www.carmag.co.za/news/7-cheapest-cars-in-sa-with-a-maintenance-plan-as-standard/), [Foton](https://topchinesecarbrands.co.za/articles/foton-service-plan-cost-south-africa/), [Jeep](https://www.cars.co.za/motoring-news/jeep-wrangler-2021-review/85087/). New-car specification: [Proton](https://newcars.changecars.co.za/buy/proton/x50-15t/1196). Renault is from reviews of the Duster and Clio |
| Jetour Dashing and X70 | 10 000 km | Dealer: [Jetour](https://williamsimpsonjetour.co.za/news/jetour-after-sales-support/) |
| Electric cars: Audi, Porsche, Volvo 30 000 km; BYD, Mercedes-Benz 20 000 km; GWM 15 000 km | As shown. Any other electric car asks the dealer | Press: [MyBroadband](https://mybroadband.co.za/news/motoring/588676-electric-car-service-problem-in-south-africa.html) |

Some makers also ask for a first check at 5 000 km. Hyundai, BAIC and Changan say the normal services still fall at 15 000, 30 000 and 45 000 km after it, so it isn't listed.

## Where a car was loaded (#1563)

No supplier is called. The position comes from the device: the browser or operating system may use its own maker's location service to work it out. TradeAPP sends it to no one. An admin who presses "Open map" opens Google Maps in a new page with the position in the address.

## Moving people and correcting applications (#1612)

No supplier or outside service is called when a person is moved, or when an application is corrected or reopened. The welcome email of an accepted application goes to the corrected address through the existing outbox. [The submission builder](../../backend/services/submission_builder.py) answers a repeated submit with the first car only at the dealership it was loaded at.

## Revision history

| Date | Version | Change |
| --- | --- | --- |
| 2026-12-09 | 1.0 | Initial living reference; refresh with relevant changes |
| 2026-12-09 | 2.0 | Engineering configuration, implementation and operational verification expanded |
| 2026-12-09 | 3.0 | Source-depth implementation, configuration, sequence/state and failure contracts |
| 2026-12-09 | 3.1 | Cross-referenced dedicated module contracts |
| 2026-12-12 | 3.2 | Inspected dealer Home direct lookup reuse only (#941). |
| 2026-12-14 | #982 | Model identity and simultaneous catalogue reads. Reviewed the changed contract only. |
| 2026-12-14 | 3.3 | TransUnion's estimated trade and retail (#1013). Only that paragraph was checked. |
| 2026-12-14 | 3.4 | Added “Recon photos and the photo store” (#1029). Only this section was checked. |
| 2026-12-14 | 3.5 | Checked dealer Home data reuse for the deal picker (#1017). |
| 2026-12-14 | 3.6 | Covering dealer notices (#873). Checked this change only. |
| 2026-12-14 | #866 | Notification providers for stage 1 (#866). Reviewed the changed contract only. |
| 2026-12-14 | 3.7 | Inbound delivery counting (#1050). Review limited to this change. |
| 2026-12-14 | 3.8 | Signature verification and duplicate telemetry (#1050). |
| 2026-12-14 | 3.9 | Confirmed no supplier call changes (#1063). Only this change was reviewed. |
| 2026-12-15 | 3.10 | Title-holder rows kept from the ownership report (#1087). No supplier call changes. |
| 2026-12-15 | 3.11 | The TransUnion lookup answers with the dealer estimate; no supplier call added (#1126). Only that section was checked. |
| 2026-12-15 | 3.12 | Added “TransUnion by M&M code” (#1120). Only that section was checked. |
| 2026-12-15 | 3.13 | “TransUnion by M&M code”: confirmed misses only, exact code fit, lock by VIN, code guard (review of PR 1122). Only that section was checked. |
| 2026-12-16 | 3.14 | “TransUnion by M&M code”: the returned code must match the code asked; the VIN's miss is kept before the second call; codes are 6 to 8 digits (second review of PR 1122). Only that section was checked. |
| 2026-12-16 | 3.15 | “TransUnion by M&M code”: how the car was found is kept with its value (third review of PR 1122). Only that section was checked. |
| 2026-12-16 | 3.16 | “TransUnion by M&M code”: unknown is never the VIN; a failure records how it asked (#1182). Only that section was checked. |
| 2026-12-16 | 3.17 | Provider reads for vehicle cards (#1203, scoped review). |
| 2026-12-16 | 3.18 | One automatic re-order of a car's report without an ownership section, with a durable hold, state, alert and hourly limit (#1114, review). Only this change was reviewed. |
| 2026-12-16 | 3.19 | Live listings kill switch (#96). Only this section was checked. |
| 2026-12-16 | 3.20 | Ownership timeline cap, plate recovery from the photo store, one push accent (#1094, #597, #1075). |
| 2026-12-16 | 3.21 | Supplier orders record their named event with the stored order (#326). Only this section was checked. |
| 2026-12-16 | 3.22 | The automatic re-order keeps an accepted guid when storing it fails, and treats a lost commit answer as stored (#326 review 3). Only this paragraph was checked. |
| 2026-12-16 | 3.23 | The re-order logs an accepted guid at once, retries the whole recovery, keeps the guid on cancellation, and opens its tables before dispatch (#326 review 4). Only this paragraph was checked. |
| 2026-12-17 | 3.24 | Resend removed: emails sent at once go through the cockpit's email provider (#1297). Only this change was checked. |

## Private cost dashboard · #1169

[Cost sources](../../backend/core/running_costs/sources.py) use a Vercel team billing export, Railway workspace usage grouped by project, Neon project consumption, Cloudflare account analytics and Postmark server sends. AWS Cost Explorer uses a single tagged request only when enabled. The collector retains numeric aggregates and fixed status codes. Cloudflare and Postmark still need a confirmed plan allocation. Screen refreshes read the stored snapshot and incur no provider calls. See the [running costs reference](../modules/running-costs.md) for the data flow, controls and verification steps.


## Inspection provider admission (#1350)

The [voice request](../../backend/routes/inspection.py) includes the language policy and a small set of local closing and navigation phrases (#1556). Guided and Note-Taker modes use their existing audio connection. Personalised sessions include an optional first name or nickname, vehicle year, make and model and speech preferences (#1634). The browser can send the time-of-day salutation as a silent instruction. The voice service receives no separate profile or valuation report request. Translation happens in the final extraction request, with no second supplier, language lookup or automatic retry. Unrecognised descriptions go to manual review. Audio storage and playback stay independent.

Hourly limits count admitted attempts in `ai_usage`. Photo and condition work allows 90 starts per user, 360 per dealership and 1,800 overall. Voice allows 6, 24 and 120 respectively. Photo and condition requests can use two of the four short-request slots. [Live admission](../../backend/services/ava_sessions.py) uses separate shared reservations across workers.

The [live sideband](../../backend/services/inspection_live.py) accepts only a recent explicit repair question for one supported job. It permits up to six distinct delegations per session with one outstanding lookup. The server supplies an aggregate estimate and confidence through the existing live connection without starting a paid search. Video frames travel over a separate optional WebRTC track to the provider. The recording mix remains audio only.


The automatic ownership re-order verification projects only the fields used by derivation and its dispatch fence (including legacy inline PDF where present). Transient verification failures use a persisted 1, 2, 4, then 8 minute backoff, clamped to the original 30-minute ceiling. No backoff authorises a supplier request; a fresh successful derivation is still mandatory.
