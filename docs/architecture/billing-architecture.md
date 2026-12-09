# Billing, subscriptions and entitlements

**Living reference — v3.0 | 2026-12-09**  
**Inspected baseline:** [main @ 7f4dd8cc](https://github.com/seantunley/tradeapp/tree/7f4dd8cc5cb00583186e71567c43f6e9a03ce164). Code and repository evidence only; no live configuration or test certification. Proposed controls are explicitly identified. See [maintenance index](technical-reference.md).

**Design register — proposed architecture, not a claim of implemented billing.** Existing report orders and rewards are not a complete SaaS subscription platform.

```mermaid
flowchart TD
  P[Proposed billing provider] --> E[Verified billing events]
  E --> L[Idempotent billing ledger]
  L --> S[Entitlement decision]
  S --> A[Server-side access policy]
  A --> U[Dealer account and usage]
  L --> R[Reconciliation and audit]
```

Before implementation decide tenant versus individual payer, subscriptions versus usage/contract pricing, currency/tax, grace period, manual overrides, refunds, overdue access, protected access to historical records and provider selection. Proposed controls: authenticated webhooks, unique event IDs, ledger reconciliation, explicit entitlement state, audit events, separation between financial status and authentication. Never silently grant or deny unrelated tenant access from an unverified payment callback. Existing [billing removal module](../../backend/core/billing_removal.py), [report orders routes](../../backend/routes/admin_report_orders.py) and [rewards](../../backend/core/rewards.py) require review before designing migration. Update when a billing decision is approved or merged.


## 2. Current removal and trial evidence
core/billing_removal.py uses migration marker billing_removed_v1. It drops legacy dealer_invoices, dealer_payments, deposit_refunds, invoice_allocations, invoice_ledger_findings, invoice_ledger_approvals, finance_approver_changes, company_settings, billing_scheduler; removes invoice/refund counters, billing-only cover_offer/advertising charge rows and duplicate VIN billing rows from report_orders; clears billing fields on submissions, vin_report_orders, report_orders, cover_offers, dealerships and users. Late-held VIN reports become completed; report/vehicle data is retained. This is code behavior, not proof of live marker completion. Migration destructive; validate backups and no stale consumers before restoring older code.

Railway separately lists tradeapp-billing-trial. Main dev service has variable names LAGO_API_KEY, LAGO_API_URL, LAGO_TRIAL_DEALERSHIPS, LAGO_TRIAL_ENABLED, LAGO_WEBHOOK_HMAC_KEY and BILLING_SCHEDULER_INTERVAL_SECONDS; these are absent from baseline backend example. Do not infer values, active provider, deployed integration or remove them without identifying the trial branch. Trial project itself not inspected in this pass.

## 3. Proposed domain contract (not implemented baseline)
| Proposed entity | Required contract |
| --- | --- |
| Billing customer | External customer ID mapped uniquely to dealership/group payer; no accidental cross-tenant merge |
| Plan and entitlement | Versioned price/feature policy, effective dates, owner decision |
| Usage event | Immutable event ID, tenant, event type, quantity, timestamp, idempotency |
| Provider event inbox | Verified signature, unique event ID, ordering and retry metadata |
| Payment/invoice reference | Provider authoritative identifiers, amount in integer minor units, currency, status |
| Entitlement projection | Current access decision, grace/expiry, revision and source event |
| Reconciliation | Expected vs provider ledger, discrepancy, approval and audit |
```mermaid
sequenceDiagram
 participant P as Billing provider
 participant A as Webhook receiver
 participant D as Durable inbox
 participant E as Entitlement service
 P->>A: Signed event
 A->>D: Verify and deduplicate
 D->>E: Reconcile current provider state
 E->>D: Commit projection and audit
 A-->>P: Acknowledge accepted event
```
Decide payer, pricing, VAT, currency, grace, refunds, suspension and historic access before implementation. Do not make authentication dependent on provider reachability; define fail-safe access policy for transient outages and paid irreversible actions. Require immutable idempotency and reconciliation, never rely on webhook order alone. Retain tenant/security checks on any entitlement. Provider API keys, signing secret, base URL and trial switches require isolated secret configuration; final variable names depend on accepted design.

Existing rewards separate: reward_ledger deltas, balance lock rewards-balance:<user_id>, spend in transaction with balance check, refund on reject, negative total logged and shown zero; default REWARDS_ENABLED off, 50 points/R500 voucher. Unique earn/referral and redemption keys documented in DB. This is not a payment ledger. Tests test_rewards_races, test_rewards_module, test_paid_lookups; billing integration needs new webhook replay, out-of-order, timeout, duplicate charge, entitlement scope and reconciliation tests. No commercial billing readiness asserted.


## 4. Removal migration contract (implemented, destructive)

[core/billing_removal.py](../../backend/core/billing_removal.py) explicitly removed billing on 3 December 2026 for third-party redesign. Migration marker billing_removed_v1 in migrations; if exists, returns. It drops only the following billing-owned collections:

| Dropped collection | Previous purpose |
| --- | --- |
| dealer_invoices | Invoice records |
| dealer_payments | Payment records |
| deposit_refunds | Refund records |
| invoice_allocations | Allocations |
| invoice_ledger_findings | Ledger findings |
| invoice_ledger_approvals | Ledger approvals |
| finance_approver_changes | Finance role changes |
| company_settings | Issuer information |
| billing_scheduler | Monthly scheduler markers |

Also deletes counters inv_seq/ref_seq; report_orders charge-only types cover_offer, advertising and rows with vin_report_order_id; changes late_held VIN orders to completed and unsets error; unsets the following fields on surviving collections:

| Collection | Removed fields |
| --- | --- |
| submissions | billing_charge_cents, billing_accepted_at, billable |
| vin_report_orders | billing_charge_cents, billed, late_resolution |
| report_orders | billing_charge_cents, billed, vat_inclusive |
| cover_offers | billing_charge_cents |
| dealerships | wallet_balance_cents, wallet_credits_cents, wallet_usage_cents, wallet_refunds_cents, wallet_updated_at, pay_in_arrears |
| users | agreement_accepted_at, finance_approver |

Marker inserted after removal. Function itself does not establish a single encompassing transaction; verify caller startup/migration context before assuming atomicity. Do not rerun destructively or remove marker to recreate functionality. Reports, submissions, covers and dealer details retained; restoration of pre-removal financial data depends on historical backups (current observed 6h history not evidence of older restore point). Main live catalog lacks these nine dropped tables; no business records were read to establish migration marker. Separate billing trial provider not inspected, so no production subscription entitlement claim.

### Current billable interface distinct from SaaS billing

Partner VIN lookup under /api/partner/v1 is a reseller accounting route. Successful returns including cache hits can record cost_billed_zar in partner_api_calls; failures zero cost. Accounting insert best-effort and no global idempotency guarantee, not an invoice ledger. Current-month usage aggregates UTC month; admin can view per-client summary. Rewards ledger is not payment wallet. See [API architecture](api-architecture.md) for implementation discrepancies including configured zero rate defaulting to 30. Keep partner accounting and future dealer subscription separate until explicit decision.

### Proposed third-party billing acceptance contract (not implemented)

```mermaid
sequenceDiagram
 participant P as Billing provider
 participant W as Webhook ingress
 participant L as Durable event ledger
 participant E as Entitlement projection
 participant A as API guard
 P->>W: Signed event with event ID
 W->>L: Verify signature and deduplicate
 L->>E: Apply versioned subscription state
 A->>E: Evaluate dealership and product entitlement
 E-->>A: Allow or documented refusal
```

Model proposal: dealer billing customer mapping (stable dealership id, external customer id), contract/subscription mapping, usage events (unique stable source event key, event time, integer minor units, currency), provider webhook ledger (unique provider event ID, verified signature metadata, status, retries, timestamps), entitlement projection (dealer/product, effective window, source version, override expiry), reconciliation findings (provider vs local totals). Do not introduce a second authoritative invoice ledger without deciding accounting ownership. No PAN/card details in TradeAPP. Payment processing and tax invoices to be agreed with provider/accounting. Default-deny on unknown paid operation with explicit grace/availability policy, but never inadvertently block access to existing legally required records, security or data export. Record proration, VAT, refunds, cancellation, disputes, retry and stale webhook order semantics. Test failed provider, duplicate/out-of-order webhook, delayed renewal, grace expiry, admin override, group/tenant separation, event replay and audit redaction. Required variables, endpoint credentials and trial topology must be discovered from actual provider implementation; never invent values.

## Dedicated module contracts

[Rewards ledger](rewards-architecture.md); [Advertising placements](advertising-architecture.md). See these source-depth references for module-specific configuration, state, APIs, concurrency and acceptance conditions.

## Revision history

| Date | Version | Change |
| --- | --- | --- |
| 2026-12-09 | 1.0 | Initial living reference; refresh with relevant changes |
| 2026-12-09 | 2.0 | Added technical implementation, settings, test and maintenance details |
| 2026-12-09 | 3.0 | Expanded source-level contracts, exact configuration, failure and validation details |
| 2026-12-09 | 3.1 | Cross-referenced dedicated module contracts |
