# External integrations and failure handling

**Living reference — v1.0 | 2026-12-09**  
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

## Revision history

| Date | Version | Change |
| --- | --- | --- |
| 2026-12-09 | 1.0 | Initial living reference; refresh with relevant changes |
