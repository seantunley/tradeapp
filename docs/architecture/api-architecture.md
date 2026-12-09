# API architecture and contracts

**Living reference — v1.0 | 2026-12-09**  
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

## Revision history

| Date | Version | Change |
| --- | --- | --- |
| 2026-12-09 | 1.0 | Initial living reference; refresh with relevant changes |
