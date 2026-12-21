# Web session cookies (#71, #320)

The API and app switches are off by default. This describes the proposed release and its checks. No live activation is implied.

## Paired credentials (#1444)

Deploy API support first. With both cookie switches enabled, new clients request split=1. A web2 selector names
a pair of __Host-tradeapp_access_ and __Host-tradeapp_refresh_ cookies with the same flags as legacy cookies.
Only access exchange, renewal and logout select refresh. Exchange replaces access without extending idle time.
Legacy clients can still sign in. On rollback, clients that cannot read the new selector must sign in again.
Verify both Set-Cookie fields arrive separately through the proxy and that logout clears the pair.

## Protocol

The web client marks requests with `X-Session-Transport: cookie` and includes credentials. Session responses expose a
non-authorizing `session_ref`, `session: cookie` and a null token. The app stores only the accepted selector, which it
sends as `X-Session-Reference`. Each legacy selector names one host-only `__Host-tradeapp_session_*` cookie. The cookie contains
the signed session, uses Secure, HttpOnly, SameSite=Strict and Path=/, and expires with the JWT. A request requires both
the selector and its matching cookie to authenticate. Native and legacy clients keep the bearer protocol.
Only the selected name is parsed across all Cookie fields. The server ignores malformed unrelated values and rejects
duplicate selected names. A malformed successful JSON response on a session route returns a generic 502 so a partial
token cannot reach the browser. The edge preserves commas in ordinary cookie values when removing credentials.

The [middleware](../../backend/core/session_cookie.py) checks the allowed Origin even for initial sign-in and sign-out.
The browser preflights the custom headers on cross-origin requests. A mixed transport or a cookie request to a disabled
API returns 409. Download grants remain short-lived and document-specific. Keep the script policy tight because code
running in a signed-in page could still request data while the session is active.

```mermaid
sequenceDiagram
  participant App as Browser app
  participant Jar as HttpOnly cookie jar
  participant API as API
  App->>API: Renew selected credential
  API->>API: Verify family and rotate
  API-->>Jar: Set a new cookie under a distinct name
  API-->>App: Return reference and clock
  alt Same generation and previous selection
    App->>App: Commit new reference and clock
  else Signed out or replaced
    App->>App: Discard late answer
  end
```

[The app](../../mobile/src/api.ts) checks the receipt before selecting the new credential. A subsequent rotation removes
the selected cookie's predecessor, leaving the current and preceding cookies during normal use. Unaccepted responses
can leave unused cookies until expiry. Sign-out clears the local selection immediately, queues its reference for retry,
and expires the selected cookie and its predecessor on server success. If the browser has discarded the cookie, the
reference alone cannot prove ownership for revocation. JWT expiry and the server's idle deadline still apply.

## Release checks

1. Use a test site first. Verify same-site HTTPS, a restrictive script policy, the exact app origin in
   `CORS_ALLOWED_ORIGINS`, and forwarding of the two custom request headers, cookies and each separate Set-Cookie
   response. Keep private API responses out of browser, worker and proxy caches.
   On a shared host, check that the [edge proxy](../../infrastructure/cloudflare/worker.mjs) strips TradeAPP session
   cookies and identity headers from the request sent to the static site. Check both session headers and all rotation
   cookies survive on the API path. A request with a cookie remains ineligible for the shared asset cache.
2. Enable `WEB_SESSION_COOKIE` on the API first. Confirm a native sign-in, renewal and sign-out continue to work.
3. Point the test web build at that API and set `EXPO_PUBLIC_WEB_SESSION_COOKIE=true`. Rebuild. The app discards any
   existing bearer on a transport switch and attempts to revoke it. This requires signing in again. Confirm the old
   bearer is absent from browser storage. Never record cookie values, session references or request bodies.
4. Sign in, reopen the installed app and load a protected page and a PDF. Confirm an active tab renews and a second tab
   follows its clock. Leave both idle through the warning. Confirm expiry explains the return to sign-in.
5. Repeat with a slow request, a sign-out, a different account and an offline logout. Check that the old answer cannot
   displace a new selection or cause a load-error notice. Reconnect and verify revocation while the cookie still exists.
   Confirm a missing or disallowed Origin on a cookie-mode write is refused.
6. Roll back the web build first if needed. Allow old builds and pending logouts to finish before disabling the server
   switch. A bearer build stores a browser-readable token again. Recheck any deployment decision separately.

## Development status (16 December 2026)

- The development API (`tradeapp-api`, Railway development) has `WEB_SESSION_COOKIE=true` since 16 December. Probes through the development gateway confirmed that both session headers reach the API: a cookie request from another origin and a malformed reference are refused with 403. Requests without the transport header (native apps and the current web build) are unchanged.
- The web app is served from the Cloudflare development web origin, which publishes the CI web export from `main`. The export reads `EXPO_PUBLIC_WEB_SESSION_COOKIE` from the GitHub repository variable of that name (set to `true`). The web build switches to cookies only once the `ci.yml` change that passes it is on `main`. The publisher's release tag (`releaseTag` in `infrastructure/cloudflare/web/publish.mjs`) includes the setting, so changing only the variable publishes a new build on the next `main` run, and the same setting again is skipped.
- Still to do before #71 closes: steps 3 to 5 above on a real phone and a desktop browser, including the sign-out checks moved from #320, and confirming that the gateway keeps each Set-Cookie on sign-in and renewal.

## Revision history

| Date | Scope | Change |
| --- | --- | --- |
| 2026-12-14 | #71 and #320 | Added per-credential cookie selection, renewal, sign-out and rollout checks. |
| 2026-12-16 | #71 | Development: API switch on, gateway headers checked, web export wired to the repository variable. |
