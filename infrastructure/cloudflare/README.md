# TradeApp Cloudflare Worker — development

The repository contains proposed changes beyond the deployed gateway. Verify Cloudflare deployment history and bindings before every release.

## Https only (24 December 2026, #1503)

The active development gateway is v18 (`11f755af-87da-4387-9e74-b4d1df8f0094`). It is the live v17 code (`1908165e-8fe8-4433-9a38-710fa754475a`, dealer timing, #1303) plus the https-only rule from [worker.mjs](worker.mjs), word for word. The buyer gateway `tradeapp-outside-dev` is v3 (`662e3064-20fc-4009-9a0a-2c4671acd2fb`), the merged source as it is, so it also counts IPv6 visitors by their network (#1459).

Still not released on `tradeapp-test`: the Vercel route removal (#1265), the IPv6 limit (#1459), the limiter checks and their separate error events, the `proxy_missing` and `ip_missing` labels, and standby reads (#1158).

Both versions were staged at 0% of traffic and tested there with the `Cloudflare-Workers-Version-Overrides` header before they took the traffic. A new deployment took about a minute to reach every request. Bindings, limits, query redaction, trace sampling and preview settings are unchanged. To undo it, redeploy v17, or v2 of the buyer gateway (`0071baec-4d77-41bb-9275-ac59d1657749`).

## Development image revalidation (16 December 2026, #1201)

Version 16 (`452c000f-4811-47d0-8edd-ec61f8baf99a`) was the active development gateway from 16 December. Version 15 added only the repository's private image exception and shared-cache prohibitions to v14. Version 16 preserves Origin variance alongside Accept-Encoding. Both keep v14's seven bindings, limiter ceilings, logging redaction and runtime settings. The other proposals in worker.mjs were not published.

The deployed source matched the tested candidate. Sign-in rendered and the liveness and readiness endpoints passed. The authenticated image flow was checked with isolated test data. Still confirm reuse and revocation on an actual signed-in device. If this change needs rollback while v16 is current, restore the v14 version below and verify its bindings, login, readiness and no-store for all API responses. Preserve intervening changes on later versions.

## Development web switch (16 December 2026)

Development gateway `tradeapp-test` v14 (`f012863a-7d6c-46b9-892b-bfe296a05206`) received 100% of development traffic. The only change from the verified v13 source is the WEB_DEV path from #1174 with one passed decision before forwarding. It calls the private `tradeapp-web-dev` v1 (`b7f0d379-cde1-47e3-a1ca-d1a0fec9a61f`). The live gateway retains all six v13 bindings, sampling and query redaction. Post-switch checks confirmed the sign-in page, /why, API liveness and readiness, and fresh screening decisions. A passed decision measures screening only, including when the web call fails.

On 16 December 2026 the owner retired the development Vercel fallback under [#1174](https://github.com/seantunley/tradeapp/pull/1213). Keep WEB_DEV attached. Do not revert to v13 or remove this binding. For a static site failure use an earlier verified Cloudflare release if one exists. The first publication (v1) has no predecessor. In that case restore the matching S3 archive to an isolated origin, test it and obtain approval before switching traffic. For a gateway fault use a compatible gateway version that retains WEB_DEV and the current API protections. Recheck sign-in, PWA refresh, both API health routes and counters. See [release checks](../../docs/architecture/deployment-and-release.md#cloudflare-development-web-origin-1174).

The review changes for `proxy_missing` and `ip_missing` still require a separate gateway release. Neither v13 nor v14 emits those two labels. A GitHub web publish updates the static origin only.

## Development counter release (#1155, 15 December 2026)

Development version 13 applies only the decision counter changes to the previously running v12. The separate cache, session and limiter changes in the repository are outside this release. The active deployment was checked at full development traffic with the existing compatibility date, the three distinct limiter namespaces and ceilings, the two inherited secret bindings, log redaction, trace sampling and preview settings unchanged. The API reported live and ready. Account metrics and the new decision dataset both returned readings. The administrator screen still needs its own API and client release.

The additional `TRADEAPP_DEV_SIGNALS` binding writes to the test dataset `tradeapp_test_decisions_v1` with index `dev-v1`. A screened request produces at most one point. Version 13 labels are `passed` (continued past screening), `screened` (early refusal), `api`, `auth` or `sensitive` (Worker rate limits), and `unavailable` (limiter failure). The review update adds `proxy_missing` and `ip_missing` for early 503 responses. These two signals only appear after a separate development Worker release. No client data is included. Writes are asynchronous and optional. Count estimates use the sample weight. A passed decision cannot certify a successful origin response.

Check the Worker deployment history before changing it. To revert **this release only**, restore v12 if v13 is still active and no later changes need preserving. Check the two API health responses and compare new Worker readings after a complete minute. Do not deploy the test binding to production. [Switch to production zone analytics](../../docs/architecture/deployment-and-release.md) before launch.

## Previous verified configuration (v12)

- Version: `59b3c574-e9db-495b-bf90-f23cf7ab42de` (100% development traffic).
- Deployment: `efb84d1a-8c93-40db-bbea-3e6b87b4ef6e`.
- Previous rollback version: `e2f3755b-b43f-444b-9aac-25453829e6df`.
- Runtime compatibility date: 2026-12-03; usage model: standard.
- Bindings: API_RATE_LIMITER (300/60s), AUTH_RATE_LIMITER (10/60s), SENSITIVE_RATE_LIMITER (5/60s), TRADEAPP_ORIGIN_SECRET and VERCEL_PROTECTION_BYPASS (secret bindings; never commit values). The gateway code no longer reads VERCEL_PROTECTION_BYPASS (#1265); remove the binding with the next gateway release.
- Query-string redaction enabled, logs enabled at 100%, traces enabled at 5%, issue detection enabled.
- Preview URLs disabled; default edge placement retained.
- No DNS, origin, billing or R2 changes.

## Rate limit keys for IPv6 (#1459, in review)

Both Workers count an IPv6 visitor by their /64 network instead of the full address (`limitKey` in [worker.mjs](worker.mjs) and [outside-guest/worker.mjs](outside-guest/worker.mjs)). The limits, bindings and IPv4 counting are unchanged, and the API still receives the full address. The source only takes effect when each Worker is next released by hand. Until then the API's own limits already count the network.

## Vercel route removed from the gateway source (#1265)

Vercel is retired (owner, 16 December 2026). The reviewed [gateway source](worker.mjs) no longer has the Vercel route. A web request goes to WEB_DEV, or gets a 503 (decision `proxy_missing`) when no web origin is bound; it is never sent to another origin. The gateway no longer keeps the web bundle in Cloudflare's shared cache, because the static web Worker sets its own asset caching. API routing, limits, decisions and the private photo policy are unchanged. The retired Vercel bypass header and query key (`x-vercel-protection-bypass`, `x-vercel-set-bypass-cookie`) are still stripped before the API, so an old client or bookmark can't pass them on. The live gateway (v16) still holds the old route and the VERCEL_PROTECTION_BYPASS binding, unused while WEB_DEV is attached. The next gateway release, with the owner's approval, publishes this source and removes that binding.

## Tests

Run `node --test infrastructure/cloudflare/worker.test.mjs` with Node 20 or later. Tests mock the Cloudflare Cache API and origin fetch; they are not a substitute for real Worker runtime or PWA integration tests.

## Limiter release preflight (#361, 14 December 2026)

For a candidate version, project **only** the three limiter records into a JSON
array. Keep `name`, `type` and `simple` (integer `limit` and `period`) on each.
Set `TRADEAPP_LIMITER_PREFLIGHT` to that array for the test process in the private
release environment. Run `node --test infrastructure/cloudflare/worker.test.mjs`.
Require the test named `release candidate matches the reviewed rate policy` to
pass before routing traffic. A missing candidate input leaves only the offline
regression suite, which cannot certify an upload. Missing, duplicate or malformed
required bindings and changes to the reviewed rate limits fail the preflight.
Check distinct namespaces and secret binding presence separately without exporting
their values. A health check alone cannot validate this contract.

Only exact GET and HEAD requests to the two health routes skip the limiters.
Every other API request checks the three binding interfaces before consuming any
allowance. A missing interface, invalid decision and thrown call emit distinct
fixed event names and return a generic uncached 503. A denial returns 429.
Both responses request a 60-second wait. No route enters a degraded read mode.

## Capacity review

For the same private observation window, record the account plan and remaining
request allowance, CPU limit and p95, current bindings, traffic share and alerts.
For each session add shell and asset requests, interactive API requests and
visible minutes multiplied by polls per minute. Sum these across sessions,
then add health checks, callbacks and rejected traffic. Count each request once,
including hits in its own Cache API. Compare the estimate with actual counts
and reserve capacity for peak traffic and rejected requests. For example, 100
sessions × (8 + 50 + 15 × 2) plus 500 other requests is 9,300 per day before
headroom. This example is synthetic. Actual plan, request usage and alert delivery
require separate verification.

Before projected usage reaches the allowance, investigate which route category
grew, slow optional polling, and verify that alerts reach the operator. Keep
protected writes closed on limiter errors. Roll back a faulty version and verify
normal traffic as well as health. An account or plan change needs owner approval.

## Release guardrails

1. Review source and run regression tests.
2. Verify active deployment ID and existing binding names, settings and rate limits.
3. Upload a version without deploying. Preserve all seven v14 bindings including TRADEAPP_DEV_SIGNALS and WEB_DEV. Inherit from the latest version only after confirming it matches the active deployment. Preserve compatibility date and flags. Never include secret values in source.
4. Check version metadata and bindings. Test authenticated and anonymous traffic, hashed assets, PWA updates, range/conditional requests, origin bypass and privacy.
5. Deploy to development, then verify deployment and monitoring. Use a controlled rollout for production. If any unexpected errors occur, redeploy the last known-good version through Cloudflare Deployments. A code rollback does not revert account-level observability changes.
6. Confirm query-string redaction and trace sampling after every deployment.

## Remaining work

- Add reproducible, reviewed Wrangler configuration and CI with pinned toolchain and a manual deployment approval gate.
- Validate actual cache hits, compression and direct-origin rejection from a South African browser or external test runner.
- Benchmark API latency and trace upstream spans before experimenting with placement.
- Validate EU-jurisdiction R2 configuration and connectivity without recreating the existing bucket.
- Compare equivalent workloads before/after deployment; no latency improvement is established yet.

## Private-photo revalidation contract (development v16)

The reviewed v12 baseline overrode the origin's private photo policy. The proposed Worker preserves `private, no-cache` only for canonical vehicle and person photo paths and the exact `/api/ads/images/{40 lowercase hex digits}` path. A GET requires a matching strong content hash ETag and either a 200 image response or a 304. All API origin fetches and CDN policies remain no-store. No API request enters `caches.default`. Every view must reach the backend for authorization, including current ad eligibility and recon line binding. Licence disc responses, errors, lists and unexpected headers remain no-store. Before deployment, verify authorization on 304, lost access, sign-out, ended ads, service worker API exclusion and actual browser revalidation without shared caching.
