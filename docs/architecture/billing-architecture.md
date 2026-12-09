# Billing, subscriptions and entitlements

**Living reference — v1.0 | 2026-12-09**  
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

## Revision history

| Date | Version | Change |
| --- | --- | --- |
| 2026-12-09 | 1.0 | Initial living reference; refresh with relevant changes |
