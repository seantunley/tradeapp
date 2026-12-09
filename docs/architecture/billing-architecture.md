# Billing, subscriptions and entitlements

**Living reference — v2.0 | 2026-12-09**  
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

## Revision history

| Date | Version | Change |
| --- | --- | --- |
| 2026-12-09 | 1.0 | Initial living reference; refresh with relevant changes |

| 2026-12-09 | 2.0 | Added technical implementation, settings, test and maintenance details |
