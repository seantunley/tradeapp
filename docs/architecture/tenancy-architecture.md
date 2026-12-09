# Permissions and tenancy

**Living reference — v2.0 | 2026-12-09**  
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


## 2. Detailed authorization semantics
| Function | Source behavior |
| --- | --- |
| live | Evaluate active/nondeleted lifecycle |
| dealership_scope | Admin None (all); dealer home; group current live membership |
| attach_group | Resolve selected acting dealership or all view; reject invalid selection |
| in_scope | Whole group reach; used for e.g. no cover on own group |
| owns | Owner scope; group writes only selected dealer; legacy dealer_id fallback only same user |
| recheck_admin | Re-read locked user and current admin role |
| recheck_reach | Revalidate session and current dealership/group on locked rows |
| write_guard | Prepare collections then transaction, dealer advisory lock and recheck |
| require_owner | 403 on unauthorized |
GET with side effect must explicitly specify write=True; not safe merely because method GET. X-Dealership-Id comes from api.ts; untrusted header never grants rights. All view is for read; client may explicitly select record dealership for a write, server checks it.

```mermaid
sequenceDiagram
 participant C as Group manager
 participant A as API
 participant D as Database
 C->>A: Request with selected dealership
 A->>D: Resolve active user and group
 A->>D: Begin transaction and lock dealership scope
 A->>D: Lock dealership rows sorted by ID
 A->>D: Lock user then group as required
 alt Scope or session changed
 A-->>C: 401/403/409/429 according to failure
 else Authorized
 A->>D: Persist action and audit
 A-->>C: Result
 end
```
recheck_reach reads preliminary home then rechecks under locks; if home/role changes meanwhile 409. A suspension/revocation either precedes locked check or waits for existing transaction. Scope/permissions are stored data, not environment variables. Related settings JWT_EXPIRES_IN, ADMIN_SESSION_SECONDS, MFA_TEST_OFF, WEBAUTHN_RP_ID/ORIGINS and cookie flags in security/configuration register. Regional hierarchy not present in inspected baseline; update roles, data model, route checks, lock protocol, access matrix, group selection UI and migrations only when actual implementation merges. Required tests: test_tenancy, test_dealer_groups, test_session_binding, test_admin_staff, test_user_manager, test_sensitive_reads. Test group deletion, removed member, suspended home vs selected site, legacy ownership, demotion during write, direct URL and paid side effects.

## Revision history

| Date | Version | Change |
| --- | --- | --- |
| 2026-12-09 | 1.0 | Initial living reference; refresh with relevant changes |

| 2026-12-09 | 2.0 | Expanded implementation contracts, configuration and verification |
