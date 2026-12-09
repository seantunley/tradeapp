# Application workflows and business lifecycle

**Living reference — v2.0 | 2026-12-09**  
**Inspected baseline:** [main @ 7f4dd8cc](https://github.com/seantunley/tradeapp/tree/7f4dd8cc5cb00583186e71567c43f6e9a03ce164). Code and repository evidence only; no live configuration or test certification. Proposed controls are explicitly identified. See [maintenance index](technical-reference.md).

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
  A->>D: Persist submission and related changes
  A-->>U: Authoritative submission result
```

POST /submissions requires dealer role; an idempotency key protects repeated submit attempts. Inspected vehicles require valid condition ratings and service history; unseen/manual-entry cases have separate rules. Catalogue selection requires verified reference data. Source code describes immediate TransUnion trade value or none, rather than deliberately leaving submissions pending. The frontend must not treat a network timeout as definite failure or success.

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

The diagram is conceptual: bucket and outcome are distinct fields, not one state machine. core.deals computes incoming, priced, archived and retracted buckets. Code defaults: cover-feed eligibility 14 days from submission; archive window 30 days from creation for priced/declined records. Closed, retracted or resubmitting cars cannot take new covers. Invalid dates fail closed for new covers. Lock and re-read eligibility before committing offers; preserve prior version history on resubmit.

| Action | Source | Integrity concern |
| --- | --- | --- |
| Save/delete draft | routes/drafts.py | Owner/context, media lifetime |
| Submit/resubmit | routes/submissions.py | Duplicate request, reference, version |
| Place/decline cover | routes/cover.py | Agent visibility, eligibility, unique offer |
| Record deal | routes/submission_edits.py | Outcome, permissions, audit |
| Transfer/return stock | routes/stock.py | One stock item per submission |
| Mark sold | routes/stock.py | Sale amount and inventory history |
| Admin decline/delete | routes/admin_submissions.py | Authority, trash and audit |

Supplier reports and notification delivery are separate workflows; failure must remain visible. Check duplicate submit, competing covers, expired/retracted records, closed outcomes, group switching, retries and failed supplier responses.

Sources: [submissions](../../backend/routes/submissions.py), [deals](../../backend/core/deals.py), [cover](../../backend/routes/cover.py), [stock](../../backend/routes/stock.py), [drafts](../../backend/routes/drafts.py). Update on state, actor, expiry, eligibility or event changes.


## 5. Detailed route and persistence map
Paths relative to /api; each route must apply its own authorization.
| Action | Endpoint | Persistence / invariant |
| --- | --- | --- |
| Access application | POST /access-requests | access_requests and outbox; not automatic login |
| Admin creates dealer | POST /admin/dealerships | dealerships |
| Admin invites user | POST /admin/dealerships/{id}/users | users, role and home |
| Group membership | PUT /admin/users/{id}/dealer-group | users, live group scope |
| Draft save | POST /drafts | submission_drafts, scoped media |
| Stage photo | POST /photo-uploads | photo_uploads, blob claim |
| Submit | POST /submissions | submissions, media; unique idempotency |
| Resubmit | POST /submissions/{id}/resubmit | old/new version, claim and retraction |
| Cover feed | GET /cover/submissions | sanitized eligible records, exclude own group |
| Offer | POST /submissions/{id}/covers | unique submission/agent pair |
| Feed decline | POST/DELETE /cover/submissions/{id}/decline | cover_declines |
| Reject offer | POST /submissions/{id}/covers/{cover_id}/decline | offer state |
| Outcome | PATCH /submissions/{id}/deal | deal and cover settlement |
| Transfer | POST /submissions/{id}/transfer-to-stock | stock_items, submission backlink |
| Return | POST /submissions/{id}/untransfer-from-stock | stock and submission |
| Mark sold | POST /stock/{id}/mark-sold | sale fields |
| Admin delete | DELETE /admin/submissions/{id} | trash, related records, audit |

## 6. Exact business rules and state boundaries
Four inspected ratings 1–10; service history required; unseen bypasses inspection requirement and clears marked panels. Rounded weighted condition = 30% mechanical + 25% cosmetic + 25% interior + 20% history. Reconditioning total is rounded sum of amount_zar. Panel names unique, state Scratches/Dents/Resprayed/Needs replacing, whole-number paint readings 1–5000 microns. Extras are normalized to known options. Manual entry uses FREETEXT M&M code; catalogue path requires verified catalogue. Registration and manufacture year are distinct.

TU quote freshness 24 h, future skew 120 s, default TU_LOOKUPS_PER_HOUR 40. Accepted quote must match vehicle/user context; invalid accepted quote 409, not silently no-value. Reference counter increments atomically; skip duplicate, TA-prefix; old FB references remain. POST uses unique idempotency key; a retry after unknown response must recover authoritative result, not create a new key.

Resubmit allowed only priced owned record within 14 days of price date, not already retracted, no sold stock. First claim under cover-state lock marks old record retracted/in-progress. Subsequent work builds next -vN reference; error path releases claim. Don't describe entire external workflow as one transaction. Review crash/recovery for intermediate claim state.

Cover amount bounds R1,000–R100,000,000; note max 1000, history cap 50; same agent updates existing offer. Feed expiry 14 days from submission, archived priced/declined after 30 days from creation; list window and outcome not one status. Cover state lock serializes offer, outcome and resubmit claim. No-deal reason vocabulary: Kept it for stock; Sold to a dealer elsewhere; Covers too low; Trade-in fell through; Other. Buyer kinds cover/outside/stock. Stock unique submission_id; stock number application check is distinct from database uniqueness. Inspect failure between multi-step stock updates; don't assert atomicity if not demonstrated.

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

## Revision history

| Date | Version | Change |
| --- | --- | --- |
| 2026-12-09 | 1.0 | Initial living reference; refresh with relevant changes |

| 2026-12-09 | 2.0 | Expanded implementation contracts, configuration and verification |
