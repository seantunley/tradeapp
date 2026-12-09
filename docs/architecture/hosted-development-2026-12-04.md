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

## 11. Application responsiveness programme — 9 December 2026

**Proposed implementation, not a deployed architecture change.** Main remains at the inspected baseline `754001bef6961727fc4e7482fafdb58286903020`. Integration candidate [#753](https://github.com/seantunley/tradeapp/pull/753) incorporates the Home, shared-read, event-wait, media-worker and preference stacks; integration head at this checkpoint is `44e9aa5e0a2c4e518a722864e32155401a840168`. Individual CI successes do not establish integration correctness or real-world performance.

```mermaid
flowchart LR
  U[Authenticated UI] --> S[Session generation and scope]
  S --> R[Bounded memory-only read store]
  R --> H[Home and Submissions projections]
  R --> Q[Cover queue reads]
  H --> W[Cloudflare Worker]
  Q --> W
  W --> A[Railway API: authorize each request]
  A --> D[(Neon PostgreSQL)]
  A --> M[Bounded media sanitizer]
  A --> E[Process-local change version]
  E --> P[5-second polling or opt-in bounded wait]
  P --> R
  S --> X[Clear on logout or scope change]
  X --> R
```

### Follow-up implementation checkpoint (9 December 2026)

These are inspected GitHub heads and workflow states, not independent approvals. #758–#760 remain sibling follow-ups to #753; #761 is stacked on #760. Do not merge both the independent and integrated copies into main.

| Candidate | Exact head | State | CI | Container validation |
| --- | --- | --- | --- | --- |
| [#753](https://github.com/seantunley/tradeapp/pull/753) | `44e9aa5e0a2c4e518a722864e32155401a840168` | open (draft) | [success](https://github.com/seantunley/tradeapp/actions/runs/48309040144) | [success](https://github.com/seantunley/tradeapp/actions/runs/48309040141) |
| [#758](https://github.com/seantunley/tradeapp/pull/758) | `b65a2e4bdbe974344e3d3dcc937d6b626155f8b8` | open | [success](https://github.com/seantunley/tradeapp/actions/runs/48316714714) | [success](https://github.com/seantunley/tradeapp/actions/runs/48316714835) |
| [#759](https://github.com/seantunley/tradeapp/pull/759) | `dfd832122d5c943b964d1cb1ac6c92757f0d85ee` | open | [success](https://github.com/seantunley/tradeapp/actions/runs/48316279568) | [success](https://github.com/seantunley/tradeapp/actions/runs/48316279755) |
| [#760](https://github.com/seantunley/tradeapp/pull/760) | `52829be8121926f7e6f2e8083bc2c2262c6682bf` | open | [success](https://github.com/seantunley/tradeapp/actions/runs/48316429845) | [success](https://github.com/seantunley/tradeapp/actions/runs/48316429807) |
| [#761](https://github.com/seantunley/tradeapp/pull/761) | `1664fcc58e969a30b09c4a61a775ea6310e5952f` | open (draft) | [success](https://github.com/seantunley/tradeapp/actions/runs/48317016926) | [in_progress](https://github.com/seantunley/tradeapp/actions/runs/48317016796) |
| [#762](https://github.com/seantunley/tradeapp/pull/762) | `fe351d6cfa79c936ff54e1397413f3afeeab2344` | open (draft) | [in_progress](https://github.com/seantunley/tradeapp/actions/runs/48317593864) | [in_progress](https://github.com/seantunley/tradeapp/actions/runs/48317593861) |

- #762 extends existing sampled local-instance API telemetry with normalized status families and additional fixed endpoint labels. Backend-first compatibility is required for enabled new clients; neither route identifiers nor raw request IDs are metric labels. Reports identify insufficient P95/P99 samples (fewer than 20/100 observations); full startup/navigation-intent, optional/media timings and trace correlation remain unimplemented.
- #758 adds validation of every Cover Feed tab before publishing the composite, hard expiry of retained feed data based on the oldest upstream read, mounted-state invalidation on a lost change signal, and scope-bound filter and saved-car state. Visit requests remain separate. Remaining: warm composite publication and targeted invalidation, enabled-path race/revocation review.
- #759 classifies its SELECT aggregate as read-only in the audit inventory and excludes future-dated offers from monthly counts as of the same instant. SQL/raw legacy parity and safe query plans are still release gates.
- #760 reuses the existing coverable-car authorization and explicit preview projection. Full detail fences response identity and effective scope, evicts preview on 401/403/404, and retains server authority for financial actions. Tenancy inventory has a specifically tested agent exception; no deployment approval. The previous log-scan failure needs isolation evidence even if the newer run passes.
- #761 shares a single speculative consumer slot across idle and deliberate intent, with priority and cancellation. It is a candidate, not a measured benefit; bootstrap initiation and enabled-path lifecycle tests are still required.

```mermaid
flowchart TD
  A[Authenticated effective scope] --> B[Primary authorized request]
  B --> C[Usable content]
  C --> D[Idle candidate]
  I[Deliberate row focus or hover] --> E[One speculative slot]
  D --> E
  E --> F[Exact shared read projection]
  F --> G[Memory-only scope store]
  G --> H[Read-only preview or warm list]
  H --> J[Full authorized detail before actions]
  K[Scope change or refusal or expiry] --> L[Cancel and evict]
  L --> G
  M[Future shared durable change signal] -. not implemented .-> N[Reauthorize and reconcile]
```

### Data lifecycle and security

- Retained results live only in application memory, not a durable browser cache, service worker or shared CDN. Key includes session generation, identity, role/permissions, acting dealership, and exact resource/projection. The compact Home endpoint is separate from the full submissions projection. Do not reuse the visit-recording queue variant as the normal queue contract.
- Shared read store candidate: eight entries, 15-second freshness, 120-second hard expiry; focused reauthorization target 90 seconds. Subscribers share equivalent in-flight reads; consumer cancellation must not cancel other active consumers. Session/scope transitions cancel outstanding reads and clear retained state. Successful relevant writes and watcher changes mark reads stale; stale and failed responses cannot be represented as confirmed current data.
- Home first paint uses primary list content before optional cover history/detail, with compatibility fallback only for unsupported endpoints. Dedicated compact dashboard, batched received covers and bounded photo sanitization reduce request fan-out. Monthly history SQL aggregate and representative query plans remain unverified.
- Change wait is an optional long-poll pilot rather than SSE: 15-second server wait, 20-second client deadline, one concurrent wait per user and at most 100 per process, 60-second fallback cooldown. Existing polling remains default. Opaque versions are invalidation hints, not records. No cross-replica consistency, replay guarantee or reduced-cost claim; shared durable change distribution remains outstanding.

### Configuration contract

| Setting | Component | Proposed default |
| --- | --- | --- |
| CLIENT_PERF_ENABLED | Railway API | false |
| EXPO_PUBLIC_CLIENT_PERF_ENABLED | Expo build | false |
| EXPO_PUBLIC_SHARED_LISTS | Expo build | false |
| EXPO_PUBLIC_HOME_CORE | Expo build | false |
| EXPO_PUBLIC_PERF_PREFETCH | Expo build | false |
| CHANGE_WAIT_ENABLED | Railway API | false |
| EXPO_PUBLIC_CHANGE_WAIT | Expo build | false |

These are candidate flags, not verified deployed environment values. Do not enable before the relevant dependency stack and enabled-path acceptance tests pass. Rebuild frontend when changing Expo public build-time flags. No secret values in this record.

### Work-package traceability

| Package | Candidate PRs | Outstanding acceptance or implementation |
| --- | --- | --- |
| PERF-01 telemetry | #731, #762 | Full intent/paint/startup/image timings, request correlation and matched device samples |
| PERF-02 scoped reads | #732, #733, #736, #758, #760 | Remaining queue/detail migrations, scope and revocation integration tests |
| PERF-03 revalidation | #734, #739 | Enabled-path race tests, cold-path and stale/error behaviour |
| PERF-04 dashboard | #735, #736, #759 | Monthly aggregate candidate; remaining core SQL summaries, legacy parity, real SQL EXPLAIN and measured payload |
| PERF-05 loading/prefetch | #730, #737, #698, #760, #761 | Authenticated bootstrap, owner/admin progression, shared scheduler review and device verification |
| PERF-06 media | #740, #697 | Real image bytes/decode measurements; separate edge review/deployment |
| PERF-07 event delivery | #743, #744 | Cross-instance design, reconnect/revocation/fallback and live latency tests |
| PERF-08 navigation | #741 | Scope-local scroll and browser/native lifecycle/accessibility measurements |
| PERF-09 preferences | #738 | Combined race/rollback and confirmed transaction behaviour |
| PERF-10 render/bundle | #700, #746 | Actual build comparison, profiler/long-task and 1,000-row device evidence |

At the last individual check, #731–#740 (excluding unrelated numbers), #743 and #746 had successful CI and container validation; #741 CI succeeded with container validation pending. #744 failed due to unregistering nonexistent browser listeners; fix committed at `1d5f49ed30f0a337c67649a2d84fa178a0107096`, retest required. These observations are per-head snapshots, not release approvals. #753 is the combined test candidate; reconcile overlaps instead of merging identical changes twice.

### Acceptance, rollout and recovery

Require passing integrated tests, independent review, explicit tests with flags enabled, auth and dealership isolation, permission removal, loss/reconnect, slow and failed requests, and comparable desktop/PWA plus supported native measurements. Use fixed development fixtures; record release, connection, device, sample counts, P50/P95/P99, requests and bytes. Target warm navigation <100 ms, Home core <800 ms, vehicle core <500 ms, feedback <100 ms, no routine warm spinner. These targets are unmeasured; section 8 and the 13:26 sample are the only recorded baseline evidence here.

Deploy compatible backend first, then tested frontend build. Roll back independently by disabling API flags and rebuilding the frontend with flags off; preserve old endpoints. Retain previous release commit and edge deployment identifiers. No DNS, Cloudflare placement, account, region, R2 policy, database topology, or billing changes are required by this programme. No merges/deployments or new live measurements are claimed at this checkpoint. The specification remains incomplete until code gaps and acceptance evidence are closed.

### Subsequent candidate implementation — 9 December 2026, after the initial checkpoint

All rows are **candidate changes**, not deployed settings or independent review approvals. #753 is unchanged; stacked work must be reconciled once, not merged twice. Prior paragraphs and diagrams above describe the earlier checkpoint.

| PR | Exact candidate head | Scope | Latest observed verification |
| --- | --- | --- | --- |
| [#763](https://github.com/seantunley/tradeapp/pull/763) | `c2b6a2309fcb07f3db16110e92ba7b185b0c000f` | Cold primary/reconciliation | passed at inspected head |
| [#764](https://github.com/seantunley/tradeapp/pull/764) | `643e43d1588fa912b6c7dd93f96f89eb278fe679` | Authenticated Home startup | passed at inspected head |
| [#765](https://github.com/seantunley/tradeapp/pull/765) | `67870b581b58a6c5c1954ca1cf26a88ceb11ee6d` | Transactional change versions | passed at inspected head |
| [#767](https://github.com/seantunley/tradeapp/pull/767) | `9ef6dd425607823c90f44c73e6408b48e9d637e2` | Byte cap and expiry | passed at inspected head |
| [#768](https://github.com/seantunley/tradeapp/pull/768) | `c86b1bcd4deff04cc1687f676804899618c0fb37` | Cross-replica transport | passed at inspected head |
| [#769](https://github.com/seantunley/tradeapp/pull/769) | `ed3b2c565aa865fe1c32776f2034af111a67e997` | Reconnect/reauthorization | passed at inspected head |
| [#770](https://github.com/seantunley/tradeapp/pull/770) | `34b1e2c8867c70d78ecac2210f0a17d2f7ada767` | Navigation/startup timings | passed at inspected head |
| [#771](https://github.com/seantunley/tradeapp/pull/771) | `7ff6cd03624a00b7c50b8d9f2ad65b8e07748758` | Saved-search race protection | CI 48343348984 + container 48343349008 passed |
| [#772](https://github.com/seantunley/tradeapp/pull/772) | `af77306078977ed488fc0a62f5cc94ac95442513` | Home SQL offer aggregates | CI 48343732871 + container 48343732570 passed |
| [#773](https://github.com/seantunley/tradeapp/pull/773) | `ef15da69674dcb8660ff147632ba4ff2409f4555` | Owner/admin display-only preview | CI 48345836312 failed log-report regression; mobile and API reference corrections included |
| [#774](https://github.com/seantunley/tradeapp/pull/774) | `d1a7f654f2325379831e98b1ab4b05e26649356e` | Targeted mutation invalidation and warm feed | New typed-loader fix; exact-head CI not yet confirmed |
| [#775](https://github.com/seantunley/tradeapp/pull/775) | `6f7f3125cbad8e115ea0f56321502ff234887808` | Bounded gallery and single-slot original | CI 48346447288 / container 48346447135 in progress |

- #763/#767/#769: cold primary reads precede change checks; reconcile conservatively. Eight-entry, 15-second fresh, 120-second maximum-age store, candidate 8 MiB per entry and 24 MiB total serialized estimate (not JS heap); record disappearance evicts. Authorization refresh is independent of transport success. Reconcile concurrent changes in the combined branch before approval.
- #764/#773: restore acting dealership/effective scope before essential Home prefetch; skip unrelated deep links. Narrow owner/admin preview contains only identity, and never invokes a vendor, loads reports, grants or financial actions. Full authorized detail remains authoritative; shared one-slot scheduler with cover intent. #773 still has a CI blocker and needs enabled-path group/revocation and admin-cockpit coverage.
- #772: SQL grouped count/open count/max open amount for authorized submission IDs; legacy representations use prior exact projection; Home history sanitizes display fields. Query plans, raw-only/deleted-record parity and bounds remain review/acceptance gates. No latency claim.
- #765/#768: opt-in durable version tokens in the same PostgreSQL transaction as writes; hashed audience shards and profile fences. Shared transport uses bounded batches per API replica, no connection per waiting browser. 50 ms batch window, max 100 waiters, 100k keys, 90-second profile. Legacy/local fallback stays available. Independent replica objects sharing test DB are not proof of actual multi-process or proxy behavior; review every mutation, cookie auth and revocation. No new service or region.
- #774: local saved-car writes target Waiting; known record mutations invalidate affected list projections and matching previews. Opaque remote versions remain conservative. A warm Feed requires all three authorized ordinary snapshots; visit writes remain separate. Saved overlays fence generation and read-start. Verify stale/cancel race and enabled paths in combined tests.
- #775: retain existing 480px thumbnail and configurable 1000px display variants; private content-addressed encrypted storage. Gallery only mounts selected/adjacent images. Explicit owner/admin one-slot original read, capped at 8 MiB source bytes, no-store, no grant or shared original cache; external legacy URLs remain display-only, recon originals remain in authorized edit workflow. Device visual inspection and security review required. No image quality or R2/Worker settings changed.
- #770: bounded, opaque navigation intent and startup/usable-content/frame approximation. #771: scoped saved-search controller and confirmed writes. No browser/native comparative measurements yet. Optional/background/image phases and request correlation remain implementation/review work.

```mermaid
flowchart LR
  U[Scoped authenticated UI] --> P[Primary authorized Home or detail]
  U --> I[Idle or deliberate row intent]
  I --> B[Single speculative slot]
  B --> S[Bounded scope memory]
  S --> V[Read-only preview]
  P --> A[Railway API authorization]
  A --> N[(Neon PostgreSQL)]
  W[Authorized write] --> T[Transaction: row and audience versions]
  T --> N
  N --> C[Bounded per-replica change batch]
  C --> R[Invalidate and reauthorize]
  R --> S
  A --> M[Private display variants]
  M --> G[Selected or adjacent gallery image]
  G --> O[Explicit owner original request]
  O --> A
```

**Release gate:** independent code/security review and exact-head CI for each real dependency stack, then a single reviewed #753 integration; no merge to main, production rollout, flag changes or new live benchmarks authorized by this record. Remaining scope-local scroll, optional/image telemetry, exact SQL parity, integration and acceptance must not be marked complete based only on these candidate PRs.


### Integrated evidence checkpoint — 9 December 2026, approximately 19:12 SAST

This supersedes the candidate-status statements above (which are retained as history). Main baseline for the matched exports is `7f4dd8cc5cb00583186e71567c43f6e9a03ce164`. #753 is a **draft validation branch**, not a deployed release. The combined `41612c929c361f51b0f2cb9f340c4b5cad5051cf` passed CI 48350046382 and container validation 48350046372; #778 was then included at `0a2f0d3e15eb509db13122bc170040c4a040b78c` (combined CI 48355847458 and container 48355847534 successful). The latest integration `8138abf3b100272e9fdd77a989259875a1824fdc` includes #779–#781 by ancestry, with non-overlapping file changes verified against the common base. [CI](https://github.com/seantunley/tradeapp/actions/runs/48358848644), [container](https://github.com/seantunley/tradeapp/actions/runs/48358848542) and [browser evidence](https://github.com/seantunley/tradeapp/actions/runs/48358848547) pending at this checkpoint. Do not merge these constituent PRs into main separately.

| Candidate | Exact head | Scope | Inspected checks |
| --- | --- | --- | --- |
| [#773](https://github.com/seantunley/tradeapp/pull/773) | `8978643e1b5fb8595a9200e85134a87844da01a7` | Owner/admin preview correction | CI and container passed at inspected head |
| [#774](https://github.com/seantunley/tradeapp/pull/774) | `d1a7f654f2325379831e98b1ab4b05e26649356e` | Targeted invalidation and warm feed | CI and container passed at inspected head |
| [#775](https://github.com/seantunley/tradeapp/pull/775) | `6f7f3125cbad8e115ea0f56321502ff234887808` | Media bounds and explicit original | CI and container passed at inspected head |
| [#776](https://github.com/seantunley/tradeapp/pull/776) | `f4a0d8f9f914f1798ae34c5a9bb20a80d11754c5` | Scoped navigation state | CI and container passed at inspected head |
| [#777](https://github.com/seantunley/tradeapp/pull/777) | `b2871daad7bc0928386789e7f9a479d797b9d0a1` | Additional client phase instrumentation | CI and container passed at inspected head |
| [#778](https://github.com/seantunley/tradeapp/pull/778) | `0a2f0d3e15eb509db13122bc170040c4a040b78c` | Exact active monthly counts, SAST rollover and incomplete states | CI 48351745636 / container 48351745564 success; included in passing integration |
| [#779](https://github.com/seantunley/tradeapp/pull/779) | `221cac69c790d95e09289eb9b951c016cfe23bbd` | Two-process transport, recovery and reauthorization | CI 48357229508 / container 48357229367 success; two-process regression passed |
| [#780](https://github.com/seantunley/tradeapp/pull/780) | `5680c607cfedbede98d98c5c3fe15a60a56772f7` | Reproducible production export and isolated browser harness | CI 48357995663 / container 48357995727 success; browser evidence 48357995559 running |
| [#781](https://github.com/seantunley/tradeapp/pull/781) | `9a1637a9aeb7599550002973afa068505f42c5d7` | Typed legacy history parity and bounded second-stage Home IDs | CI 48357767060 / container 48357767143 success |

#### Measured build evidence

Matched Node 22 production exports, locked dependencies, same environment in isolated CI, [run 48357047835](https://github.com/seantunley/tradeapp/actions/runs/48357047835). Exact measured candidate `78adae7866f58faf8bde623806b58837124cc954` (first acceptance harness head); do not attribute these bytes to a later head without rebuilding it.

| JavaScript export (7 files) | Baseline bytes | Candidate bytes | Change |
| --- | ---: | ---: | ---: |
| Raw | 4,939,353 | 4,990,398 | +51,045 (+1.03%) |
| Gzip | 1,255,900 | 1,272,583 | +16,683 (+1.33%) |
| Brotli | 1,093,228 | 1,106,470 | +13,242 (+1.21%) |

These are offline compressed-file sizes, not actual delivered bytes or latency. The synthetic 1,000-row board CPU loop at integrated `41612c9` (CI 48350046382, n=50 per method) measured repeated filtering P50 0.05 ms/P95 0.15 ms, versus single pass P50 0 ms/P95 0.05 ms; zero is timer-resolution limited, not zero work. This is not React render or device evidence and does not justify virtualization. The first browser campaign failed before application journeys because Chromium rejected the Secure host-only session cookie on its HTTP origin. The revised harness uses an ephemeral HTTPS loopback origin; no deployed security settings change. Playwright interception disables its HTTP cache, and service workers are blocked, so it measures isolated application journeys rather than real PWA/offline or CDN behaviour. Report unsuccessful journeys, sample sufficiency, and actual latency only after successful runs; do not substitute build sizes for response times.

#### Correctness and operational follow-up

- Monthly dashboard counts now precede the card limit, distinguish missing/unknown from zero, exclude future timestamps and use SAST month boundaries. The compact history aggregate excludes non-string false joins and uses the existing exact fallback for ambiguous duplicate or raw-only car IDs. The second-stage Home projection is bounded to selected IDs, but the existing narrow first-stage active-membership scan still needs representative EXPLAIN and cardinality evidence. The additional offer index is a candidate schema change via existing concurrent index creation.
- The cross-process regression uses two independent interpreters/pools and actual application routes in an isolated schema: committed writes, rollback, foreign audiences, wait, restart and revocation. The test initially failed due to inherited fixture hook initialization and was corrected; the subsequent unrelated ownership-PDF test failure cleared on CI rerun without weakening that test. Missing replica-local authorization profiles are recovered using canonical session auth, with bounded concurrency and deadline; a wait loop does not recover profiles. This does not prove hosted proxy, replica failover or billing results.
- #776 and #777 extend the previous scroll and optional/image/refresh telemetry work; raw request identifiers and arbitrary URLs remain excluded from aggregate labels. No demonstrated safe end-to-end client/server request correlation path in the evidence; use aggregate route/phase comparison, not inferred request-level joins. Independent review remains necessary.
- Release gates: exact combined CI/container results; independent security and code review, isolated browser evidence and actual matched hosted-development desktop/PWA/native samples; query plans on representative cardinalities; verify hard expiry, permission revocation and scoped detail/media races; measure response bytes and latency across the actual proxy. No new live measurements, deployments, infrastructure/credential changes, experimental flag changes or main merges performed. The performance targets are not yet verified. All flags stay off until compatible backend-first rollout and separately approved frontend rebuild; roll back to the previous compatible release or flags-off build. Keep the transactional version schema through rollback rather than silently discard changes while readers depend on it.


### 9 December follow-up: real browser defect closure and remaining measured regressions

- Integration `8138abf3b100272e9fdd77a989259875a1824fdc` passed CI 48358848644 and container 48358848542, but candidate Home failed browser run 48358848547. #782 (`04b9182bc8bf794edac11952eb73e6682e92154f`) corrected the month validator and added enabled-path regression coverage. CI 48362317320 and container 48362317446 passed. Run 48362317499 exposed full-document Home returns and invalid negative measurements; those timings are rejected, not reused.
- #784 (`c4a9ba2790feae42a669b8440eee94cbecc98dd7`) restored Expo Router link activation, moved intent recording to press-in, and made the browser harness reject cross-document warm timings. CI 48363999664 and container 48363999631 passed; [matched browser run 48363999693](https://github.com/seantunley/tradeapp/actions/runs/48363999693) completed all 85 journeys per arm, zero page errors, no unexpected document reloads, five auth/me calls in each arm. This measures a loopback Chromium test with intercepted HTTP (cache disabled) and no service workers, **not** hosted proxy/device performance. The baseline is `7f4dd8cc5cb00583186e71567c43f6e9a03ce164`.

| Journey | n per arm | Baseline P50 ms | Candidate P50 ms | Baseline P95 ms | Candidate P95 ms |
| --- | ---: | ---: | ---: | ---: | ---: |
| Cold authenticated Home (includes startup) | 5 | 2915.7 | 3784.4 | insufficient | insufficient |
| Home to Submissions (1,000 vehicles) | 20 | 664.1 | 1279.9 | 868.6 | 1646.5 |
| Submissions to Home | 20 | 635.8 | 648.7 | 701.4 | 1876.1 |
| Vehicle detail | 20 | 297.9 | 279.6 | 454.8 | 393.5 |
| Filter | 20 | 291.4 | 280.9 | 353.5 | 415.4 |

P99 sample size is insufficient for every journey. Correctness gates passed on that browser revision, but **performance acceptance failed**: cold Home and large-board opening materially regressed, and warm targets are unmet. No isolated build or local browser timing establishes production performance.

- #783 (`8d56a5584027bf385ee7a5b261ee8dca2d713f3d`) passed CI 48364261955 and container 48364261971. Mounted detail reauthorization checks at 90 seconds, clears at the hard 120-second upstream-read deadline and invalidates on a clear signal, fences optional results, and prevents stale action completion. The explicit owner refresh skips the market-provider claim but retains canonical server authorization. Initial tests exposed missing focus mocks; corrected mocks and added deterministic lifecycle cases. Included in draft #753 at `f018171ebaad10d0a34608e390b0e5592e1f4f30`; combined checks must pass at that exact head.
- #785 first revision `b9c98544966c0186408271db407dd4a9756d164f` passed CI/container and [SQL evidence run 48364665817](https://github.com/seantunley/tradeapp/actions/runs/48364665817) against disposable Postgres 18 with 10,000 cars, 20,000 offers, 10 dealerships. Actual scoped SELECTs were EXPLAIN ANALYZE BUFFERS captured; no records or parameter values exported. Candidate submissions/my: 3 captured queries, 878,088 response bytes; execution times 15.061, 164.624, 4175.296 ms. Cover submissions: 6 captured queries, 213,583 bytes; slowest captured SELECT 3591.506 ms. Cover mine: 4 captured queries, 102,210 bytes. These are diagnostic execution times, not API elapsed latency. First run missed dashboard/home and cover/home-history because route introspection was insufficient. Corrected harness head `9f89983a8c4f3ce43ee28b98b4f6dbf0f0719243` explicitly requires both candidate routes; rerun 48365777938 is not yet inspected.
- #786 (`2c6a5a7c264ca1e13053c4317e39a8c4406d817d`) is a separate draft candidate addressing large string-ID membership SQL expansion: bounded typed array parameter, legacy/raw Python recheck, unchanged mixed/dotted/NUL-bearing SQL fallback. Equality parity tests include scalar, array, nested array, numeric/string, Unicode, null, missing, NUL and object cases. Must pass checks and repeat matched SQL and browser evidence before being integrated/accepted. The existing large query shape is a plausible contributor, not proof of the sole cause.

**Rollout remains blocked.** Independent code/security review, exact integrated checks, post-fix matched evidence, and actual PWA/native/hosted verification remain necessary. The wide admin cockpit progressive-detail follow-up #698 is not included by this mounted-detail change. All experimental flags stay disabled; no main merge, deployment, secret, infrastructure, or live-data change has been made.

### 9 December code-completion follow-up

#785 corrected plan capture and #786 bounded typed membership passed independent CI/container and were integrated. Exact combined head `74c3f02aa6cb27993d7c8dbc105fe6ed83c802d2` passed CI 48371742079, container 48371741969 and [matched browser/SQL evidence 48371742130](https://github.com/seantunley/tradeapp/actions/runs/48371742130). Disposable 10,000-vehicle/20,000-cover dataset: slowest submissions/my SELECT reduced from 5903.768 ms to 26.267 ms, cover/submissions from 4758.398 ms to 137.434 ms. Submissions/my still transferred 878,088 bytes. Dashboard/home captured 11 queries, slowest 31.138 ms, 608,159 bytes. Cover/home-history captured four queries (13.889, 29210.942, 53.403, 39.143 ms), 1038 bytes; the correlated legacy ambiguity check is a newly measured bottleneck, not an acceptable outcome. These are SQL execution measurements, not API or hosted latency.

Matched browser P50 baseline/candidate ms: cold Home 2812/2950.9; Home→Submissions 663.9/1031.7; Submissions→Home 636.5/1005.2; detail 297.5/281.6; filter 281.5/282.1. Warm P95 respectively 901/2076.5, 811.4/1105.5, 405.2/1481.2, 361/700.8. Cold P95 and all P99 insufficient; 85 journeys passed each arm, not performance targets. No hosted measurement.

- #787 supersedes the older wide-admin detail patch #698: primary authorized core first, vendor-free revalidation, optional media/VIN/covers fenced by session/selection and grant, scope-keyed remount and 90/120s lease. #788 supersedes #699: visible single-flight admin refresh, guarded browser APIs and generation-fenced counts. Both passed independent CI/container and were integrated.
- #789 introduces opt-in compact Submissions board projection and matching idle read, preserves scope and search, removes unused duplicate local state, uses existing exact legacy fallback only for unsupported route, and SQL aggregates canonical cover summaries. Existing flags remain unchanged; CI/container passed and integrated. Backend must be compatible before enabling client flags.
- #791 replaces the 29s history ambiguity query with a single scoped typed scalar/array candidate pass and typed equijoin; keeps duplicate/legacy fallback and deleted-car exclusion. Initial backend failure was the recurring unrelated weekly ownership-PDF test; requested failed-job rerun without weakening it. Do not claim a speed gain until measured.
- #792 guards speculative cover preview fields, nested arrays and byte bounds, strips wrapper metadata, evicts on denial and preserves compact board coverage. Independent checks required before inclusion.

Exact inspected state (not deployed):

| PR | Head | Checks |
| --- | --- | --- |
| [#753](https://github.com/seantunley/tradeapp/pull/753) | `662a14c064de973d8cc16c3194e4b064cc8729f7` | Container validation 48374633141: in_progress; Performance acceptance evidence 48374633061: in_progress; CI 48374633380: in_progress |
| [#787](https://github.com/seantunley/tradeapp/pull/787) | `3c4b5028892a4845235e8119cf0368b1d839fd2c` | CI 48372047890: success; Container validation 48372047932: success |
| [#788](https://github.com/seantunley/tradeapp/pull/788) | `a44f88372934967bccc0e64e98d5da64640b1e75` | CI 48373717311: success; Container validation 48373717265: success |
| [#789](https://github.com/seantunley/tradeapp/pull/789) | `8e45d00ff087914ad1a5cf29021e1f4c1501372b` | CI 48373057947: success; Container validation 48373057982: success; Performance acceptance evidence 48373057886: skipped |
| [#791](https://github.com/seantunley/tradeapp/pull/791) | `6bb72f2214f819cd26fca5eeaa7098c5f41d73c6` | CI 48374075378: in_progress; Container validation 48374075328: success |
| [#792](https://github.com/seantunley/tradeapp/pull/792) | `2d7a1190754b7e8f5ca1f36fb027f31756e0534f` | Container validation 48374473411: in_progress; CI 48374473433: in_progress |

**Release blocked:** exact final integrated checks, independent code/security review, matched post-fix browser/SQL evidence and hosted/PWA/native validation. No main merge, deployed flag, infrastructure, credentials or live data changes. Roll back via previous compatible release or flags-off client; preserve transactional version schema while any compatible reader depends on it.
