# Application workflows and business lifecycle

**Living reference — v1.0 | 2026-12-09**  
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

## Revision history

| Date | Version | Change |
| --- | --- | --- |
| 2026-12-09 | 1.0 | Initial living reference; refresh with relevant changes |
