# Rewards, referral and voucher ledger architecture

> **Historical baseline — 9 December 2026; not yet re-verified against current main (12 December 2026).** Do not treat this reference as a current deployment or business-rule certification. Reconciliation is tracked in [#909](https://github.com/seantunley/tradeapp/issues/909).

**Living reference v1.0 | 2026-12-09 | source baseline [7f4dd8cc](https://github.com/seantunley/tradeapp/tree/7f4dd8cc5cb00583186e71567c43f6e9a03ce164).** Source review on PR #766; deployed module availability, actual values and runtime outcomes not verified. [Technical library](technical-reference.md). Source defaults are not deployment evidence.

## 1. Boundaries and configuration

Rewards is a per-person points ledger, not dealer subscription billing, a bank wallet or an externally reconciled payment system. [core/rewards.py](../../backend/core/rewards.py), [routes/rewards.py](../../backend/routes/rewards.py), [core/config.py](../../backend/core/config.py), [TU valuation](../../backend/services/tu_valuation.py). The route header's reference to helpers remaining in server.py is historical; current balance/spend/refund helpers are in core/rewards.py.

| Setting / constant | Contract |
| --- | --- |
| REWARDS_ENABLED | Default off, evaluated each call; feature disabled returns 404, earns no new points, hides via app-config features; historical records retained |
| REWARD_POINT_LABEL | TradeAPP Rewards |
| REWARD_POINTS_PER_VOUCHER | 50 points |
| REWARD_VOUCHER_VALUE_ZAR | 500 rand |
| REWARD_VOUCHER_PROVIDER | Takealot |
| Delivery | Admin enters already issued voucher code; push and email via existing notification outbox |
| Storage | reward_ledger, reward_redemptions, users; observed in live catalog |

No external voucher-purchase/payment integration is established by these routes. Do not infer automatic purchase, fulfillment SLA or cash equivalence. Feature-off state is not a migration or ledger deletion.

```mermaid
flowchart TD
 V[Valued submission] --> Q[Durable reward award event]
 Q --> L[(Per-user signed-delta ledger)]
 R[Referral relationship] --> L
 A[Admin adjustment] --> L
 L --> B[Compute balance]
 B --> C[Redemption transaction under user balance lock]
 C --> L
 C --> D[(Redemption request)]
 D --> F[Admin fulfills or rejects]
 F --> L
 F --> O[Notification outbox]
```

## 2. Data model and calculation

| Collection / field | Meaning and invariant |
| --- | --- |
| reward_ledger.id | Unique application entry ID |
| user_id / dealership_id | Individual recipient, dealer attribution where supplied; balance not pooled across dealerships |
| type | earn, referral_earn, spend, refund, fulfill, adjust; other lifecycle types must be checked against actual writer |
| delta | Signed integer points; fulfill zero, spend negative, refund positive; do not mix ZAR |
| submission_id / referral_of_user_id | Award source where present; user referral history is separate from dealership hierarchy |
| redemption_id | Correlation with spend, refund and fulfillment rows |
| note / at / granted_by_admin_id/email | Business reason, UTC time, actor evidence for adjustments |
| reward_redemptions.id | UUID request |
| user_id, user_name, user_email, user_job_title, dealership_id | Request-time snapshot, private contact data |
| requested_email | Delivery address |
| points_cost, voucher_value_zar, voucher_provider | Request-time cost/value/provider |
| status | pending / fulfilled / rejected |
| voucher_code, admin_note, actioned_by_admin_id, actioned_at | Fulfillment/decision details, sensitive |
| requested_at, idempotency_key | Creation time and optional per-user retry key |

ledger_totals iterates whole user ledger with delta/type projection, sums by type, then net. shown_balance clamps negative to zero for display and logs an error: raw ledger can be negative after award removal; do not erase history or silently correct it. API totals are full-ledger, while history lists newest 200 entries each. Referral list filters users.referred_by_user_id/current dealer role, cap500, projects safe display info and dealership names, no email/phone/SA ID returned in referral network. **Per-referee displayed points are computed from capped 200-entry ledger, not lifetime referral totals.** Leaderboard cap1–100 (default20), scans all ledger rows, lifetime calculation counts positive earn/adjust, not every delta or necessarily referral earnings. Treat as specific implemented metrics, not a financial report.

## 3. Route and authorization contracts

All paths prefixed /api, feature gated. [API inventory](../../API_REFERENCE.md).

| Operation | Role / request / result |
| --- | --- |
| GET /rewards/me | Dealer own balance, points threshold, totals, ledger, redemptions, referral network |
| POST /rewards/redeem | Dealer; desired_email optional, expected_user_id optional, Idempotency-Key <=100; returns redemption and balance |
| GET /admin/reward-redemptions | Admin, optional status; newest500, enrich contact phone for fulfillment |
| POST /admin/reward-redemptions/{id}/fulfill | Admin, voucher_code required, optional note; pending-only |
| POST /admin/reward-redemptions/{id}/reject | Admin, optional note/default rejection; pending-only |
| GET /admin/rewards/leaderboard | Admin, ranked current/lifetime lists |
| GET /admin/rewards/users | Admin, dealer selection |
| POST /admin/rewards/grant | Admin, target dealer user, nonzero signed points, reason required |

In the app `/rewards` is the dealer's own balance for a dealer and the cockpit's voucher requests for an administrator, on a phone and in a wide window ([route](../../mobile/app/(app)/rewards.tsx)). The administrators' New Voucher Request push opens that address; it used to open one without a page. The administrator's screen takes points only as a plain whole number, so "1,000" is refused rather than read as 1, and a failed read says so instead of "You're all caught up" (#1499).

User scope is based on current authenticated user; expected_user_id prevents a queued UI request crossing account switch. The optional header is not a substitute for authentication. Verify permissions on admin routes against current account, not UI visibility. No second-operator/step-up guarantee for these actions established in inspected route decorators.

## 4. Atomic redemption and terminal decisions

```mermaid
sequenceDiagram
 participant D as Dealer
 participant A as API
 participant L as Ledger transaction
 participant R as Redemption table
 D->>A: Redeem with stable key
 A->>L: Acquire rewards-balance:user lock
 L->>R: Find prior user and key
 alt Prior same email
   R-->>A: Existing request
 else Prior different email
   A-->>D: 409
 else New request
   L->>L: Sum current balance and check >=50
   L->>R: Insert pending request
   L->>L: Insert negative spend and named event
   L-->>A: Commit
   A->>A: Best-effort admin notice
 end
 A-->>D: Request and balance
```

business_events.change() transaction takes balance lock, trims key/email, rejects missing delivery email or insufficient points with 400. Same key/different email 409; same key/same email returns prior. UUID created once per accepted attempt. Spend and redemption insert atomic; duplicate/retry without a key not guaranteed idempotent. Admin negative adjustment acquires same lock, rechecks balance; all positive/negative adjustments record reason/actor and named event. Initial admin notice occurs after commit, best-effort; request remains in admin inbox if push fails.

```mermaid
stateDiagram-v2
 [*] --> Pending: Debit and request commit
 Pending --> Fulfilled: Pending CAS and zero-delta entry
 Pending --> Rejected: Pending CAS and refund
 Fulfilled --> [*]
 Rejected --> [*]
```

Fulfill: pre-read pending, require nonempty code; compare-and-set pending status inside transaction, loser 409; write code, admin note/time/actor, zero-delta fulfill ledger note with partial code, enqueue stable reward-voucher:<id> push and reward-voucher-email:<id> email, emit rewards.fulfilled. Reject: same CAS, positive refund of stored cost (fallback current constant for legacy), stable reward-rejected:<id> push and named event. Terminal rows cannot be fulfilled/rejected again; pre-read terminal refusal 400. Email contains voucher code, HTML escaped, delivery at least once; acceptance by outbox sender not proof of redemption at retailer. Voucher code stored directly in redemption record, so treat DB/exports/outbox as sensitive; inspect redaction and key handling before claiming encrypted voucher codes.

## 5. Award lifecycle, operations and acceptance

TU valued-car path enqueues reward:<submission_id> in same transaction when price not null and module on; sender and unique source indexes must preserve award idempotency across retries. Do not confuse pending queue with credited points. Review referral creation and deletion/restore behavior against actual writers before changing award policy; source docs do not establish that every referral or reverse award is atomic. Preserve historical ledger rows and redemption source relationships during restore; reconcile outbox and external voucher fulfillment before replay (a voucher could have been issued after restored point).

Operational diagnostic order: check feature flag/app-config, account scope, valued submission, award outbox state, full ledger totals, redemption state, notification delivery and named audit. Never manually edit balance as a cached number; correct through reviewed auditable adjustment where appropriate. Avoid replaying a voucher purchase. Test [test_rewards_module.py](../../backend/tests_docstore/test_rewards_module.py), [test_rewards_races.py](../../backend/tests_docstore/test_rewards_races.py), [redesignRewards.test.tsx](../../mobile/__tests__/redesignRewards.test.tsx), [Rewards screen](../../mobile/src/redesign/rewards/RewardsRedesign.tsx). Require feature-off preservation, concurrent redemption/debit, duplicate key different email, rollback, concurrent fulfill/reject, full-vs-capped aggregation, wrong account, referral privacy, outbox retry, negative raw ledger and restore reconciliation. No new tests executed. See [governance](data-governance.md), [audit](audit-and-logging.md), [background processing](background-processing.md), [billing](billing-architecture.md).

## Redemption lookups after an unconfirmed send (#323)

When a redemption's answer was lost and the lookup for it also fails, the attempt stays unconfirmed and is sent again with the same key, so no second redemption is made. The failed lookup is already reported by `apiFetch`; the code says so (`silent-ok`).

## Reward pushes are personal (#449)

The three reward pushes mark themselves `personal: true`: the admins' new voucher request, the dealer's voucher issued, and the request rejected. They are about the recipient's own points, not a dealership's trading. They go to the recipient wherever they work now, their details open, and the dealer's copy is kept in the alert centre under their home dealership. Every push without this marker must name a dealership the recipient still reaches, or it is not sent (review of #1288; see [notifications](notifications-architecture.md#alert-centre-built-449)).

## Balances on the admin list (#1444)

`GET /api/admin/rewards/users` lists every dealer account; it used to stop at 1,000. PostgreSQL adds up the ledger for the people listed ([rewards](../../backend/routes/rewards.py)), so the ledger itself is not sent to the API. The sum covers a person's whole ledger, as before. The list reads only the account fields it shows. An entry whose points are not stored as a number counts as nothing.

## After the UX check of 25 December 2026 (#1536)

Rewards messages spell the brand "TradeApp". Points, vouchers and the switch are unchanged. Granting points and answering a voucher use the cockpit's one pop-up.

## Revision history

| Date | Version | Change |
| --- | --- | --- |
| 2026-12-09 | 1.0 | Initial source-depth module reference and acceptance criteria |
| 2026-12-16 | 1.1 | Unconfirmed redemption lookups explained (#323). Only this section was checked. |
| 2026-12-17 | 1.2 | Reward pushes marked personal for the alert centre's dealership rule (#449, review of #1288). Only this section was checked. |
