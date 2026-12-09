# Cloudflare edge and R2 — live configuration snapshot

**v1.0 | 2026-12-09 | Read-only provider observations | Development**. Related: [hosting snapshot](hosting-configuration-2026-12-09.md), [security architecture](security-architecture.md), [media architecture](media-architecture.md), [performance architecture](performance-architecture.md). No provider setting changed.

## Traffic topology

```mermaid
flowchart TD
  U[Browser / PWA] --> W[tradeapp-test Worker v12]
  W -->|Non-API paths: recorded routing design| V[Vercel frontend]
  W -->|API paths: recorded routing design| R[Railway API]
  R --> N[(Neon PostgreSQL)]
  R -.->|R2 configured per operator; verification pending| B[(tradeapp-dev-media)]
  W --> L[Workers logs and traces]
```

The Worker deployment is verified; route logic is based on the recorded design and deployment annotation, not fresh script-content inspection. Custom domains and zones returned empty. No claim that zone WAF rules or origin enforcement have been independently tested.

| Setting | Observation |
| --- | --- |
| Worker | tradeapp-test |
| Account subdomain | infrastructure-040 |
| Worker hostname | tradeapp-test.infrastructure-040.workers.dev |
| workers.dev | enabled |
| Preview URLs | disabled at script subdomain level |
| Custom domains / zones | empty lists in connected account |
| Deployed version | 12, 59b3c574-e9db-495b-bf90-f23cf7ab42de |
| Traffic | 100% on version 12 |
| Deployment ID | efb84d1a-8c93-40db-bbea-3e6b87b4ef6e |
| Deployment date | 2026-12-09 07:50:23 UTC |
| Compatibility date | 2026-12-03 |
| Compatibility flags | empty |
| Runtime usage model | standard |
| Placement | empty/default |
| Modules / handler | modules, fetch |
| Worker assets | none |
| Tail consumers / logpush | none / false |
| Observability | enabled |
| Log sampling / persistence | 100%, true |
| Invocation logging | enabled |
| Traces | enabled, 5% sample, persistent |
| Issues | enabled |
| Query string redaction | enabled |

## Binding inventory (deployed version)

| Binding | Type | Namespace | Configuration |
| --- | --- | --- | --- |
| API_RATE_LIMITER | ratelimit | 1001 | 300 per 60 seconds |
| AUTH_RATE_LIMITER | ratelimit | 1002 | 10 per 60 seconds |
| SENSITIVE_RATE_LIMITER | ratelimit | 1003 | 5 per 60 seconds |
| TRADEAPP_ORIGIN_SECRET | secret_text | — | present; value not read |
| VERCEL_PROTECTION_BYPASS | secret_text | — | present; value not read |

Limits apply to a key as selected by Worker code; not a global capacity guarantee. Confirm keying, path classification, distributed enforcement and error response in source and tests. Secret values belong in secret storage, not Git. Rotate origin credentials in coordination with Railway and Vercel; do not remove a working deployment before validating replacement.

## Cache and version rollback

Deployment annotation for v12: hardened hashed public asset caching, preservation of private origin cache policy, isolated old cache entries, cache errors non-fatal. Previous v11-era deployment (version UUID e2f3755b-b43f-444b-9aac-25453829e6df; version number not independently queried) on 2026-12-08 11:45:36 UTC annotated PR #360: cache immutable hashed app files; HTML and sw.js revalidate; everything else no-store. These are recorded deployment intents, not verified execution semantics. Validate authenticated responses never enter shared cache, service worker upgrades, error fallback, cookie behavior and rate-limit responses before claiming conformance. Rollback only after compatibility review of frontend/API and credential state. Record version ID, traffic split, verification and rollback owner.

## R2 evidence discrepancy

- Operator-confirmed bucket name: tradeapp-dev-media.
- Railway reports configured variable names R2_BUCKET, R2_ENDPOINT, R2_ACCESS_KEY_ID, R2_SECRET_ACCESS_KEY and MEDIA_STORE; values redacted. Effective media store and endpoint/account/jurisdiction not verified by variable presence.
- Connected account default R2 list returned success with zero buckets on repeated requests. Direct GET by exact bucket name returned HTTP 404 / Cloudflare code 10006; lifecycle and managed/custom-domain lookups returned the same.
- R2 API supports a cf-r2-jurisdiction header; current connection request interface does not expose arbitrary headers. A jurisdiction-specific bucket, different account or authorization scope may explain the discrepancy. Do not infer deletion or create a replacement.
- Confirm actual account, jurisdiction, bucket location, effective private access, public domains, lifecycle, CORS, object count/size, retention and backup policy using dashboard or jurisdiction-aware read-only API. Verify upload/read/delete with designated non-customer test object only after approval; no objects read or changed in this inspection.
- For recovery preserve R2 keys, encrypted object bytes, database references and required key material separately. No recovery test performed.

## Outstanding checks

Compare deployed Worker source with repository revision; verify effective origin secret enforcement with safe unauthorized probes and backend logs; independently verify WAF/DDoS configuration (no zone inventory in this connection), TLS mode, cache behavior and R2 settings. No infrastructure changes made. Record provider evidence date separately from code baseline.

Evidence: Cloudflare GET accounts, zones, workers scripts/domains/subdomain/settings/deployments/version and R2 inventory/exact-bucket queries on 2026-12-09. Worker script content and credentials were not retrieved.
