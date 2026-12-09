# API architecture and contracts

**Living reference — v2.0 | 2026-12-09**  
**Inspected baseline:** [main @ 7f4dd8cc](https://github.com/seantunley/tradeapp/tree/7f4dd8cc5cb00583186e71567c43f6e9a03ce164). Code and repository evidence only; no live configuration or test certification. Proposed controls are explicitly identified. See [maintenance index](technical-reference.md).

## Layers

```mermaid
flowchart LR
  C[Client api.ts] --> E[Edge]
  E --> M[FastAPI middleware]
  M --> R[Route and dependencies]
  R --> S[Business services]
  S --> D[(Docstore)]
  S --> V[Supplier adapters]
```

The canonical endpoint inventory is [API_REFERENCE.md](../../API_REFERENCE.md); generation source is [gen_api_reference.py](../../backend/scripts/gen_api_reference.py). Do not copy all endpoints into a second catalogue. API families include auth/account, submissions/drafts, covers, stock, dealer groups, reports, operations, partner/public and support. Source of truth for payloads is route signature and model. Client api.ts implements auth transport and response handling. Routes must verify actor and object, validate inputs and preserve failure semantics.

Contract review: record method/path, auth and tenant scope, request and response model, side effects, idempotency, pagination, error conditions and compatibility. 401 authentication, 403 authorization, 429 rate limiting and 5xx dependency/server errors must not be rendered as success. Validate retries for non-idempotent actions rather than blindly retrying. Regenerate reference after contract changes; test old client compatibility. Source: [server](../../backend/server.py), [routes](../../backend/routes/), [models](../../backend/models/), [client](../../mobile/src/api.ts). Actual endpoint versioning policy and external consumer inventory need confirmation.


## 2. Request contract and middleware
FastAPI server mounts api_router and governance/security routers; [API_REFERENCE](../../API_REFERENCE.md) and gen_api_reference.py enumerate paths. JSON requests use application/json except FormData; API client normalizes errors from detail/message, parses raw response fallback, reports network/5xx with sanitized action and request ID. 401 triggers current-session signout only when generation matches; aborted calls do not report as network failures. Do not expose raw stack or vendor response to client.

| Status | Client/server contract |
| --- | --- |
| 400 | Invalid business input |
| 401 | Missing/expired/revoked session or grant |
| 403 | Authenticated but disallowed scope or origin policy |
| 404 | Missing or disabled resource/feature |
| 409 | Concurrent change, accepted quote mismatch, invalid state |
| 429 | Rate limit/security hold |
| 503 | Admission/pool/temporary supplier or readiness refusal |
| 5xx | Server error; report and reconcile unknown writes |
Specific routes may differ; reference OpenAPI and source.

```mermaid
sequenceDiagram
 participant C as Client
 participant A as API
 participant D as DB
 C->>A: Request and auth/acting scope
 A->>A: Validate body, credentials and scope
 A->>D: Conditional write or query
 D-->>A: Commit or error
 A-->>C: Structured response with status
```
Important headers Authorization, X-Session-Transport, X-Dealership-Id, X-Request-Id, Idempotency-Key (where supported); grant path tokens are short-lived, not general sessions. Do not assume every mutation supports Idempotency-Key. GET with side effect requires write permission. Private media ETag revalidates authorization; no public shared API caching.

Config: MAX_CONCURRENT_REQUESTS=200 default, 5 s wait; MAX_REQUEST_BYTES=48 MiB default; DB_ACQUIRE_TIMEOUT_S=10; CORS_ALLOWED_ORIGINS; APP_BASE_URL/PUBLIC_BASE_URL; TRUSTED_PROXY_HOPS; WEB_SESSION_COOKIE; origin mode/secret; EXPO_PUBLIC_BACKEND_URL. API reference generation test test_api_reference and test_api_core, test_api_no_store, test_origin_guard; regenerate contract and test backward compatibility when routes change.

## Revision history

| Date | Version | Change |
| --- | --- | --- |
| 2026-12-09 | 1.0 | Initial living reference; refresh with relevant changes |

| 2026-12-09 | 2.0 | Expanded implementation contracts, configuration and verification |
