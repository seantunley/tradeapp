# External integrations and failure handling

**Living reference — v3.0 | 2026-12-09**  
**Inspected baseline:** [main @ 7f4dd8cc](https://github.com/seantunley/tradeapp/tree/7f4dd8cc5cb00583186e71567c43f6e9a03ce164). Code and repository evidence only; no live configuration or test certification. Proposed controls are explicitly identified. See [maintenance index](technical-reference.md).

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
| Email | core/util, notify_outbox | RESEND_API_KEY, EMAIL_FROM_ADDRESS, EMAIL_FROM_NAME, SUPPORT_EMAIL | Durable delivery and retries where queued |
| WhatsApp | core/saved_searches | WHATSAPP_TOKEN, WHATSAPP_PHONE_NUMBER_ID, WHATSAPP_TEMPLATE | Approved template, skipped/logged if unconfigured |
| SMS | scan links | BULKSMS_TOKEN_ID, BULKSMS_TOKEN_SECRET | Scan link shown if unavailable |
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


## 4. Supplier identity, concurrency and accounting

[services/kredo_client.py](../../backend/services/kredo_client.py) lazy singleton; KREDO_BASE_URL default https://api.kredo.co.za, API_KEY/USERNAME/PASSWORD required (actual secrets withheld). Auth POST private/client/user/auth needs x-api-key and credentials; subsequent calls both key and authorizationToken. Assumes 2h token TTL, refresh buffer300s, HTTP timeout60s. Single-active-token semantics: local asyncio lock double-check; on401 force refresh only if rejected token still current, retry once. Other upstream errors mapped through KredoAPIError; do not retry arbitrary billable requests indiscriminately. Multiple processes can invalidate one another's token: distributed coordination required before HA. No token/headers in logs. Upstream bodies still need sanitized mapping; vendor contract and actual account limits not verified.

TU route pre-submit lookup user/dealer/vehicle-bound, quote24h, future skew120s, standard G current guide; 40 fresh/hour per user default, local dedupe lock and reuse from persisted logs, not global cross-replica budget. See [workflow](workflow-architecture.md). Partner VIN API distinct high-entropy API key SHA256 lookup, per-client IP/rate limits, bill on successful cache hit too; partner audit ledger best effort and zero rate mismatch documented in [API](api-architecture.md). Report/order retries must reconcile provider order identity, charges and state before replay; do not test live paid calls in CI.

## 5. Market listing outbound and retention contract

[services/live_listings_net.py](../../backend/services/live_listings_net.py) approved HTTPS hosts by site and purpose (page, fetch, image); no arbitrary user URL, trust_env=False, max2 same-site approved redirects, every hop counted. Response body cap4MiB, semaphore2/site, total600 outbound hops/hour/process, per user fresh20/600s, dealership60/600s, tracked identities bounded pruning5000. 403/429/503 -> pause site, honor Retry-After seconds/date with cap24h/default600s, no further hop after refusal. These are local limits not provider quota or permission to scrape. Respect separate data-source contractual permissions, do not circumvent refusal. LIVE_LISTINGS_ENABLED and MARKET_LISTINGS_STORE both needed for persistent trend data; default store off, cache hits/link-only no persistence. External host/permission/limits are source-defined not live confirmation.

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

## 6. Adapter inventory and maintenance boundary

| Adapter | Source | Integration responsibility / failure |
| --- | --- | --- |
| Kredo | [kredo_client.py](../../backend/services/kredo_client.py) | Auth/token lifecycle, values/reports; 401 retry once |
| TU | [tu_valuation.py](../../backend/services/tu_valuation.py) | Quote canonical identity, freshness, reward |
| CarTrust | [cartrust_store.py](../../backend/services/cartrust_store.py), [cartrust_files.py](../../backend/services/cartrust_files.py) | Sealed callback and supplier PDFs, migration and file refs |
| Ownership derivation | [cartrust_ownership.py](../../backend/services/cartrust_ownership.py) | Derive permitted ownership history; no raw supplier output to blind agent |
| OutVIN | [outvin_client.py](../../backend/services/outvin_client.py) | Factory data adapter; separate partner accounting |
| BMW | [bimmervin_client.py](../../backend/services/bimmervin_client.py) | Manufacturer equipment/vehicle data |
| Ferrari / Porsche | [ferrari_vin.py](../../backend/services/ferrari_vin.py), [porsche_vin.py](../../backend/services/porsche_vin.py) | Manufacturer VIN-specific data |
| Mercedes | [mbtools_client.py](../../backend/services/mbtools_client.py) | Manufacturer data |
| Land Rover | [landrover_osh.py](../../backend/services/landrover_osh.py) | Service history; Chromium runtime dependency |
| AI | [ai_settings.py](../../backend/services/ai_settings.py), [ai_guard.py](../../backend/services/ai_guard.py), [ai_schemas.py](../../backend/services/ai_schemas.py) | Configured provider, bounded validated results; not source of factual guarantee |
| Listings | [live_listings.py](../../backend/services/live_listings.py), [live_listings_net.py](../../backend/services/live_listings_net.py) | Search, safe destinations, budgets and response mapping |
| Email/push | [notify_outbox.py](../../backend/core/notify_outbox.py) | Durable event delivery, at least once |

For each supplier change document exact permitted input fields, credential names/rotation, endpoint purpose and legal processing, timeouts, quotas, concurrency, charge boundary, error mapping, response allowlists, storage/retention, vendor status probe (nonbillable), idempotency/reconciliation and tests. This adapter inventory does not certify every adapter's detailed external contract. Provider documentation/contract values and live credentials deliberately excluded from public Git. Review raw exception paths and logs when adding supplier; ops httpx telemetry doesn't prove all external SDK calls. No new provider transactions initiated.

## Dedicated module contracts

[AI provider controls](ai-processing-architecture.md); [Licence-disc scanning](licence-disc-scanning-architecture.md). See these source-depth references for module-specific configuration, state, APIs, concurrency and acceptance conditions.

## Callback acknowledgement is separate from purchase retry

Source-verified at `8d65a2cb55aa2265a755c1530d5de4ee97139d50`:
[`cartrust_callback`](../../backend/routes/cartrust.py) bounds declared and actual body
size before signature and payload handling. Delivery claims use a lease; an already
applied callback returns a duplicate acknowledgement, while a competing claim can
return 503 so the provider retries the delivery. The apply transaction and certificate
retry have separate paths: a report can be applied while certificate retrieval still
needs retry. An unmatched early callback is not treated as proof that an order failed.

`_download_pdf` disables redirects, validates approved hosts and enforces a whole-download
deadline as well as byte limits. Treat URL metadata, a successful HTTP status and valid
PDF content as separate checks. Do not expand the host allowlist to arbitrary callback
URLs to resolve an operational failure. Supplier PDF content is sealed by the storage
layer; raw responses and signed URLs must not enter documentation or diagnostics.

An operator handling a stuck report should inspect authorized order/delivery status,
current lease/fence, report-versus-certificate availability and sanitized failure class.
Reconcile the existing paid order before ordering again. The callback retry contract
does not grant permission to repeat a billable provider purchase. Live account quota,
contract and provider retry behavior remain outside this source-only review.

## Revision history

| Date | Version | Change |
| --- | --- | --- |
| 2026-12-09 | 1.0 | Initial living reference; refresh with relevant changes |
| 2026-12-09 | 2.0 | Engineering configuration, implementation and operational verification expanded |
| 2026-12-09 | 3.0 | Source-depth implementation, configuration, sequence/state and failure contracts |
| 2026-12-09 | 3.1 | Cross-referenced dedicated module contracts |
| 2026-12-09 | Governance review | Added source-specific execution/failure evidence; independent depth acceptance remains pending (#790) |
