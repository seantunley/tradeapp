# External integrations and failure handling

**Living reference — v2.0 | 2026-12-09**  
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

## Revision history

| Date | Version | Change |
| --- | --- | --- |
| 2026-12-09 | 1.0 | Initial living reference; refresh with relevant changes |

| 2026-12-09 | 2.0 | Engineering configuration, implementation and operational verification expanded |
