# The web session cookie (SEC-11, #71)

Without this, the web app keeps its session token in browser storage, where any script that gets into the page (a compromised package, an injection) can read it and act as the user. With it switched on, the session lives in a cookie the server sets:

| Cookie attribute | What it does |
|---|---|
| `__Host-tradeapp_session` | Host-only; the `__Host-` prefix means it can't be set for a parent domain |
| `Secure` | Sent over HTTPS only |
| `HttpOnly` | No script can read it |
| `SameSite=Strict` | Never sent from another site |

The page never sees the token. Phones are unaffected: they keep their bearer token in the device keychain.

**It is built but switched off.** Browsers drop cookies between unrelated sites, so it needs the web app and the API on one site.

## Switching it on

1. **Custom domains.** Put the web app on `app.tradeapp.co.za` (Vercel) and the API on `api.tradeapp.co.za` (Railway).
   - Keep the generated domains working during the move.
   - Export the existing DNS (including MX, SPF, DKIM and DMARC) before changing anything.
2. **Railway.**
   - Add `https://app.tradeapp.co.za` to `CORS_ALLOWED_ORIGINS`.
   - Set `WEB_SESSION_COOKIE=on`.
   - Update `APP_BASE_URL`, `APP_PUBLIC_URL`, `PUBLIC_BASE_URL`, `OPS_API_HOST`, `OPS_TLS_HOSTS`, `WEBAUTHN_RP_ID` and `WEBAUTHN_ORIGINS` for the new hostnames. Passkeys made on the old domain must be enrolled again.
3. **Vercel.**
   - Set `EXPO_PUBLIC_BACKEND_URL=https://api.tradeapp.co.za` and `EXPO_PUBLIC_WEB_SESSION_COOKIE=true`, then rebuild.
   - Add `https://api.tradeapp.co.za` to the CSP `connect-src` in `mobile/vercel.json`.
4. **Check in a real browser.**
   - Sign in: the cookie is set, nothing is in local storage, and `/api/auth/me` answers.
   - Every screen and PDF download works.
   - Sign out: the cookie is gone.
   - A request from another origin is refused.
   - Then close #71.

**Turning it off again:** remove both settings. The app falls back to the bearer token at the next sign-in.

## How it works

- **Server** (`backend/core/session_cookie.py`, one middleware):
  - for a request marked `X-Session-Transport: cookie`, a session token in an `/api/auth/*` answer moves into the cookie, and the body says `"token": null, "session": "cookie"`;
  - the cookie then stands in for the `Authorization` header, so every existing check works unchanged;
  - a bearer header always wins;
  - `POST /api/auth/logout` expires the cookie;
  - the download grant (a five-minute link token for one document) stays in the body.
- **Forged requests (CSRF):** a change authenticated by the cookie needs the `X-Session-Transport` header, which forces a CORS preflight, and an `Origin` on the CORS allowlist. `SameSite=Strict` already keeps the cookie off other sites.
- **App** (`mobile/src/api.ts`): `withSession()` adds the cookie credentials and the header in cookie mode, or the bearer token otherwise. Every request and PDF download goes through it.
