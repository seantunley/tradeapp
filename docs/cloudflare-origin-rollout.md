# Cloudflare origin gate: staged development rollout

> **4 December 2026 status update:** The owner confirmed the development Worker route works, direct Railway app-config returns 403, authentication limiting returns the Worker 429 payload and scan filtering works. See the [dated 4 December architecture and evidence record](architecture/hosted-development-2026-12-04.md) (dashboard settings not re-read since; code-side claims re-checked against `main` on 8 December). This original rollout checklist remains applicable to production and unverified integrations; not all steps below have been independently exercised. DNS, managed WAF, advanced alerting and DR remain deferred.

This rollout adds the backend gate and authenticated visitor-IP handling. It does not deploy a Worker, change DNS,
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
2. Deploy the authenticated visitor-IP follow-up before any API traffic moves.
   In the Worker, overwrite `X-TradeApp-Client-IP` from Cloudflare-provided
   `CF-Connecting-IP` on incoming requests; never copy a caller-supplied
   `X-TradeApp-Client-IP` or X-Forwarded-For value. Send it only to Railway alongside
   the origin credential. Keep `TRUSTED_PROXY_HOPS` unchanged: the backend uses the
   validated IP from the origin middleware for authenticated Worker requests and
   its existing proxy-hop fallback for all other requests.
   Prepare the Worker routing change: `/api` and `/api/...` go to the fixed Railway
   origin; website requests go to the fixed Vercel origin. Apply only the secret
   appropriate to that destination. Remove incoming copies of both credentials,
   never let a caller choose an upstream, and never forward secrets automatically
   across redirects. Do not cache API responses. Verify body sizes and streaming.
3. Before changing the frontend, test the API Worker route with two distinct
   visitor IPs and confirm audit/rate-limit identities remain distinct. Confirm
   spoofed IP headers sent directly to Railway do not change client identity.
   Immediately after legitimate test requests, check the operations console's
   Encryption checks: "Visitor IPs from the Worker" must be ok. This means the
   latest authenticated visitor-IP metadata within five minutes was accepted; it
   is not an all-requests guarantee. Check the retained authenticated-refusal
   count and verify it is not increasing under legitimate traffic.
   Direct spoofing tests increment a separate unauthenticated count and do not
   change verified Worker health. Unauthenticated claims may come from direct
   traffic or a mismatched secret: they cannot prove a Worker fault. If legitimate
   test requests do not produce authenticated samples, stop and inspect the
   Worker headers and secret; zero refusals alone is not proof of health.
   The check warns when, in the last five minutes, visitor-IP claims arrived
   without a valid secret and none with one: if the Worker is live, its secret
   no longer matches Railway's (visitors are then grouped under its address); a
   trusted sample always takes precedence. It is not_measured when nothing at all
   arrived in the window. It fails on a recent authenticated malformed IP and
   recovers after valid authenticated metadata, retaining historical counts.
   Test Cloudflare API login directly, then update `EXPO_PUBLIC_BACKEND_URL` and
   rebuild the Vercel frontend. Its helpers already append `/api/...` paths.
   Check the browser Network tab: calls should go to Cloudflare, not Railway.
4. Verify the full user path: login/logout, create/read/update, uploads, document
   downloads, reset/invite/scan links, passkeys where configured, and user roles.
   Preserve the existing bearer/cookie transport settings during this migration.
5. Inventory every other client: native app builds, partner API integrations,
   external monitors and webhooks. Reconfigure/rebuild them to use Cloudflare;
   never embed the origin secret in a client. For installed native apps, publish
   the new Cloudflare-URL build, then raise `MIN_APP_VERSION` while the old direct
   endpoint still works. Wait for old builds to migrate before enforcing; otherwise
   they cannot retrieve `/api/app-config` and will not show the update prompt.
   Server-generated absolute URLs may
   also need their public base configuration updated independently.
6. The signed CarTrust callback `/api/kredo/cartrust/callback` is **not exempt**.
   Move the vendor callback URL to the Cloudflare endpoint and test delivery before
   enforcement. Its existing HMAC verification must stay enabled. If any integration
   cannot migrate, keep enforcement off pending an explicit reviewed alternative.
7. Recheck visitor IP attribution and rate limiting after the frontend rebuild.
   Neither unverified CF headers nor arbitrary forwarded-IP chains are trusted.
   Missing/malformed authenticated IP metadata falls back to existing proxy logic;
   do not proceed if testers are grouped under a Worker egress IP.
8. Check Railway's configured health-check path. Use the existing exact live/ready
   GET endpoints. Direct on-call status checks must migrate or explicitly present
   the server-side credential in addition to their existing status token.
9. Update GitHub Actions repository variable `UPTIME_WEB_URL` to the Cloudflare
   frontend URL if it still targets the Vercel-protected address. Also set
   `UPTIME_EDGE_API_URL` to the Cloudflare base URL, with no `/api` suffix. This
   enables a separate `/api/app-config` probe which requires HTTP 200 plus valid
   version JSON: SPA fallback HTML is a failure. It can detect origin-secret
   mismatch once enforcement is enabled; while off it does not prove the secret
   matches. Retain the direct API `/live` probe to distinguish origin availability
   from public-route failure. Run the Uptime workflow manually after configuring.
   This extra probe is disabled until the repository variable is populated.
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

## Authenticated visitor IP contract

`X-TradeApp-Client-IP` is accepted only with one valid `X-TradeApp-Origin-Secret`,
including when enforcement is off, so migration traffic retains correct IP-based
limits. IPv4 and IPv6 literals are supported. Duplicates, lists, scoped IPv6,
non-ASCII values and malformed IPs are ignored, and so are non-public addresses (private, loopback,
link-local, CGNAT, multicast, reserved). An IPv4-mapped IPv6 address counts as its IPv4 address. Every refused
value is counted, warned about at most once a minute, and shown as historical diagnostic data in the operations console. Unauthenticated claims are never attributed to the Worker as verified failures. Both custom headers are consumed
before downstream handlers. A strong configured secret is required for IP trust
even in off mode; an empty matching header never establishes trust.

The middleware records the parsed identity in a server-side ASGI scope field.
`governance.request_ip` (login limits/partner allowlists) and governance audit
context (used by threat detection) read that field. No client can set it as an
HTTP header. Requests without authenticated IP metadata retain the prior
`TRUSTED_PROXY_HOPS` behavior. The Worker must use Cloudflare's incoming visitor
metadata, not an unverified client-defined header.

The console separates current authenticated metadata health from lifetime refusal
counts. Direct rejected claims remain visible without poisoning the Worker check.
The status uses the most recent authenticated sample and expires to not_measured
after five idle minutes; it does not certify that every request is healthy. Counts
are local to one process and reset on restart. Generic origin-gate rejections
without any visitor-IP header are not included in these metadata counters; the
external gated API probe remains necessary to detect public API failures.
