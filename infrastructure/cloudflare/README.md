# TradeApp Cloudflare Worker — development

This directory contains the development Worker source captured for v12 (`tradeapp-test`) on 9 December 2026. Verify the active Cloudflare version against the deployment record before release.

## Verified live configuration

- Version: `59b3c574-e9db-495b-bf90-f23cf7ab42de` (100% development traffic).
- Deployment: `efb84d1a-8c93-40db-bbea-3e6b87b4ef6e`.
- Previous rollback version: `e2f3755b-b43f-444b-9aac-25453829e6df`.
- Runtime compatibility date: 2026-12-03; usage model: standard.
- Bindings: API_RATE_LIMITER (300/60s), AUTH_RATE_LIMITER (10/60s), SENSITIVE_RATE_LIMITER (5/60s), TRADEAPP_ORIGIN_SECRET and VERCEL_PROTECTION_BYPASS (secret bindings; never commit values).
- Query-string redaction enabled, logs enabled at 100%, traces enabled at 5%, issue detection enabled.
- Preview URLs disabled; default edge placement retained.
- No DNS, origin, billing or R2 changes.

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
3. Upload a version without deploying; inherit all five bindings strictly from the current latest version only when that version matches the expected deployed version. Preserve compatibility date and flags. Never include secret values in source.
4. Check version metadata and bindings. Test authenticated and anonymous traffic, hashed assets, PWA updates, range/conditional requests, origin bypass and privacy.
5. Deploy to development, then verify deployment and monitoring. Use a controlled rollout for production. If any unexpected errors occur, redeploy the last known-good version through Cloudflare Deployments. A code rollback does not revert account-level observability changes.
6. Confirm query-string redaction and trace sampling after every deployment.

## Remaining work

- Add reproducible, reviewed Wrangler configuration and CI with pinned toolchain and a manual deployment approval gate.
- Validate actual cache hits, compression and direct-origin rejection from a South African browser or external test runner.
- Benchmark API latency and trace upstream spans before experimenting with placement.
- Validate EU-jurisdiction R2 configuration and connectivity without recreating the existing bucket.
- Compare equivalent workloads before/after deployment; no latency improvement is established yet.

## Proposed private-photo revalidation (not deployed)

Worker v12 currently overrides the backend's private,no-cache photo policy. This follow-up permits that exact origin policy only for canonical vehicle/person photo GET paths with a matching strong content hash ETag, image MIME on 200, or 304. All API origin fetches remain no-store, CDN policies are explicitly no-store, no API request enters caches.default, and every view must reach the backend authorization check. Licence disc responses, errors, other API routes and all unexpected headers remain no-store. Before deployment, verify backend authorization on 304, lost access/sign-out, service-worker API exclusion, image grants, actual browser revalidation and no shared cache. This is not a claim that existing signed URLs are stable across visits or that bytes saved are measured.
