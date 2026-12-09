# Cloudflare edge and R2 — live configuration snapshot

**v1.1 | 2026-12-09 | Read-only provider observations | Development**. Related: [hosting snapshot](hosting-configuration-2026-12-09.md), [security architecture](security-architecture.md), [media architecture](media-architecture.md), [performance architecture](performance-architecture.md). No provider setting changed.

## Traffic topology

```mermaid
flowchart TD
  U[Browser / PWA] --> W[tradeapp-test Worker v12]
  W -->|Non-API paths: verified deployed source| V[Vercel frontend]
  W -->|API paths: recorded routing design| R[Railway API]
  R --> N[(Neon PostgreSQL)]
  R -.->|EU bucket corroborated by migration records| B[(tradeapp-dev-media)]
  W --> L[Workers logs and traces]
```

Active deployment version 12 and downloaded Worker script metadata and source are verified (matching version ETag 2dd79bc138b1b9e28f49ea6d7a789f72a96d494adb196ca6b09e895c30b23563). Worker custom domains returned empty; zone read now explicitly returns HTTP 403 with missing zone.read scope. Do not infer absence of zones from an empty inventory. Effective origin enforcement and runtime response behavior have not been tested in this recheck.

| Setting | Observation |
| --- | --- |
| Worker | tradeapp-test |
| Account subdomain | infrastructure-040 |
| Worker hostname | tradeapp-test.infrastructure-040.workers.dev |
| workers.dev | enabled |
| Preview URLs | disabled at script subdomain level |
| Worker custom domains | empty list returned |
| DNS zones | unverified; zone.read permission missing (403) |
| Cron triggers | none returned |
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

All limit bindings use Cloudflare-provided CF-Connecting-IP as the key; general API limit applies to API paths except exact GET/HEAD health paths; extra auth and sensitive limit checks apply to classified POST paths. These are per-key, per-location Worker limits, not global capacity guarantees. Secret values belong in secret storage, not Git. Rotate origin credentials in coordination with Railway and Vercel; do not remove a working deployment before validating replacement.

## Cache and version rollback

Deployment annotation for v12: hardened hashed public asset caching, preservation of private origin cache policy, isolated old cache entries, cache errors non-fatal. Previous v11-era deployment (version UUID e2f3755b-b43f-444b-9aac-25453829e6df; version number not independently queried) on 2026-12-08 11:45:36 UTC annotated PR #360: cache immutable hashed app files; HTML and sw.js revalidate; everything else no-store. Downloaded v12 source confirms the following implementation; live request tests remain outstanding. Validate authenticated responses never enter shared cache, service worker upgrades, error fallback, cookie behavior and rate-limit responses before claiming conformance. Rollback only after compatibility review of frontend/API and credential state. Record version ID, traffic split, verification and rollback owner.

## R2 evidence discrepancy

- Operator-confirmed bucket name: tradeapp-dev-media.
- Railway reports configured variable names R2_BUCKET, R2_ENDPOINT, R2_ACCESS_KEY_ID, R2_SECRET_ACCESS_KEY and MEDIA_STORE; values redacted. Effective media store and endpoint/account/jurisdiction not verified by variable presence.
- Connected account default R2 list returned success with zero buckets on repeated requests. Direct GET by exact bucket name returned HTTP 404 / Cloudflare code 10006; lifecycle and managed/custom-domain lookups returned the same.
- R2 API supports a cf-r2-jurisdiction header; current connection request interface does not expose arbitrary headers. The database evidence below establishes that the EU jurisdiction was used by TradeAPP migration verification, explaining why default-jurisdiction listing cannot verify this bucket. Do not infer deletion or create a replacement.
- Confirm actual account, jurisdiction, bucket location, effective private access, public domains, lifecycle, CORS, object count/size, retention and backup policy using dashboard or jurisdiction-aware read-only API. Verify upload/read/delete with designated non-customer test object only after approval; no objects read or changed in this inspection.
- For recovery preserve R2 keys, encrypted object bytes, database references and required key material separately. No recovery test performed.


## Deployed Worker v12 implementation — source inspection

