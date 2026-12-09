# Hosted development architecture — 4 December 2026

Status: development/testing only. This is a dated record of the hosted development setup as configured and tested on 4 December 2026. It replaces the older pre-hosting diagrams in the HA foundation and the 2 December architecture record; future HA designs remain proposals. No DNS migration, Cloudflare Access login, production rollout or DR provisioning is authorized here.

**Re-checked 8 December 2026:** the code-side claims (the Railway origin gate, its health exceptions and visitor-IP handling in `backend/core/origin_guard.py`) still match `main`. The Cloudflare, Vercel and Railway dashboard settings (Worker code, bindings, limits, secrets, regions) were **not** re-read since 4 December: they are the setup record, not a current live verification. The Worker's source is not in this repository.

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

No caching of proxied responses (this includes the web bundle's content-hashed files, served `no-store`; restoring their caching is open in #360, a speed and transfer-cost item), no automatic redirect following, private headers removed from incoming requests and ordinary responses. Both classes of strict POST requests also consume general API allowance. Counters are approximate, per IP and Cloudflare location; shared-IP effects need review. Frontend assets are not rate-limited by these bindings. Health routes are exempt from rate limits, not exempt from Worker origin credential injection. Screening covers obvious .env, .git, WordPress and phpMyAdmin path segments, TRACE/CONNECT/TRACK and malformed path encoding; not a general SQL injection/XSS WAF.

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
  D["Cloudflare dashboard<br/>Worker code + bindings"] --> E["Deployed edge version"]
  E --> L["Observability<br/>warning and error events"]
  L -.-> Q["Production saved queries #275"]
  L -.-> A["Production alerts #276"]
  R --> O["Application operations console"]
  N["Neon"] --> O
```

Cloudflare Worker changes were made in the dashboard, not automatically released with GitHub. Wrangler configuration sync, source/version capture and recovery credentials require future release/recovery discipline. Observability on Workers Free showed 0.5 GB/day and a stored warning matching the login test; not a guarantee of full retention or active alerting.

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


## Proposed dealer onboarding extension (draft PR #701)

See [Dealer onboarding architecture](dealer-onboarding.md) for the proposed public route, encrypted short-lived drafts in the existing access-request collection, manual approval, website integration and remaining launch gates. This is a branch implementation, not a change to the deployed environment.

Dealer-facing onboarding UX refinements in PR #701 use the existing API, database and hosting topology; step navigation persists the draft revision before moving. Admin workflow enhancements deferred to issue #724. No infrastructure change or production deployment.
