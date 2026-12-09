# Living hosted development architecture — updated 9 December 2026

Status: development/testing only. This is the living hosted development record, retaining the 4 December setup and incorporating changes verified on 9 December 2026. It replaces the older pre-hosting diagrams in the HA foundation and the 2 December architecture record; future HA designs remain proposals. No DNS migration, Cloudflare Access login, production rollout or DR provisioning is authorized here.

**Verification, 9 December 2026:** Cloudflare deployment and observability were read back after changes; Railway logs, storage variable names and resource metrics were checked; Vercel deployment protection was inspected. Neon region/version are retained from the previous baseline. Direct HTTP testing from the assistant environment was blocked by DNS resolution. Source capture is proposed in [PR #689](https://github.com/seantunley/tradeapp/pull/689); not assumed merged. The ChatGPT Cloudflare connection may be disconnected without disabling the deployed service.

**Design principle (owner, 8 December 2026):** fast, efficient and cost-effective, in balance; speed first, but never eating the profit. Every edge and production choice below is weighed for its speed and its running cost together.

The HA plan, gap matrix and decisions are being refreshed separately (#374, in review); its gap row 38 tracks the open edge work (#361).

## 1. Runtime and trust boundaries

```mermaid
flowchart TD
  U["External testers / installed PWA"] -->|HTTPS / one public URL| E["Cloudflare Worker: tradeapp-test<br/>tradeapp-test.infrastructure-040.workers.dev"]
  E -->|non-API; Vercel bypass secret| W["Vercel: tradeapp-dev.vercel.app<br/>static web / deployment protection"]
  E -->|/api; origin secret + visitor IP| A["Railway development: tradeapp-api<br/>Amsterdam; FastAPI / single service"]
  A -->|TLS / pool| D[("Neon PostgreSQL 18<br/>Frankfurt; authoritative writer")]
  A --> J["In-process jobs and operations"]
  A -->|S3-compatible API| S[("Cloudflare R2 EU endpoint<br/>object storage; cutover not fully verified")]
  A -.->|legacy media fallback| D
  X["Direct public requests"] -->|Vercel authentication| W
  X -->|403 for normal API paths| A
  H["Direct GET/HEAD health probes"] -->|exact live/ready paths only| A
  E --> L["Cloudflare Observability<br/>stored security warnings"]
```

The public Railway network endpoint still exists; origin enforcement is application-layer authentication, not a network firewall. Direct health probes are intentional exceptions (HEAD only if supported). The PWA uses the deployed web build; no separate native-app migration is assumed. Provider region and DB details are retained from the 2 December baseline, not re-read in Neon. External integrations, including any CarTrust callback, still require individual routing verification.

## 2. Edge request processing

```mermaid
flowchart TD
  U["Incoming HTTPS"] --> C["Cloudflare baseline DDoS mitigation"]
  C --> F{"Narrow method/path screening"}
  F -->|scan / disallowed method| B["403; edge_request_blocked"]
  F -->|invalid path encoding| I["400"]
  F -->|allowed| R{"Exact /api or /api/ prefix?"}
  R -->|no| W["Vercel only<br/>inject Vercel credential"]
  R -->|yes| H{"Exact GET/HEAD live or ready?"}
  H -->|no| G["API_RATE_LIMITER<br/>300 / 60 s / IP"]
  G --> T{"POST authentication or sensitive route?"}
  T -->|authentication| A["AUTH_RATE_LIMITER<br/>10 / 60 s / IP"]
  T -->|sensitive| S["SENSITIVE_RATE_LIMITER<br/>5 / 60 s / IP"]
  T -->|other| O["Inject Railway credential + CF visitor IP"]
  A -->|allowed| O
  S -->|allowed| O
  H -->|yes| O
  G -->|exceeded| Q["429 RATE_LIMIT_EXCEEDED"]
  A -->|exceeded| Q
  S -->|exceeded| Q
  G -.->|binding failure| N["503; rate_limiter_unavailable"]
  A -.-> N
  S -.-> N
  O --> P["Railway origin guard + normal app auth"]
```

Worker v12 caches eligible anonymous public content-hashed Expo JS/CSS only (see section 6); all API responses remain `no-store` at the Worker, HTML/service-worker responses revalidate unless origin privacy directives require `no-store`. There is no automatic redirect following, private headers removed from incoming requests and ordinary responses. Both classes of strict POST requests also consume general API allowance. Counters are approximate, per IP and Cloudflare location; shared-IP effects need review. Frontend assets are not rate-limited by these bindings. Health routes are exempt from rate limits, not exempt from Worker origin credential injection. Screening covers obvious .env, .git, WordPress and phpMyAdmin path segments, TRACE/CONNECT/TRACK and malformed path encoding; not a general SQL injection/XSS WAF.

| Binding | Namespace ID | Limit | Period |
| --- | --- | --- | --- |
| API_RATE_LIMITER | 1001 | 300 | 60 seconds |
| AUTH_RATE_LIMITER | 1002 | 10 | 60 seconds |
| SENSITIVE_RATE_LIMITER | 1003 | 5 | 60 seconds |

Configuration: Cloudflare secrets `TRADEAPP_ORIGIN_SECRET` and `VERCEL_PROTECTION_BYPASS` (different credentials); Railway `TRADEAPP_ORIGIN_SECRET` matches Worker and `TRADEAPP_ORIGIN_MODE=enforce`; Vercel public build API URL uses the Worker base without /api suffix. No secret values in this document. Values are setup-record evidence; Railway connector exposed names only. Live routing confirmed by owner; direct app-config 403 confirms effective gate on that path.

## 3. Release and monitoring planes

```mermaid
flowchart LR
  G["GitHub main / reviewed PRs"] --> CI["GitHub Actions CI"]
  CI --> R["Railway backend deploy"]
  G --> V["Vercel frontend build"]
  D["Cloudflare API/dashboard<br/>manual version deployment"] --> E["Deployed edge v12"]
  G -.->|source capture proposed PR 689| D
  E --> L["Observability<br/>warning and error events"]
  L -.-> Q["Production saved queries #275"]
  L -.-> A["Production alerts #276"]
  R --> O["Application operations console"]
  N["Neon"] --> O
```

Cloudflare Worker changes were made through the API/dashboard, not automatically released with GitHub. Exact deployed source, regression tests and recovery instructions are proposed in PR #689. Wrangler configuration, CI deployment approval and recoverable secret custody remain outstanding. Observability on Workers Free showed 0.5 GB/day and a stored warning matching the login test; not a guarantee of full retention or active alerting.

## 4. Verification and remaining gates

- Owner confirmed public application loads, login/data retrieval work, direct Railway app-config is 403 and public app-config returns JSON; direct Vercel protection was previously tested.
- Login threshold test: HTTP 422 responses followed by HTTP 429 with the Worker's exact RATE_LIMIT_EXCEEDED JSON and retry_after 60; warning event found in Observability. General and sensitive threshold tests are still outstanding.
- Owner confirmed four scan paths returned the expected EDGE_REQUEST_BLOCKED response, normal functionality remained intact and security logs were visible. Method and encoding variants were not individually live-tested.
- No production DNS migration, managed zone WAF, load balancing, HA failover, bot product, backup or restoration drill is claimed.
- Production saved queries [#275](https://github.com/seantunley/tradeapp/issues/275); production alerts [#276](https://github.com/seantunley/tradeapp/issues/276); DR and restore [#277](https://github.com/seantunley/tradeapp/issues/277). DR intentionally deferred while only testing; before accepting valuable production data, backup/restore and recovery objectives must be verified.
- Confirm all integrations and webhook URLs, health probes, forwarded visitor IP attribution and Vercel public API build value before production. Do not weaken access controls just to test. Since 4 December the operations console has a "Visitor IPs from the Worker" reading (`origin_visitor_ip`, #259) that warns when visitor-IP claims arrive without a valid origin secret; it reports what one server has seen since it started, and is not proof on its own.
- Rollback Worker to previous known-good deployment version first for edge-only regression; preserve bindings and origin credentials. If the origin gate itself fails, temporarily setting Railway mode off restores direct API access and is a security downgrade requiring explicit approval and retesting. No rollback performed.

## 5. Production concept (not deployed)

```mermaid
flowchart TD
  U["Customers"] -.-> E["Custom domain / Cloudflare DNS + WAF<br/>production plan and rules to approve"]
  E -.-> W["Isolated Vercel production"]
  E -.-> A["Isolated Railway production<br/>single writer initially"]
  A -.-> D[("Separate Neon production database")]
  D -.-> B["Independent backups and restore drill #277"]
  E -.-> M["Saved queries / alerting #275 / #276"]
  E -.-> HA["Optional HA pools and traffic steering<br/>only after multi-instance safety / load tests"]
  HA -.-> D
```

No DNS movement in development. The HA proposal in [ha-target.md](ha-target.md) is a future extension, conditional on explicit approval, tested fencing, recovery evidence and commercial need. In line with the design principle, each production step (a paid Cloudflare plan or managed WAF, a second backend, separate production services) is taken when the business needs it, with its cost stated next to what it buys.


## 6. Live edge configuration (9 December 2026)

| Setting | Verified configuration |
| --- | --- |
| Worker | tradeapp-test |
| Public entry | https://tradeapp-test.infrastructure-040.workers.dev |
| Account | infrastructure-040 Workers subdomain; infrastructure account infrastructure@tradeapp.co.za |
| Version | v12 / 59b3c574-e9db-495b-bf90-f23cf7ab42de |
| Deployment | efb84d1a-8c93-40db-bbea-3e6b87b4ef6e; 100% development traffic |
| Previous rollback | e2f3755b-b43f-444b-9aac-25453829e6df |
| Runtime | compatibility date 2026-12-03; flags empty; standard usage model |
| Placement | default edge; Smart Placement not enabled |
| Preview URLs | disabled |
| Persistent invocation logs | enabled, 100% sampling |
| Query-string redaction | enabled |
| Persistent distributed tracing | enabled, 5% sampling |
| Issue detection | enabled |
| DNS / billing | unchanged; no paid upgrade |
| Rate limit and secret bindings | five preserved, see section 2 |

Cache eligibility is restricted to hashed JS/CSS under /_expo/static/, with 32 hexadecimal hash characters in the filename; GET only for shared storage, no cookies, authorization, query parameters, range, conditional or explicit cache-control requests. A response must be 200, public, immutable, have positive max-age, expected content type, no Set-Cookie, no private/no-store/no-cache, and no Vary other than Accept-Encoding. Cache keys use /__tradeapp_internal_cache/v2; cache read/write failures fall back to origin or preserve a successful origin response. Browser-only private photo revalidation remains a proposed correction, not deployed. All API traffic currently remains no-store. No claim that compression or real edge hit rates have been verified.

## 7. Storage and security boundaries

- Railway development has R2_ACCESS_KEY_ID, R2_SECRET_ACCESS_KEY, R2_BUCKET and R2_ENDPOINT configured (names verified only; do not record values). Railway DNS logs show resolution of an EU-jurisdiction endpoint. The ordinary R2 inventory API returned no buckets; EU inventory needs a jurisdiction header not supported by the available connector. Successful media HTTP responses do not establish that R2 supplied every object because PostgreSQL fallback remains. Do not recreate buckets or delete fallback copies without verified inventory, migration checksums and recovery tests.
- Vercel Authentication was verified for all deployments. The Railway guard code and prior 4 December direct-origin rejection are evidence, not a new independent bypass test. Current enforcement variable value was not exposed. Re-test from a separate external runner before production.
- Query-string redaction reduces exposure of signed photo/download grants; verify headers, error messages, trace metadata storage location and retention separately. No credentials in this document.
- Live change versions are currently process-local. Several backend replicas require a shared invalidation design before HA is claimed. No evidence of database failover or full restore drill.

## 8. Performance evidence and decision

Baseline (24 hours ending approximately 09:41 SAST, 9 December): 4,133 requests, 99.5% South African; Worker mean wall time 482 ms, median 303 ms, P95 1,367 ms, P99 3,703 ms; P95 CPU 2 ms.

Early v12 sample: 130 requests, no recorded 5xx; 129 successful/not-modified responses and one without recorded HTTP status. Median API wall time 324 ms; median static wall time 42 ms from just two requests. Five sampled traces had no recorded errors; upstream HTTP fetch median 199 ms, rate limit operations under 1 ms. Railway sampled resource usage was well below configured limits; no resource upgrade justified. In a separate sample of 349 Railway HTTP requests, 104 were change checks (median 10 ms), 26 dealer lists (232 ms), 14 vehicle media (189 ms), 26 vehicle photos (198 ms). These windows and workloads differ: no causal speedup or availability SLO is established.

Retain South African edge ingress, European frontend/API/database architecture and current resource limits for development. A single upstream fetch per Worker API request limits the expected benefit of placement changes; benchmark before considering them. Focus on fewer HTTP/DB calls, bounded queries and safe photo delivery. Do not cache private API responses publicly.

## 9. Recovery and release checklist

1. Restore account access to GitHub, Cloudflare, Vercel, Railway and Neon using owner-controlled MFA/recovery methods; record secret custody separately in a secure vault. Account access and source are not substitutes for backups.
2. Restore the correct database branch, schema and migration state from a tested backup; validate TLS and connection pooling. Verify R2 EU bucket, keys, objects and checksums; confirm authoritative media placement before deleting fallback data.
3. Restore Railway and Vercel from known-good Git commits and their environment-specific variables. Restore origin guard and Vercel protection before exposing the public entry.
4. Restore the Worker from reviewed source or the known-good version with all five bindings, original namespace IDs, secrets, compatibility date, preview and placement settings. Use the deployment API/dashboard to assign 100% to the previous version for an edge-only rollback. Code rollback does not necessarily restore observability.
5. Verify health probes, authenticated routes, direct-origin rejection, tenant isolation, signed media, cache headers, PWA update and rate limits; verify logs and query redaction. Compare matched workload performance and errors.
6. Record release commit/version, rollback target, evidence and outstanding checks here after each infrastructure change. DR remains untested; establish backup RPO/RTO and restore drills before valuable production data.

## 10. Application optimisation work packages

| Work | Status at this revision |
| --- | --- |
| Worker source and tests | PR #689; review/CI pending |
| Home cover request batching and coalescing overlapping change checks | PR #690; proposed, not deployed |
| Bounded submission cursor reads and opt-in server pagination | PR #693; proposed, frontend paging remains |
| Vendor calls on detail | Kredo market-values fetch already runs asynchronously; preserve claims/backoff and investigate remaining blocking work |
| DB query plans/indexes | PR #695: bounded cover reads and actual date-sort indexes; EXPLAIN and production-size profiling outstanding |
| Private photo revalidation | PR #697 (draft, stacked on #689); browser-only revalidation, no shared cache; not deployed |
| Progressive detail loading | PR #698 (draft): admin core record independent of media/VIN; dealer already progressive |
| Startup config coalescing | PR #696; overlapping native update/feature discovery only |
| Dashboard refresh | PR #699; visibility-aware, single-flight findings polling |
| List rendering | PR #700; memoised derived lists and single-pass counts; bundle profiling/virtualisation outstanding |
| Compression, actual cache hits, bypass tests, R2 inventory, restore drill | Outstanding |

Each optimisation is independently reviewed and tested, with no automatic Cloudflare deployment or DNS/billing change. Update this table when a PR merges, is actually deployed and has measured evidence.

### User-perceived latency follow-up — 9 December, 13:26 SAST

A user reports about two seconds of `Checking…` on Home and visible half-second loading indicators on navigation. The main-branch Home loader awaits the change check, parallel core lists and monthly cover history, then per-car cover details before publishing. Railway HTTP sample (501 requests, 11:54–13:26 SAST): change checks 216 (median 10 ms, P95 89 ms); dealer lists 32 (249/1409 ms); cover queue 16 (282/1437 ms); covers given 18 (141/1207 ms); per-car covers 14 (301/600 ms). Timings are at Railway, not browser end-to-end. PR #690 remains open; draft #730 proposes progressive first render before optional history/detail calls, and overlaps #690, so integrate/review together. Next: instrument client navigation, first usable content and refresh timing; keep already-authorised session-scoped screen data in memory during background revalidation, clear on session/scope changes, measure cold/warm navigation separately. Do not use shared caching for private API responses or disguise failed reads as zeros. No measured client improvement or deployment yet. Cloudflare connector unavailable during this follow-up; no new edge checks or configuration changes.
