# Cloudflare origin gate: staged development rollout

This change adds the backend gate only. It does not deploy a Worker, change DNS,
change the frontend URL, or turn enforcement on. The Railway URL remains a public
network endpoint; the gate rejects unauthorized requests at the application layer.
It is not a network firewall or a Cloudflare WAF configuration.

## Variables

| Location | Name | Value / purpose |
| --- | --- | --- |
| Cloudflare Worker secret | `TRADEAPP_ORIGIN_SECRET` | A separate randomly generated 64-character alphanumeric value. |
| Railway API variable | `TRADEAPP_ORIGIN_SECRET` | The exact same value. Never stored in source or client builds. |
| Railway API variable | `TRADEAPP_ORIGIN_MODE` | `off` initially (also the default); `enforce` only after migration tests. |
| Existing Cloudflare secret | `VERCEL_PROTECTION_BYPASS` | Unchanged; for Vercel only, never send it to Railway. |
| Existing Railway variable | `CORS_ALLOWED_ORIGINS` | Retain the Cloudflare origin and existing approved origins. |
| Vercel frontend build variable | `EXPO_PUBLIC_BACKEND_URL` | Later set to `https://tradeapp-test.infrastructure-040.workers.dev`, without `/api` or a trailing slash, then rebuild. Do not change until Worker routing is ready. |

`TRADEAPP_ORIGIN_MODE` accepts only `off` or `enforce` (case-insensitive).
An invalid or empty mode stops app import. Enforce mode requires a 32-512 character
printable ASCII secret without whitespace; missing or malformed secrets stop app
import. Setting the secret alone does not enable enforcement. No `APP_ENV` change
is required; retain the existing production-grade checks on the hosted dev server.

## Backend contract

The Worker must **overwrite**, not append, `X-TradeApp-Origin-Secret` on requests
to the fixed Railway origin. The backend uses constant-time comparison, rejects
duplicate header values, and removes the header before downstream application
handlers/logging. Query parameters, Origin, Referer and Cloudflare/IP headers do
not authorize direct requests. Normal TradeApp authentication/permissions remain
required after passing the gate.

Enforce mode covers all HTTP and WebSocket paths, including docs and any frontend
fallback served by the backend. The only direct exceptions are GET/HEAD on the
exact `/api/operations/live` and `/api/operations/ready` paths. Their existing
responses are unchanged (readiness includes existing diagnostic check results).
An exception does not add a HEAD route if the application does not support it.
No prefix, trailing-slash, OPTIONS, callback, admin or static-file bypass exists.
Rejected HTTP requests return 403 and `Cache-Control: no-store` before application
body reads, CORS, audit logging or database access. WebSockets close with code 1008.

## Deployment order

1. Deploy this backend PR with `TRADEAPP_ORIGIN_MODE=off` (or unset). Store the same
   origin secret in Railway and Cloudflare. Existing direct clients keep working.
2. Prepare the Worker routing change: `/api` and `/api/...` go to the fixed Railway
   origin; website requests go to the fixed Vercel origin. Apply only the secret
   appropriate to that destination. Remove incoming copies of both credentials,
   never let a caller choose an upstream, and never forward secrets automatically
   across redirects. Do not cache API responses. Verify body sizes and streaming.
3. Test Cloudflare API login directly, then update `EXPO_PUBLIC_BACKEND_URL` and
   rebuild the Vercel frontend. Its helpers already append `/api/...` paths.
   Check the browser Network tab: calls should go to Cloudflare, not Railway.
4. Verify the full user path: login/logout, create/read/update, uploads, document
   downloads, reset/invite/scan links, passkeys where configured, and user roles.
   Preserve the existing bearer/cookie transport settings during this migration.
5. Inventory every other client: native app builds, partner API integrations,
   external monitors and webhooks. Reconfigure/rebuild them to use Cloudflare;
   never embed the origin secret in a client. Server-generated absolute URLs may
   also need their public base configuration updated independently.
6. The signed CarTrust callback `/api/kredo/cartrust/callback` is **not exempt**.
   Move the vendor callback URL to the Cloudflare endpoint and test delivery before
   enforcement. Its existing HMAC verification must stay enabled. If any integration
   cannot migrate, keep enforcement off pending an explicit reviewed alternative.
7. Verify visitor IP attribution/rate limiting through both Cloudflare and Railway.
   This PR does not change `TRUSTED_PROXY_HOPS` or trust client-supplied CF headers.
   Ensure limits are not grouping all testers under a Worker egress IP before cutover.
8. Check Railway's configured health-check path. Use the existing exact live/ready
   GET endpoints. Direct on-call status checks must migrate or explicitly present
   the server-side credential in addition to their existing status token.
9. Update GitHub Actions repository variable `UPTIME_WEB_URL` to the Cloudflare
   frontend URL if it still targets the Vercel-protected address. The existing
   uptime workflow's direct API liveness check remains compatible. Optionally set
   `UPTIME_API_URL` to Cloudflare to also test proxy routing, understanding the
   difference between testing the origin and testing the full public path.
10. Only once these checks pass, set Railway `TRADEAPP_ORIGIN_MODE=enforce` and
    deploy. From a private session, verify login and record access via Cloudflare.
    Confirm direct Railway `/api/auth/login` and a data route return 403, even with
    a valid user token. Direct GET live/ready probes intentionally still work.
    Confirm direct Vercel access still requires Vercel authentication.

## Rollback and rotation

For a failed cutover, set `TRADEAPP_ORIGIN_MODE=off` and redeploy Railway. This
restores direct API access under normal application authentication; record the
temporary reduction in protection. Keep the Worker secret and Vercel protection.
Fix routing/integration issues before reenabling enforcement.

Only one origin credential is accepted at a time. Coordinating a secret rotation
across two platforms can cause a short interruption in enforce mode. Do not promise
zero-downtime rotation or silently switch protection off for it. Plan a maintenance
window, or add a separately reviewed dual-key transition before such a rotation.

## Verification

Run the focused database-free tests from `backend`:

```sh
python -m unittest discover -s tests_docstore -p test_origin_guard.py -v
```

They also run in CI's existing `pytest tests_docstore` step. Full backend CI and
the deployment tests above must be checked before enabling enforcement. Neither
the presence of the variables nor merging this PR proves the API is restricted.
