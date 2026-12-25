# Public valuation portal and delivery architecture

> **Historical baseline — 9 December 2026; not yet re-verified against current main (12 December 2026).** Do not treat this reference as a current deployment or business-rule certification. Reconciliation is tracked in [#909](https://github.com/seantunley/tradeapp/issues/909).

**Living reference v1.0 | 2026-12-09 | source baseline [7f4dd8cc](https://github.com/seantunley/tradeapp/tree/7f4dd8cc5cb00583186e71567c43f6e9a03ce164).** Source review on PR #766; deployed module availability, actual values and runtime outcomes not verified. [Technical library](technical-reference.md). Source defaults are not deployment evidence.

## Switched off by default (#1459, in review)

No screen of the app uses this module, so it is off unless `PUBLIC_VALUATION_ENABLED` is true. While it is off, every route below answers a plain 404, the admin lead routes too, before anything is read or counted. Stored leads stay in the database.

What changed for the day it is switched on:

- A PDF link is checked before the lead's six photos are read. The first read takes only the reference, status, price date and deletion mark. A wrong token, an unpriced lead or an expired link never loads the photos.
- The link of a deleted lead answers 404.
- The daily limits count an IPv6 visitor by their /64 network ([governance.limit_ip](../../backend/governance.py)).

Before switching it on, the licence disc reader needs the same bot check as the form and a total daily cap. It takes anonymous requests and does paid-for work.

Tests: [test_public_valuation_module.py](../../backend/tests_docstore/test_public_valuation_module.py).

## 1. Isolation and trust boundaries

[public_valuation.py](../../backend/routes/public_valuation.py) anonymous valuation intake uses separate public_submissions collection, not dealer submissions, cover/stock/deal analytics or rewards. Administrator processes leads; public user gets reference and a signed PDF link after pricing. Do not infer dealer login, seller portal account or automatic WhatsApp delivery. Historical module header mentions per-slot photo route; actual mounted decorators reviewed accept photos in submit body and do not include that upload route.

```mermaid
flowchart TD
 P[Public form] --> W[Cloudflare Worker]
 W --> V[Public valuation API]
 V --> T[Turnstile siteverify]
 V --> Q[Phone and IP quota]
 V --> D[(public_submissions)]
 D --> A[Admin lead cockpit]
 A --> K[Kredo market value lookup]
 A --> S[Price and signed link]
 S --> E[Email sender]
 S --> M[Manual WhatsApp handoff]
 S --> PDF[Public PDF route]
 PDF --> B[Bounded PDF builder and seal]
```

| Setting or limit | Meaning |
| --- | --- |
| TURNSTILE_SECRET | Required for APP_ENV production; absent refuses503, local dev bypass logged |
| TURNSTILE_HOSTNAMES | Accepted hostnames; verification refuses empty list |
| TURNSTILE_TEST_BYPASS_TOKEN | Explicit test token; only non-production |
| TURNSTILE_ACTION_PUBLIC_VALUATION | public_valuation; provider action and hostname checked |
| TURNSTILE_VERIFY_URL | https://challenges.cloudflare.com/turnstile/v0/siteverify; timeout10s |
| RL_IP_PER_DAY / RL_PHONE_PER_DAY | 3 each rolling24h |
| Public OCR quota | 20 calls/IP rolling24h, separate bucket |
| PUBLIC_PDF_SECRET | HMAC key, dev fallback only; preserve/rotate deliberately |
| PUBLIC_BASE_URL | Public PDF origin for delivery link |
| REF_PREFIX | FB-P- plus atomic counter, six-digit formatted |
| PDF validity | 30 days after priced_at, not delivery date |

Source defaults not actual provider settings. historically inspected edge implementation general API rate limits apply independently. Current DB names-only evidence cannot prove Turnstile enabled for deployed environment.

## 2. Input and persisted schema

| Input | Contract |
| --- | --- |
| seller.full_name | 2–120 chars |
| seller.phone | 6–20 input, best-effort SA/E.164 normalization; minimum usable length check, not ownership proof |
| seller.email | EmailStr |
| seller.consent_accepted | required true; timestamp/IP recorded, not proof all POPIA obligations met |
| vehicle.year / year_of_production / year_registered | optional 1980–2035; legacy year mirrors registered when one absent |
| make / model / derivative | 1–60, 1–80, optional <=120 |
| VIN / mileage | optional VIN <=17 chars; mileage0–2,000,000 |
| colour/transmission/fuel_type | optional max40/20/20 |
| license_disk_data | optional <=1200 |
| date_of_test | optional string; do not infer robust date parsing |
| condition | overall, accident_damage, damage_notes<=600, service_history; strings not enum-enforced in shown model |
| photos | mandatory front/rear/left/right/interior/dash data-image URLs, each <=6 MiB encoded string |
| turnstile_token | optional model field, production verified; <=2048 nonempty when verification active |
| utm_source/medium/campaign | optional campaign strings |

Persisted id random 24 hex, reference, status pending, seller object with normalized contact and consent_accepted_at/consent_ip, vehicle/condition/photos, price/price_notes/priced_at/priced_by_user_id, delivered_email_at/delivered_whatsapp_at/delivered_by_user_id, created_at, ip_address,user_agent capped400, attribution. Lead contains personal information and original photos; not part of standard photo manifests just because other modules migrated. Actual photo validation checks prefix and string size; do not claim full binary MIME, pixel or image validation. Rate collection stores phone/IP/time, OCR collection IP/time; count then insert is not one guarded quota transaction in inspected implementation, concurrent requests can exceed nominal limit. No explicit submission idempotency header; retries may create new leads/counters or consume quota. Do not expose names, images, contacts or links in documentation.

## 3. Lifecycle and API contract

```mermaid
stateDiagram-v2
 [*] --> Pending: Validated submission
 Pending --> Priced: Admin sets value
 Priced --> Delivered: Email success or WhatsApp handoff
 Delivered --> Priced: Reprice clears delivery flags
 Pending --> Deleted: Soft delete
 Priced --> Deleted: Undelivered only
 Deleted --> Pending: Restore prior pending
 Deleted --> Priced: Restore prior priced
```

Delivered is an admin query bucket, not independent status enum: status remains priced and either delivery timestamp non-null. Deleted marker also orthogonal. Pending/priced/delivered hide deleted; all can include them; deleted list newest500. Repricing resets both delivery flags, last messages/subject/body, updates priced_at (old signed token no longer matches); delivered records are protected against ordinary delete, but repricing clears flags. Delete writes deleted_at/by metadata on existing doc; already deleted idempotent. Restore unsets deleted markers, original price remains. This differs from trash.move_to_trash; no general physical erasure or public lead retention job proved. Admin list reads entire records in inspected branch; review payload/privacy before scaling.

| Path (prefix /api) | Behaviour |
| --- | --- |
| POST /public/license-disk/decode | Anonymous; per-IP20/day separate counter, common decoder |
| POST /public/valuation | Anonymous, consent/photos/phone, Turnstile, quota, allocate ref, insert lead |
| GET /public/valuation/{reference}/pdf?t= | Public bearer link, priced and token and age checks |
| GET /admin/public-submissions?bucket= | Admin pending/priced/delivered/deleted/all, cap500 |
| GET /admin/public-submissions/{id} | Admin details |
| POST /admin/public-submissions/{id}/price | Admin price integer1–100,000,000, notes<=1500; reset delivery state |
| DELETE /admin/public-submissions/{id} | Admin soft-delete undelivered; delivered409 |
| POST /admin/public-submissions/{id}/restore | Admin clear deletion flags |
| POST /admin/public-submissions/{id}/market-values | Admin resolve Kredo identifiers and return status envelope, possible vendor call |
| POST /admin/public-submissions/{id}/deliver | Admin priced lead; selected channels, WhatsApp text10–2000, optional email subject/body |

## 4. Public PDF access and side effects

```mermaid
sequenceDiagram
 participant A as Admin
 participant D as Lead storage
 participant N as Email service
 participant U as Seller
 participant P as PDF API
 A->>D: Price and save priced_at
 A->>A: Compute signed reference and timestamp token
 A->>N: Email if selected
 A->>D: Save outcome fields
 A->>U: Manual WhatsApp via wa.me if selected
 U->>P: GET signed PDF URL
 P->>D: Read current price state
 P->>P: Verify token and age then admit build
 P-->>U: Signed PDF
```

HMAC-SHA256 over reference + "|" + priced_at, first32 hex chars, constant-time comparison as bytes, so a token with characters outside ASCII is a bad token too, not an error (#1510). Lookup unknown404; not priced400; bad token403; age>30d410. Shim adapts public vehicle/seller/photo data into valuation PDF builder, uses common admitted build slots, seal failure500. Link is bearer capability: forwarded URL can expose valuation to another person until expiry/reprice/key rotation. No current user session needed. Redact t query and delivery text, avoid third-party referrer and shared caching. **PDF handler inspected does not explicitly check deleted_at.** An undelivered priced lead soft-deleted with an existing valid token may still be accessible; document as gap requiring negative test, not as verified exploit. Admin get/price/deliver deleted-state conditions must be reviewed too. Turnstile failure400/403/502/503 depending input/upstream/config. Public OCR shim counts before validation and does not invoke same Turnstile check in shown handler; bounded decoder still applies.

Delivery generates signed URL, replaces {{pdf_url}} in text. WhatsApp merely records handoff timestamp and composed message; browser opens link for admin to send manually. No WhatsApp API receipt or seller read proof. Email actually calls send_email, sets delivered timestamp only on successful send and records error otherwise; external send occurs before DB update, no durable outbox or exactly-once guarantee on this path. A retry after partial failure can duplicate external delivery. Review manual handoff metrics and don't report delivered WhatsApp as confirmed recipient delivery.

## 5. Operational acceptance and recovery

Validate public-origin and CORS, Turnstile real allowed host/action in approved test, forged challenge, missing consent, photos and size, normalized phone/quota concurrency, duplicate submit, admin authorization, reprice token expiry, expired/deleted PDF access, partial email failure, manual WhatsApp semantics, delivery/soft-delete race, retention/erase and database restore. Use synthetic contact data; no real supplier charges or messages. Recovery must preserve consent record, original photos, price timestamp and key generations; revoke compromised URL keys, reconcile manual/email side effects and respect deletion after backup restore. Consider explicit idempotency, atomic quota reservations, durable delivery and stricter photo validation as proposals only. See [governance](data-governance.md), [reports](reporting-architecture.md), [security](security-architecture.md), [API](api-architecture.md) and [scan reference](licence-disc-scanning-architecture.md). No live endpoint or provider action performed.

## Error text (#369)

`POST /api/public/license-disk/decode` refuses a payload the decoder model can't accept with a plain 400, "The scan couldn't be read. Try again." It no longer appends the validator's text, which echoed what was sent. The exception type goes to the `public_valuation` log. Test: `tests_docstore/test_error_text_hidden.py`.

## After the UX check of 25 December 2026 (#1536)

The downloaded file is named `TradeApp_Trust_Report_<reference>.pdf`. The link, its secret and the checks are unchanged, so links already sent keep working.

## Revision history

| Date | Version | Change |
| --- | --- | --- |
| 2026-12-09 | 1.0 | Initial source-depth module reference and acceptance criteria |
| 2026-12-16 | 1.1 | Public disc decode refuses a bad payload without echoing it (#369). Only this section was checked. |
