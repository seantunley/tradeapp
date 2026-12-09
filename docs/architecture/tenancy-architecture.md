# Permissions and tenancy

**Living reference — v1.0 | 2026-12-09**  
**Inspected baseline:** [main @ 7f4dd8cc](https://github.com/seantunley/tradeapp/tree/7f4dd8cc5cb00583186e71567c43f6e9a03ce164). Code and repository evidence only; no live configuration or test certification. Proposed controls are explicitly identified. See [maintenance index](technical-reference.md).

## Scope resolution

```mermaid
flowchart TD
  A[Authenticated account] --> B{Role and current scope}
  B -->|Admin| C[All dealerships subject to route checks]
  B -->|Dealer| D[Home dealership]
  B -->|Group manager| E[Live group dealership IDs]
  E --> F[Acting dealership or all for list]
  B -->|Cover agent| G[Separate sanitized read and offer rules]
  C --> H[Record and action check]
  D --> H
  F --> H
  G --> H
  H -->|Allowed| I[Return permitted fields or write]
  H -->|Denied| J[Refuse]
```

core.tenancy resolves admin scope None; ordinary dealer home; group manager scope from current group and live dealerships. X-Dealership-Id selects acting scope; a forged header is not authority. All-dealership view is not a general write scope. Cover agent cross-tenant reads use separate narrower rules. Regional hierarchy is pending verification, not included in current role claims.

| Test case | Expected |
| --- | --- |
| Ordinary dealer requests other tenant record | Deny unless explicitly sanctioned cover view |
| Group manager acts for unauthorized dealership | Deny |
| Group member removed or suspended | Re-evaluate scope |
| Cover agent attempts arbitrary other-dealer edit | Deny |
| Admin endpoint without admin role | Deny |
| Report/photo access | Recheck entitlement and object scope |

Sources: [tenancy](../../backend/core/tenancy.py), [dealerships](../../backend/core/dealerships.py), [auth](../../backend/core/auth.py), [groups](../../backend/routes/dealer_groups.py). Update permission matrix and negative tests whenever new roles, endpoints or scope semantics land.

## Revision history

| Date | Version | Change |
| --- | --- | --- |
| 2026-12-09 | 1.0 | Initial living reference; refresh with relevant changes |