```mermaid
flowchart TD
  A[Incoming request] --> S{Method and path screening}
  S -->|Rejected| E[400 or 403 no-store]
  S -->|Allowed| R{Exact /api or /api/ prefix}
  R -->|API| I[Require origin secret and CF-Connecting-IP]
  I --> L[General plus relevant POST rate limit]
  L -->|Allowed| H[Strip caller private and forwarding headers]
  R -->|Frontend| C{Eligible anonymous hashed GET}
  C -->|Cache hit passes policy| HIT[Return HIT]
  C -->|Otherwise| H
  H --> F[Fixed HTTPS origin with destination-specific credential]
  F --> P[Manual redirects and response cache policy]
  P -->|Eligible asset| W[Async cache write]
  P --> O[Return upstream response]
  W --> O
```

### Routing and trust boundaries

- API routing is exact case-sensitive pathname /api or startsWith /api/; other paths route to https://tradeapp-dev.vercel.app. API origin is https://tradeapp-api-development.up.railway.app. Client cannot select the origin. Original path/query preserved except private credential-named query parameters removed.
- Screening before either origin: TRACE, CONNECT, TRACK rejected with 403; malformed percent encoding rejected with 400. Screening decodes a copy of pathname up to three times and normalizes backslashes, lowercases and splits segments. Blocks .env and .env.* segments, .git, wp-admin/wp-login.php and phpmyadmin. This is limited Worker screening, not a managed WAF or a replacement for application authentication.
- Caller headers x-vercel-protection-bypass, x-vercel-set-bypass-cookie, x-tradeapp-origin-secret, x-tradeapp-client-ip stripped along with host, forwarded, x-forwarded-for, x-real-ip. Corresponding private query parameters stripped. API receives only Worker-supplied origin secret and visitor IP; frontend receives only Vercel bypass secret. Missing secret or API visitor IP returns 503, no-store.
- Origin fetch uses redirect manual and cache no-store; 101 WebSocket response passes through. Other responses strip private headers; Location pointing at either fixed origin rewritten to public host/protocol, external redirects not rewritten. Origin exception returns 502 no-store. Backend authentication and tenancy remain authoritative. Direct Railway URL is public at network level; app-layer enforce mode must be independently verified, with exact public health exceptions documented in [origin rollout](../cloudflare-origin-rollout.md).

### Rate limiting details

| Classification | Method and paths | Checks |
| --- | --- | --- |
| Health | Exact GET/HEAD /api/operations/live or /api/operations/ready | Exempt from rate limiter, still requires edge secret and visitor IP |
| General | All other API requests | 300/60 s |
| Authentication | POST /api/auth/login, /api/auth/mfa/verify, /api/auth/mfa/enrol/start, /api/auth/mfa/enrol/confirm, /api/auth/passkey/options, /api/auth/passkey/verify, /api/auth/step-up | General and 10/60 s auth |
| Sensitive | POST /api/auth/register, /api/auth/forgot-password, /api/auth/reset-password, /api/auth/change-password | General and 5/60 s sensitive |

Classification decodes pathname, strips trailing slashes, lowercases; exact health exemption is checked before normalization. Sequential bindings fail closed with 503 if missing/error; denied requests return 429 JSON code RATE_LIMIT_EXCEEDED, retry_after 60, Retry-After: 60 and Cache-Control: no-store. Logs record categories and timestamps, not secrets. Shared IPs can share limit budget; do not equate with per-user quota.

### Cache contract

| Response or request condition | Source-defined behavior |
| --- | --- |
| API, non-200, non-GET/HEAD, Set-Cookie | no-store |
| Origin private or no-store directive | no-store; never overridden |
| Static path eligibility | /_expo/static/ with filename ending - followed by 32 hex characters and .js or .css; directory/file characters alphanumeric underscore hyphen |
| Anonymous request | No query string, Authorization or Cookie |
| Edge cache lookup/write | GET only; no Range, If-Range, If-Match, If-None-Match, If-Modified-Since, If-Unmodified-Since, Cache-Control or Pragma request headers |
| Eligible response | Correct JS/CSS MIME, public and immutable directives, positive integer max-age, no no-cache, Vary only accept-encoding or absent |
| HTML or /sw.js | no-cache when preceding rules permit; origin private/no-store remains no-store |
| Everything else | no-store |

