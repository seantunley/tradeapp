# TradeApp Cloudflare Worker — development

This directory captures the exact source of the currently deployed Cloudflare Worker v12 (`tradeapp-test`) on 9 December 2026. It is not connected to automatic deployment. Do not deploy directly to production.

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
