# Progressive web app architecture

> **Historical baseline — 9 December 2026; not yet re-verified against current main (12 December 2026).** Do not treat this reference as a current deployment or business-rule certification. Reconciliation is tracked in [#909](https://github.com/seantunley/tradeapp/issues/909).

**Living reference — v3.0 | 2026-12-09**  
**Inspected baseline:** [main @ 7f4dd8cc](https://github.com/seantunley/tradeapp/tree/7f4dd8cc5cb00583186e71567c43f6e9a03ce164). Code and repository evidence only; no live configuration or test certification. Proposed controls are explicitly identified. See [maintenance index](technical-reference.md).

## 1. Runtime and installation

```mermaid
flowchart TD
  B[Browser or installed PWA] --> W[Expo Router web shell]
  W --> A[Auth context and screen routes]
  A --> F[API client]
  F --> E[Edge and backend]
  B --> S[Service worker]
  S --> C[(Shell and static cache)]
  S --> N[Network]
  M[Web manifest] --> B
  P[Web push] --> S
```

### Dealer layout on phones (#1070)

The same web build serves an installed PWA and a browser tab. [The dealer shell](../../mobile/app/(app)/_layout.tsx) and [dealer screens](frontend-architecture.md) use the existing 960 CSS pixel breakpoint. Below it, Home, Get cover, Give cover, Valuations and More share the phone navigation. History is under More. Scan, Submit and full vehicle details have their own back controls. At 960 and above, the desktop sidebar, tables and five-step capture stay in place. Admin routing is separate.

Get cover loads drafts and in-progress valuations on demand. The [disc photo chooser](licence-disc-scanning-architecture.md) starts on the tap. The one-use image stays in memory. Capture keeps photos before body panels and shows a running parts total. Give cover uses the loaded queues for filters and Saved, with Skip car inside Vehicle actions. The browser retains its PDF preview and download path. This layout change adds no offline writes, service worker caching rules or manifest changes.

### Installation

The manifest uses standalone display, root scope and home-screen shortcuts for submit, scan and history. Production web registers /sw.js on HTTPS (localhost exception); dev unregisters workers; native builds do not use this browser service worker. iOS installation uses browser-specific guidance rather than assuming an install event.

## 2. Cache and offline contract

```mermaid
flowchart TD
  Q[Fetch request] --> X{Same-origin GET and not API?}
  X -->|No| N[Network only]
  X -->|Yes| Y{Request type}
  Y -->|Navigation| P[Network first, 4 second race]
  P -->|Unavailable or timed out| C[Cached shell]
  C -->|Missing and network fails| O[Offline page]
  Y -->|Hashed Expo static asset| H[Cache first]
  Y -->|Icons assets manifest| R[Cached copy then refresh]
  Y -->|Other| N
```

Service worker v2 has separate shell and static caches. Static immutable cache is trimmed toward 150 entries. Only successful basic same-origin cacheable responses are storable; no-store excludes storage. /api/ paths and cross-origin requests bypass worker caching; verify exact API root and asset route behavior when routing changes. On activation old TradeAPP caches are deleted and clients claimed. Change VERSION when worker behavior changes.

Offline shell availability is not offline trading. Server-backed drafts, submissions, valuations, offers and sessions need network access; no verified durable offline transaction queue or conflict-resolution protocol is established by this worker. Online status is browser connectivity, not proof API readiness. Preserve user feedback and prevent duplicate actions when connectivity returns.

### API refusal and revalidation (14 December 2026, #361)

The Worker checks limiter configuration before an API origin fetch. A denial
or service failure returns a direct uncached 429 or 503 with `Retry-After`.
Neither path consults the asset cache or the offline page. The JSON client
retains only bounded in-memory wait deadlines for repeated business operations.
The service worker caches no refusal or deferred write, and the client sends
no automatic request when a deadline expires.

## 3. Sessions, updates and notifications

```mermaid
sequenceDiagram
  participant S as Service worker
  participant B as Browser
  participant A as App
  participant API as Backend
  S->>B: Generic push and event ID
  B->>S: Notification tap
  S->>A: Focus or open app with event ID
  A->>API: Fetch permitted details with the selected session
  API-->>A: Authorized result
```

AuthContext and api.ts manage session transport and session generation. On sign-out, clear credentials and release device registration; pending release can be retried. Cookie mode is conditional. Never place customer records, private PDFs or bearer tokens in worker caches. A stale response after account or dealership switch must not populate the new session.

Dealer application documents (#728) and the admin's copies of them are fetched with the sign-in and opened from memory (`openAuthedPdf` now takes the file's MIME type); neither the upload nor the download is cached by the worker, and the draft capability is sent only as a request header.

Cookie builds share a non-authorizing selector between tabs. SessionKeeper runs across reloads while a selected cookie
and the server family remain valid. The browser can apply an out-of-order response, but the app commits its selector
only against the original generation and selection. With no selector the app skips the startup profile request and a
signed-out read cannot raise an expiry notice. A failed sign-out retains the old selector for revocation retry while
its cookie exists. Test paired flags, offline logout and account changes using the [browser checklist](../deployment/web-session-cookie.md).
On a shared host the browser can send the API cookie even for a static asset. The
[edge proxy](../../infrastructure/cloudflare/worker.mjs) checks cache eligibility on the original request, then removes
the TradeAPP session cookies and identity headers from the copy forwarded to the static origin. The API receives
the selected cookie and custom headers. Test this split with the [mocked proxy tests](../../infrastructure/cloudflare/worker.test.mjs).

A session ends one idle window after the person's last work, whether the device is online or not (#714). All open tabs of the
browser share one clock and one sign-in, and a sign-out in one ends the others. An unfinished valuation stays in the
memory of its own tab and returns only when the same person signs in there again. It is never written to the device, so
closing or reloading the tab loses it. A saved draft is on the server and is not affected.

Release verification: install on Android and iOS, test first load and repeat load, offline shell and reconnect, no-store/API cache exclusion, expired sessions, logout/login as another user, worker update, push tap and offline release. Measure cold start separately from screen navigation and API latency; avoid relaxing security to hide a spinner.

Sources: [worker](../../mobile/public/sw.js), [manifest](../../mobile/public/manifest.webmanifest), [registration](../../mobile/src/pwa/pwa.ts), [root layout](../../mobile/app/_layout.tsx), [auth context](../../mobile/src/context/AuthContext.tsx), [API](../../mobile/src/api.ts). Update for worker/cache, install, auth, notification or offline changes.


## 4. Build, manifest and edge delivery
Repository mobile/package.json: Expo ~57.0.34, React 19.2.3, React Native 0.86.3. mobile/app.json declares version 1.0.7, Expo Router, Metro web bundler and single output. Native identifiers za.co.tradeapp.app, Expo Updates with fingerprint runtime policy; not proof of store release. Build: yarn build:web invokes expo export --platform web --output-dir dist --clear and checks zxing_reader.wasm. Vercel config sets this command; provider build overrides not verified.

| URL | Repository Vercel header / behavior |
| --- | --- |
| /sw.js | no-cache, max-age=0, must-revalidate; text/javascript |
| /manifest.webmanifest | application/manifest+json; public max-age=3600 |
| /_expo/static/* | public max-age=31536000 immutable |
| /media/<name>.<8 hex SHA-256>.(mp4\|vtt\|jpg) | public max-age=31536000 immutable; not intercepted by the service worker (#1109) |
| filesystem | serve real file |
| eligible navigation without extension | rewrite to /index.html, excludes _expo, assets and api |
| API | not part of SPA fallback; Cloudflare forwarding needs verification |
The CSP and permissions headers are in mobile/vercel.json. Runtime Worker policy at Cloudflare not verified; do not assume it respects origin no-store until checked.

For the development proxy, #1155 adds an optional fixed-category screening counter before forwarding or returning a Worker refusal. No page, service worker or browser makes a telemetry request to record it. The [Worker](../../infrastructure/cloudflare/worker.mjs) sends no request data to the counter and a failed write leaves caching, forwarding and the original response unchanged. The Security wall consumes the result through its existing administrator read.

## 5. Auth, startup and UI data loading
```mermaid
sequenceDiagram
 participant B as Browser
 participant S as Service worker
 participant R as Expo root
 participant A as Auth context
 participant API as API
 B->>S: Navigation
 S-->>B: Network shell or cached fallback
 B->>R: JS startup
 R->>A: Restore session
 A->>API: Validate current account
 A-->>R: Auth state and scope
 R->>API: Load screen data
 API-->>R: Authorized response
```
api.ts attaches bearer token or cookie transport, captures authGeneration before reading token and checks it again before sending. Acting dealership changes bump generation; in all view an explicitly chosen record dealership can be sent for a write. Late 401 from an older session cannot log out a newer session. This is not a universal response-discard guarantee: caller hooks must reject stale results. useLoadOnOpen drops responses after close or request input change; useScopedLoad scopes data by user and acting dealership, aborts on new loads/focus cleanup, retains previous same-scope data on failure, and supports skipUnchanged and change watching. No private API response should be placed in public SW cache. Offline shell does not mean queued offline writes.

Opening or refreshing the app at `/` passes the splash, then the [root layout](../../mobile/app/_layout.tsx) sends a signed-in dealer to Home. Home keeps its own view from the address: `worklist`, or `covers` for a dealer who gives covers. Anything else in the address is dropped. The rule is `rootRedirect` in [returnTo.ts](../../mobile/src/navigation/returnTo.ts).

live_changes.py watches submissions, cover_offers, cover_declines; process-local scoped counter digest, epoch, profile TTL 15 min and max 5000. Authenticated requests populate scope; membership/account/dealer writes invalidate profile; stale reads fenced. /api/changes returns null if unknown, client reloads authorized list. Multi-replica limitation explicit; do not horizontally scale without shared invalidation design.

### First sign-in and later launches (#962)

A new web session requests the same compact dealer view as a restored session. The app adds the startup query at dispatch, so credential ordering, challenge handling and error reporting continue to use the original paths. The service worker still excludes the API. Test both a clean sign-in and a reload, including the group switcher and the province on a new submission.

## 6. Configuration and native/web separation
| Variable | Location | Meaning |
| --- | --- | --- |
| EXPO_PUBLIC_BACKEND_URL | Vercel build | API base URL, public |
| EXPO_PUBLIC_APP_ECONOMY_MODE | Vercel build | Development manual monitoring behavior |
| EXPO_PUBLIC_DEALER_REDESIGN | Vercel build | UI rollout; visible preview and production names |
| EXPO_PUBLIC_WEB_SESSION_COOKIE | Vercel build | exact true; paired with backend WEB_SESSION_COOKIE |
| WEB_PUSH_VAPID_PRIVATE_KEY / WEB_PUSH_CONTACT | Railway | both required to enable Web Push; private key never frontend |
| PUSH_IMAGE_URL | Railway | optional public notification logo |
| MIN_APP_VERSION / IOS_STORE_URL / ANDROID_STORE_URL | Railway | update gate and store targets |
| CORS_ALLOWED_ORIGINS / WEBAUTHN_ORIGINS | Railway | real PWA domains |
WebPush state supports unsupported, off-on-server, default, denied and on. Registration obtains public VAPID key; subscription/device secret and release managed through auth lifecycle. Native uses FCM/APNs, not SW. Do not put confidential payload in push; fetch current permitted details on tap.

## 7. Verification checklist
Test first launch, warm reopen, deep link on installed PWA, Android/iOS install and standalone mode, first-time offline (no shell) vs previously loaded offline, expired auth, airplane mode then reconnect, account switch and group switch, failed write vs unknown outcome, cached static JS after deployment, service worker version upgrade, push permission denied, notification tap after logout, scan WASM load and camera permission. Inspect browser Cache Storage for private API data, devtools network for cache-control and timing, no-store at Cloudflare and origin, and stale response suppression. Record build ID, device/OS, browser version, scope, network and actual result. See [performance](performance-architecture.md) and [hosting snapshot](hosting-configuration-2026-12-09.md).


## 4. Exact service worker execution and privacy limits

[public/sw.js](../../mobile/public/sw.js) VERSION=v2, caches tradeapp-shell-v2 / tradeapp-static-v2. Install precaches /offline.html and /icons/icon-192.png, skipWaiting; activation deletes other tradeapp-* caches and clients.claim. Does not clear unrelated browser caches. Same-origin GET only, API pathname starts /api/ excluded before navigate; non-GET/cross-origin network. Exact /api without slash is not matched by current worker exclusion, and storable() only checks ok/basic/no-store, not private/Authorization/Cookie/MIME: privacy depends on correct shell/static response and edge policy; document as boundary and add tests before claiming no possible private cache.

| Request | strategyFor | Behaviour |
| --- | --- | --- |
| GET navigation same-origin non-API | page | Network first, race4s, successful storable response stored as / |
| GET /_expo/static/* | immutable | Cache first, fetch miss, cache eligible, trim static limit150 |
| GET /assets/*, /icons/*, favicon, manifest | refresh | Cached hit immediately, refresh via waitUntil; miss network |
| Other or non-GET / cross-origin /api/* | network | Not intercepted |
| Fetch response | storable | res.ok, type basic, no no-store directive |

Page timeout returns cached shell if exists, otherwise awaits original network; if network rejects falls back offline.html or Response.error. 4s not hard network timeout and request not aborted. Network response may still cache late; navigation successful non-HTML not explicitly filtered by storable. Static trim applies to immutable branch and is best-effort asynchronous, not byte cap/global guarantee. Refresh path cache write not awaited separately in callback. No background sync mutation queue or offline authenticated database, no automatic offline submit guarantee. Installed PWA opens shell offline; new data and actions need network/auth. Cloudflare edge stricter static JS/CSS eligibility and API no-store; browser SW different policy; see [edge](cloudflare-live-configuration-2026-12-09.md).

```mermaid
flowchart TD
 A[Fetch event] --> B{Same-origin GET and not /api/}
 B -->|No| N[Network untouched]
 B -->|Yes| C{Navigation}
 C -->|Yes| D[Race network and 4s]
 D -->|Network response| R[Return and store eligible shell]
 D -->|Timeout or failure| H{Cached shell}
 H -->|Yes| S[Return shell]
 H -->|No| F[Await network or offline page]
 C -->|No| I{Static or assets}
 I -->|Hashed prefix| K[Cache first and trim]
 I -->|Icons assets manifest| W[Stale while refresh]
 I -->|Other| N
```

Manifest id=/, name TradeAPP, en-ZA, start_url /?source=pwa, scope/, standalone display override window-controls-overlay/standalone, any orientation, black theme/background, icons192/512/maskable512, shortcuts submit/scan/history. These routes still require appropriate auth/navigation. Root layout registers production HTTPS service worker; check exact supported environment in pwa module. Native updateGate separate: numeric dotted version compare, fetch /api/app-config, show noncancelable update prompt and store link when below min, fail open on error; no web enforcement. Do not claim app config alone blocks malicious API client.

Push handler accepts generic title≤80/body≤200, event_id regex word/hyphen1–64; title/body payload can still contain private text if sender wrong, so sender must remain generic. Notification tap closes notice, focuses same-origin window, posts tradeapp-push-open with event_id or opens /?push_event=<encoded>. Details fetched authorized by current session, never infer authority from push ID. Logout releases device subscription/secret; pending native release stored for retry if offline. See [frontend](frontend-architecture.md) and auth transport. No push content read in live inspection.

Test fresh install, warm shell, slow response with/without cache, expired session, same-origin /api and /api/ paths, non-HTML navigation, private/no-store/cookie response, immutable cache count, update v2->next and rollback, hidden tab, offline logout, push wrong session, permission denied, iOS/Android browser install and native update gate. Source tests indexed in [testing](testing-and-quality.md), no browser/device run performed.

## Regional invitations and account settings

[Session bootstrap](../../mobile/src/context/AuthContext.tsx) keeps the reduced startup response, clears the acting dealer for regional users and skips push registration. Regional sessions ignore notification-driven vehicle navigation. Confirm both refresh and sign-out in a browser before rollout.

## Private image revalidation (#609, in review)

The [Worker](../../infrastructure/cloudflare/worker.mjs) accepts the existing private browser policy on an exact ad image path with matching ETag. The same policy covers eligible vehicle photo links, including recon images. Each GET still reaches the API for authorization. CDN storage remains disabled and the service worker continues to exclude API responses. A response containing a cookie, unexpected variance or a mismatched validator falls back to no-store.

## Web traffic attribution (#1050)

A phone running the installed PWA appears under Web app. The [API meter](../../backend/core/ops_inbound.py) recognises cookie transport, allowed origins and same-origin browser fetch metadata. The [shared client](../../mobile/src/api.ts) adds a platform header only on native dispatches. Existing web builds can therefore contribute on the first qualifying request after the API rolls out. A cache hit or offline navigation generates no server request. Page-load timing still depends on separately enabled client sampling.

## Shared valuation page on the web (#1092)

The shared page works in any browser with no sign-in, at `/share#<token>`: the token stays in the address fragment, so the web host, CDN and any analytics see only `/share`. On the web the page discourages saving it: a faint watermark naming the sharer and the time it was shared, the page hidden while its tab is not in front, Print Screen and the print and save shortcuts blocked, printing showing a notice instead, and no copy, selection or context menu. These are deterrents, not a lock: a camera pointed at the screen still works, and a copy already made cannot be revoked. The guards switch off while another page (sign-in) is on top.

## Focus ring on framed fields (#1132, in review)

The keyboard focus ring (a white ring with a black edge) is set once for every screen in `mobile/public/index.html`. A text input that draws its own border carries the ring itself. Many fields are a bordered frame with a bare input inside, plus an icon, an eye button or an "R". For those, a focus listener installed once from the root layout (`src/utils/focusFrame.ts`) tags the frame `data-input-frame`: the input's direct parent, when the input has no border, the parent has one, and the parent is about the input's height. The same module adds a small style tag (`FRAME_CSS`, as `redesign/fonts.ts` adds its page styles; the policy allows inline styles) that rings the frame and not the input, so no second box shows inside it. The rule is not in index.html, whose loading page is kept under 10 KB (`pwa.test.tsx`), and no field can take focus before the app has loaded. This replaces the price-field-only rule from #940 (`data-money-field`). The page's security policy allows no inline script, so the listener lives in the app bundle. Speed and cost: one listener and a style read on each focus; no network.

## Development web origin (#1174)

On 16 December 2026 the WEB_DEV binding went live. The binding on the [existing gateway](../../infrastructure/cloudflare/worker.mjs) changes the source of public files without changing the installed PWA origin. This preserves service worker scope and existing browser storage. A parallel origin URL has isolated storage and cannot prove that an installed app updates. Requests under /api stay on the API path. On the web origin a missing script or API route must return 404, never the app shell.

The [static origin](../../infrastructure/cloudflare/web/origin.mjs) serves the shell for extensionless navigation. Revalidate HTML and sw.js, keep hashed Expo assets immutable, and verify the versioned introduction MP4 supports byte ranges in Safari. On the existing URL verify an old installation updates, opens offline and still runs the scanner after reconnecting. [Rollback](deployment-and-release.md#cloudflare-development-web-origin-1174) keeps the public URL stable.

## Worker read continuity (#1158, in review)

For five dealer GETs the opt-in Worker path retries once after transport failure or a 502, 503 or 504 response without session cookies. A clean standby challenge carries no visitor credentials. Only a valid proof permits forwarding the original session through the existing origin gate. The Worker keeps the response private and tries the primary first again on the next request. Login, uploads, form actions, live listings and WebSocket handshakes keep the single-origin path.

See [development recovery](../modules/development-recovery.md) for configuration, verification and rollback.

## Private Backup NOC refresh and offline behaviour · #1168

The focused administrator route loads the Backup NOC separately from dealer traffic. Provider credentials remain on the server. Responses are private and no-store. The console pauses hidden polling and respects manual refresh in economy mode. Missing connectivity marks previous readings stale and blocks operator controls. Snapshot and recovery commands have no offline replay queue.

[Backup NOC implementation and activation](../modules/backup-noc.md) covers this change against the #1164 base. This is source evidence for the development PR only.

### Unknown addresses (#415)

An address the app doesn't have renders `mobile/app/+not-found.tsx` ("Page not found", Go to Home, Help & support). `+not-found` is in the root layout's public routes (`mobile/app/_layout.tsx`), so the installed app and the browser show it signed in or out instead of jumping to Home or sign-in. The expo-router sitemap route is off (`app.json`), so `/_sitemap` shows the same page.

## Revision history

| Date | Version | Change |
| --- | --- | --- |
| 2026-12-09 | 1.0 | Initial living reference; refresh with relevant changes |
| 2026-12-09 | 2.0 | Expanded implementation contracts, configuration and verification |
| 2026-12-09 | 3.0 | Source-depth implementation, configuration, sequence/state and failure contracts |
| 2026-12-13 | 3.1 | Added how a session ends across tabs and offline (#714). Only that paragraph was checked. |
| 2026-12-14 | 3.1.1 | Covered selected cookies, activity renewal and offline logout (#71, #320). Source review limited to session handling. |
| 2026-12-14 | 3.2 | Added what the address keeps when the app opens or refreshes at Home (#978). Only that paragraph was checked. |
| 2026-12-14 | 3.3 | First sign-in and later launches (#962). Reviewed the changed contract only. |
| 2026-12-14 | 3.4 | Private image revalidation in review for #609. Scope limited to this change. |
| 2026-12-14 | 3.5 | Explained why rate limit responses never enter the offline cache (#361). Review limited to this section. |
| 2026-12-13 | 3.6 | Regional invitations and account settings (#748). |
| 2026-12-14 | 3.7 | Web traffic attribution (#1050). Review limited to this change. |
| 2026-12-14 | 3.8 | Added the shared phone web layout, upload entry and desktop boundary (#1070). |
| 2026-12-15 | 3.9 | Shared valuation page guard on the web (#1092). Only this change was reviewed. |
| 2026-12-15 | 3.10 | Shared page address fragment and deterrent wording (#1092 review). Only this change was reviewed. |
| 2026-12-15 | 3.11 | Year-long immutable cache for content-hashed public media (#1109). Only this change was reviewed. |
| 2026-12-15 | 3.12 | Focus ring on framed fields (#1132). Only this section was reviewed. |
| 2026-12-15 | 3.13 | Framed-field focus rule added by the app, not the loading page (review of PR 1134). Only this section was reviewed. |
| 2026-12-16 | 3.14 | Covered development origin changes and installed app checks (#1174). Review limited to this section. |
| 2026-12-16 | 3.15 | Verified the existing PWA origin after the development switch and documented gateway screening counts (#1155, #1174). |
| 2026-12-15 | 3.16 | Worker read continuity for development (#1158). |
| 2026-12-15 | 3.17 | Private backup evidence (#1168, scoped review). |
| 2026-12-16 | 3.18 | Unknown addresses show the branded not-found page (#415). Only this paragraph was checked. |