Versioned cache key path /__tradeapp_internal_cache/v2 + public pathname isolates older cache entries. Hit policy re-evaluated, X-Edge-Cache HIT; eligible origin response marked MISS and cached via ctx.waitUntil, errors logged and nonfatal. HEAD can preserve origin static policy but cannot read/write Worker edge cache. API responses never enter this shared cache. Cache is not a global replicated application store; test hit rate and deployment freshness with safe synthetic requests.

## R2 jurisdiction — corroborated migration metadata

An aggregate-only SELECT on tradeapp.r2_copies returned 11 records, all marked sealed=true, all ending /tradeapp-dev-media, and all matching the connected account's EU-jurisdiction S3 endpoint (zero matching its default endpoint). The code writes a verification record only after upload/readback hash, content type and ETag match; this supports historical successful verified copies to that destination. It is not proof all objects still exist, that the app is currently using R2, or of current bucket settings. No object names, contents or credentials were retrieved.

| Setting | Evidence |
| --- | --- |
| Bucket name | tradeapp-dev-media (operator + database verification marks) |
| Jurisdiction | EU (11/11 destination records) |
| Endpoint format | https://<connected-account-id>.eu.r2.cloudflarestorage.com |
| Private access | required by code; actual dashboard public access unverified |
| Lifecycle / CORS / lock / domains | unverified; default-jurisdiction GET returns 404 code 10006 |
| Provider storage metrics / object inventory | not available from current connection |

Use dashboard R2 > tradeapp-dev-media > Settings or an authorized API client with cf-r2-jurisdiction: eu for the above GET endpoints. EU jurisdiction is distinct from physical location hint; do not invent a specific data-centre location. Check bucket account, jurisdiction, location, public access, lifecycle/lock, CORS, object inventory and backup. The connected account has an R2 S3 destination corroborated in the database, but management API visibility remains incomplete.

### Application storage mechanics (source baseline)

[backend/core/r2.py](../../backend/core/r2.py) validates HTTPS endpoint including optional .eu or .fedramp suffix, no credentials/path/query in endpoint. SigV4 botocore S3 path-style, region auto; one shared client, 32 max pool connections, 8 running calls per namespace thread pool; connect 5 s, read 30 s, three total attempts. Cancellation waits for a running call to end so lock/transaction is not released while it can still mutate an object. Names use namespace/kind/content hash; AES-256-GCM seals all private blob bytes with object name as associated data, read rejects altered/unsealed bytes. MD5 upload checksum is for transport integrity, not encryption. HEAD ETag is used for existence/copy verification; no presigned public file delivery in this adapter. Permission-checked application routes mediate private reads. Code comments about private bucket configuration are design requirements rather than provider verification.

Migration: [r2_copy.py](../../backend/scripts/r2_copy.py) resumable verified copy; marks bind exact destination, sealed flag, content SHA256, ETag, size and verification timestamp. [r2_drop_postgres_copies.py](../../backend/scripts/r2_drop_postgres_copies.py) is destructive and must only run with reviewed backup/maintenance procedure and fresh verification. [r2_back_to_postgres.py](../../backend/scripts/r2_back_to_postgres.py) supports rollback; verify decryptability and content integrity before switching media mode. Reconcile database references and object inventory in isolated recovery test. Never execute scripts simply to inspect configuration.


## Outstanding checks

Downloaded Worker source now inspected; no Git version match established (the inspected repository tree contains rollout docs but no matching deployed Worker entrypoint). Verify effective origin secret enforcement with safe unauthorized probes and backend logs; independently verify WAF/DDoS configuration (zone.read missing), TLS mode, cache behavior and R2 settings. No infrastructure changes made. Record provider evidence date separately from code baseline.

Evidence: Cloudflare GET accounts, zones, workers scripts/domains/subdomain/settings/deployments/version and R2 inventory/exact-bucket queries on 2026-12-09. Worker script content was retrieved and inspected in the recheck, as were aggregate PostgreSQL r2_copies metadata. Secret values and customer data were not retrieved.
