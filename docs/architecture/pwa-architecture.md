# Progressive web app architecture

> **Historical baseline — 9 December 2026; not yet re-verified against current main (12 December 2026).** Do not treat this reference as a current deployment or business-rule certification. Reconciliation is tracked in [#909](https://github.com/seantunley/tradeapp/issues/909).

**Living reference — v3.0 | 2026-12-09**  
**Inspected baseline:** [main @ 7f4dd8cc](https://github.com/seantunley/tradeapp/tree/7f4dd8cc5cb00583186e71567c43f6e9a03ce164). Code and repository evidence only; no live configuration or test certification. Proposed controls are explicitly identified. See [maintenance index](technical-reference.md).

## Foreground dealer changes (#1437)

The [service worker](../../mobile/public/sw.js) leaves API traffic to the network. [The visible page](../../mobile/src/redesign/useChangeWatch.ts) opens a private, uncached change stream using the current sign-in. Hidden pages close the connection. The next visible session reads a fresh snapshot. When streaming fails the app checks JSON versions until streaming recovers. Offline changes can only appear once a server read succeeds.

## Inspection audio in phone browsers (#1450)

After an explicit voice start, the supported browser mixes microphone and remote tracks with Web Audio for MediaRecorder. The completed clip uploads as a binary body. One failed upload stays in memory for retry or confirmed discard, so a page reload can lose it. Draft checkpoints store IDs. The web player loads one authenticated blob only on demand, revokes the object URL when closed or unfocused and ignores late responses after an account change. Use the ordinary form when recording is unavailable.

## Inspection pricing reads (#1414)

The [request client](../../mobile/src/api.ts) treats the exact estimate and research status POST routes as reads. A poll preserves the acting dealership and leaves unrelated reads in progress. An account change or a new vehicle invalidates a pending response. The [estimator](../../mobile/src/features/submit/useReconSuggestions.ts) polls claim IDs only and refreshes full prices after completion. Reopening a draft can resume status checks without buying research.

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

The manifest uses standalone display, root scope and home-screen shortcuts for submit, scan and history. Production web registers /sw.js on HTTPS (localhost exception); dev unregisters workers; native builds do not use this browser service worker. iOS installation uses browser-specific guidance rather than assuming an install event. The page asks for the `black` status bar, so an installed iPhone app starts below the clock (#1338). An iPhone keeps the choice made when the icon was added: an older icon changes only when it is removed and added again.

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

The v3 service worker keeps the generic HTML shell separate from up to 150 static entries. It bypasses the API root and descendants, cross-origin requests, non-GET methods and requests with Authorization or Range. Activation deletes older TradeAPP caches and claims clients. The first online navigation after an upgrade repopulates the shell. Until then the precached offline page is the fallback.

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

AuthContext and api.ts manage session transport and session generation. On sign-out, clear credentials and release device registration; pending release can be retried. The release is written down first and sent beside the sign-out, for eight seconds at most, so a connection that hangs no longer keeps the account open on screen (#1499). A device registered by an older app without a secret needs the session for its release and holds the sign-out for three seconds at most. The next person's registration waits for both the release and the browser's unsubscribe. Cookie mode is conditional. Never place customer records, private PDFs or bearer tokens in worker caches. A stale response after account or dealership switch must not populate the new session.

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

A session ends one idle window after the person's last work, whether the device is online or not (#714). On a phone that is
12 hours for dealers and their managers (#1553); see [Security](security-architecture.md). All open tabs of the
browser share one clock and one sign-in, and a sign-out in one ends the others. An unfinished valuation stays in the
memory of its own tab and returns only when the same person signs in there again. It is never written to the device, so
closing or reloading the tab loses it. A saved draft is on the server and is not affected.

The installed app opened without a signal by someone who is signed in shows "Can’t reach TradeApp" and opens by itself
when the server answers. It no longer asks for a password (#1499). A screen that was never fetched shows "No connection"
in its own place, and the unfinished vehicle stays open behind it. While that vehicle holds unsaved changes the app never
reloads the page by itself. See
[Screens that can't be fetched](frontend-architecture.md#screens-that-cant-be-fetched-1499).

Release verification: install on Android and iOS, test first load and repeat load, offline shell and reconnect, no-store/API cache exclusion, expired sessions, logout/login as another user, worker update, push tap and offline release. Measure cold start separately from screen navigation and API latency; avoid relaxing security to hide a spinner.

Sources: [worker](../../mobile/public/sw.js), [manifest](../../mobile/public/manifest.webmanifest), [registration](../../mobile/src/pwa/pwa.ts), [root layout](../../mobile/app/_layout.tsx), [auth context](../../mobile/src/context/AuthContext.tsx), [API](../../mobile/src/api.ts). Update for worker/cache, install, auth, notification or offline changes.


## 4. Build, manifest and edge delivery
Repository mobile/package.json: Expo ~57.0.34, React 19.2.3, React Native 0.86.3. mobile/app.json declares version 1.0.7, Expo Router, Metro web bundler and single output. Native identifiers za.co.tradeapp.app, Expo Updates with fingerprint runtime policy; not proof of store release. Build: yarn build:web invokes expo export --platform web --output-dir dist --clear and checks zxing_reader.wasm. GitHub Actions runs the export before publishing to Cloudflare.

| URL | Development web header / behavior |
| --- | --- |
| /sw.js | no-cache, max-age=0, must-revalidate; text/javascript |
| /manifest.webmanifest | application/manifest+json; public max-age=3600 |
| /_expo/static/* | public max-age=31536000 immutable |
| /media/<name>.<8 hex SHA-256>.(mp4\|vtt\|jpg) | public max-age=31536000 immutable; not intercepted by the service worker (#1109) |
| filesystem | serve real file |
| eligible navigation without extension | rewrite to /index.html, excludes _expo, assets and api |
| API | not part of SPA fallback; Cloudflare forwarding needs verification |
The CSP and permissions headers are in [the web policy](../../infrastructure/cloudflare/web/policy.json). Runtime Worker policy at Cloudflare not verified; do not assume it respects origin no-store until checked.

For the development proxy, #1155 adds an optional fixed-category screening counter before forwarding or returning a Worker refusal. No page, service worker or browser makes a telemetry request to record it. The [Worker](../../infrastructure/cloudflare/worker.mjs) sends no request data to the counter and a failed write leaves caching, forwarding and the original response unchanged. The Security wall consumes the result through its existing administrator read.

## 5. Auth, startup and UI data loading

**First visit (#1385).** Production web loads route scripts on demand. The [service worker](../../mobile/public/sw.js) can reuse previously requested hashed scripts and images. A cached shell alone cannot open a route whose script has never been downloaded while offline. The [sign-in form](../../mobile/src/redesign/auth/SignInRedesign.tsx) accepts typing while the browser fetches its fonts and photo. The narrow layout requests the 800-pixel image. The web check and sign-in itself still need connectivity. A dealer heading to Home starts loading its module after authentication, while a saved scan or shared car link retains its own destination.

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
api.ts attaches bearer token or cookie transport, captures authGeneration before reading token and checks it again before sending. Acting dealership changes bump generation; in all view a change to one of the manager's own cars names that car's dealership, and a cover on another dealer's car or an order on the VIN reports page is sent as all, which the server refuses until a dealership is chosen (#1499). The open car's page stays mounted behind the other tabs, so what is open says nothing about what a change is for. Late 401 from an older session cannot log out a newer session. This is not a universal response-discard guarantee: caller hooks must reject stale results. useLoadOnOpen drops responses after close or request input change; useScopedLoad scopes data by user and acting dealership, aborts on new loads/focus cleanup, retains previous same-scope data on failure, and supports skipUnchanged and change watching. No private API response should be placed in public SW cache. Offline shell does not mean queued offline writes.

Opening or refreshing the app at `/` passes the splash, then the [root layout](../../mobile/app/_layout.tsx) sends a signed-in dealer to Home. Home keeps its own view from the address: `worklist`, or `covers` for a dealer who gives covers. An administrator's section (`/?view=billing`) is kept the same way (#1505). Anything else in the address is dropped. The rule is `rootRedirect` in [returnTo.ts](../../mobile/src/navigation/returnTo.ts).

live_changes.py watches submissions, cover_offers, cover_declines; process-local scoped counter digest, epoch, profile TTL 15 min and max 5000. Authenticated requests populate scope; membership/account/dealer writes invalidate profile; stale reads fenced. /api/changes returns null if unknown, client reloads authorized list. Multi-replica limitation explicit; do not horizontally scale without shared invalidation design.

### First sign-in and later launches (#962)

A new web session requests the same compact dealer view as a restored session. The app adds the startup query at dispatch, so credential ordering, challenge handling and error reporting continue to use the original paths. The service worker still excludes the API. Test both a clean sign-in and a reload, including the group switcher and the province on a new submission.

## 6. Configuration and native/web separation
| Variable | Location | Meaning |
| --- | --- | --- |
| EXPO_PUBLIC_BACKEND_URL | Web build | API base URL, public |
| EXPO_PUBLIC_APP_ECONOMY_MODE | Web build | Development manual monitoring behavior |
| EXPO_PUBLIC_WEB_SESSION_COOKIE | Web build | exact true; paired with backend WEB_SESSION_COOKIE |
| WEB_PUSH_VAPID_PRIVATE_KEY / WEB_PUSH_CONTACT | Railway | both required to enable Web Push; private key never frontend |
| PUSH_IMAGE_URL | Railway | optional public notification logo |
| MIN_APP_VERSION / IOS_STORE_URL / ANDROID_STORE_URL | Railway | update gate and store targets |
| CORS_ALLOWED_ORIGINS / WEBAUTHN_ORIGINS | Railway | real PWA domains |
WebPush state supports unsupported, off-on-server, default, denied and on. Registration obtains public VAPID key; subscription/device secret and release managed through auth lifecycle. Native uses FCM/APNs, not SW. Do not put confidential payload in push; fetch current permitted details on tap.

## 7. Verification checklist
Test first launch, warm reopen, deep link on installed PWA, Android/iOS install and standalone mode, first-time offline (no shell) vs previously loaded offline, expired auth, airplane mode then reconnect, account switch and group switch, failed write vs unknown outcome, cached static JS after deployment, service worker version upgrade, push permission denied, notification tap after logout, scan WASM load and camera permission. Inspect browser Cache Storage for private API data, devtools network for cache-control and timing, no-store at Cloudflare and origin, and stale response suppression. Record build ID, device/OS, browser version, scope, network and actual result. See [performance](performance-architecture.md) and [hosting snapshot](hosting-configuration-2026-12-09.md).


## 4. Exact service worker execution and privacy limits

[public/sw.js](../../mobile/public/sw.js) uses tradeapp-shell-v3 and tradeapp-static-v3. Installation precaches /offline.html and /icons/icon-192.png. A fetch starts the navigation request immediately. Cache reads may fail without disabling online use. The browser can consume the response while waitUntil keeps the copy and eviction work alive.

| Request | Strategy | Behaviour |
| --- | --- | --- |
| Same-origin navigation outside the API | page | Network first, four-second race, store only eligible HTML at / |
| Fingerprinted Expo scripts, styles, fonts and images | immutable | Return hits without a network refresh |
| Other eligible assets, icons, favicon and manifest | refresh | Return the hit and refresh it in the background |
| Static URLs with a query, MP4 files and request exclusions above | network | Browser handles these directly |

Storage requires an unredirected basic 200 without private or no-store. Static writes reject HTML. If a navigation stalls, try the shell, otherwise keep waiting for the original request. On failure, fall back to the offline page. The timeout does not abort a late download. Trimming follows static writes and is an entry limit, not a byte guarantee.

```mermaid
flowchart TD
 A[Fetch event] --> B{Eligible public GET outside the API}
 B -->|No| N[Network untouched]
 B -->|Yes| C{Navigation}
 C -->|Yes| D[Race network and 4s]
 D -->|Network response| R[Return immediately]
 R --> J[Save eligible HTML in background]
 D -->|Timeout or failure| H{Cached shell}
 H -->|Yes| S[Return shell]
 H -->|No| F[Await network or offline page]
 C -->|No| I{Static or assets}
 I -->|Hashed filename| K[Cache first and trim after write]
 I -->|Icons assets manifest| W[Stale while refresh]
 I -->|Other| N
```

Manifest id=/, name TradeAPP, en-ZA, start_url /?source=pwa, scope/, standalone display override window-controls-overlay/standalone, any orientation, black theme/background, icons192/512/maskable512, shortcuts submit/scan/history. These routes still require appropriate auth/navigation. Root layout registers production HTTPS service worker; check exact supported environment in pwa module. Native updateGate separate: numeric dotted version compare, fetch /api/app-config, show noncancelable update prompt and store link when below min, fail open on error; no web enforcement. Do not claim app config alone blocks malicious API client.

Push handler accepts generic title≤80/body≤200, event_id regex word/hyphen1–64; title/body payload can still contain private text if sender wrong, so sender must remain generic. Notification tap closes notice, focuses same-origin window, posts tradeapp-push-open with event_id or opens /?push_event=<encoded>. Details fetched authorized by current session, never infer authority from push ID. Logout releases device subscription/secret; pending native release stored for retry if offline. See [frontend](frontend-architecture.md) and auth transport. No push content read in live inspection.

Test fresh install, warm shell, slow response with/without cache, expired session, same-origin /api and /api/ paths, non-HTML navigation, private/no-store/cookie response, immutable cache count, update v2->next and rollback, hidden tab, offline logout, push wrong session, permission denied, iOS/Android browser install and native update gate. Source tests indexed in [testing](testing-and-quality.md), no browser/device run performed.

## Regional invitations and account settings

[Session bootstrap](../../mobile/src/context/AuthContext.tsx) keeps the reduced startup response, clears the acting dealer for regional users and skips push registration. Regional sessions ignore notification-driven vehicle navigation. Confirm both refresh and sign-out in a browser before rollout.

## Private image revalidation (#609)

The [Worker](../../infrastructure/cloudflare/worker.mjs) accepts the existing private browser policy on an exact ad image path with matching ETag. The same policy covers eligible vehicle photo links, including recon images. Each GET still reaches the API for authorization. CDN storage remains disabled and the service worker continues to exclude API responses. A response containing a cookie, unexpected variance or a mismatched validator falls back to no-store.

## Web traffic attribution (#1050)

A phone running the installed PWA appears under Web app. The [API meter](../../backend/core/ops_inbound.py) recognises cookie transport, allowed origins and same-origin browser fetch metadata. The [shared client](../../mobile/src/api.ts) adds a platform header only on native dispatches. Existing web builds can therefore contribute on the first qualifying request after the API rolls out. A cache hit or offline navigation generates no server request. Page-load timing still depends on separately enabled client sampling.

## Shared valuation page on the web (#1092)

The shared page works in any browser with no sign-in, at `/share#<token>`: the token stays in the address fragment, so the web host, CDN and any analytics see only `/share`. On the web the page discourages saving it: a faint watermark naming the sharer and the time it was shared, the page hidden while its tab is not in front, Print Screen and the print and save shortcuts blocked, printing showing a notice instead, and no copy, selection or context menu. These are deterrents, not a lock: a camera pointed at the screen still works, and a copy already made cannot be revoked. The guards switch off while another page (sign-in) is on top.

## Browser tabs opened after a wait (#1499)

A browser may refuse a tab that is not opened straight from the press. The dealer's own report PDF now goes through [the shared PDF delivery](../../mobile/src/utils/guardedPdf.ts): it takes the tab at the press, fills it when the file arrives and says so when the browser refused it. The admin phone's valuation and reconditioning PDFs go the same way, and an error is told in plain words instead of the server's reply. The Trust Report sheet opens its link itself, from the press, and also says so when the tab was refused. The message offers Download only on a screen that has that button. Sharing a car has to make its link first, so [ShareCar](../../mobile/src/redesign/vehicle/ShareCar.tsx) checks whether WhatsApp's tab opened. If it didn't, the sheet says the link is ready, shows it and asks for a second tap, which opens it from the press. A browser doesn't tell the page whether an email opened, so after the first try the sheet only offers to tap Email again.

## Focus ring on framed fields (#1132)

The keyboard focus ring (a white ring with a black edge) is set once for every screen in `mobile/public/index.html`. A text input that draws its own border carries the ring itself. Many fields are a bordered frame with a bare input inside, plus an icon, an eye button or an "R". For those, a focus listener installed once from the root layout (`src/utils/focusFrame.ts`) tags the frame `data-input-frame`: the input's direct parent, when the input has no border, the parent has one, and the parent is about the input's height. The same module adds a small style tag (`FRAME_CSS`, as `redesign/fonts.ts` adds its page styles; the policy allows inline styles) that rings the frame and not the input, so no second box shows inside it. The rule is not in index.html, whose loading page is kept under 10 KB (`pwa.test.tsx`), and no field can take focus before the app has loaded. This replaces the price-field-only rule from #940 (`data-money-field`). The page's security policy allows no inline script, so the listener lives in the app bundle. Speed and cost: one listener and a style read on each focus; no network.

## Development web origin (#1174)

On 16 December 2026 the WEB_DEV binding went live. The binding on the [existing gateway](../../infrastructure/cloudflare/worker.mjs) changes the source of public files without changing the installed PWA origin. This preserves service worker scope and existing browser storage. A parallel origin URL has isolated storage and cannot prove that an installed app updates. Requests under /api stay on the API path. On the web origin a missing script or API route must return 404, never the app shell.

The [static origin](../../infrastructure/cloudflare/web/origin.mjs) serves the shell for extensionless navigation. Revalidate HTML and sw.js, keep hashed Expo assets immutable, and verify the versioned introduction MP4 supports byte ranges in Safari. On the existing URL verify an old installation updates, opens offline and still runs the scanner after reconnecting. [Rollback](deployment-and-release.md#cloudflare-development-web-origin-1174) keeps the public URL stable.

## Worker read continuity (#1158)

For five dealer GETs the opt-in Worker path retries once after transport failure or a 502, 503 or 504 response without session cookies. A clean standby challenge carries no visitor credentials. Only a valid proof permits forwarding the original session through the existing origin gate. The Worker keeps the response private and tries the primary first again on the next request. Login, uploads, form actions, live listings and WebSocket handshakes keep the single-origin path.

See [development recovery](../modules/development-recovery.md) for configuration, verification and rollback.

## Private Backup NOC refresh and offline behaviour · #1168

The focused administrator route loads the Backup NOC separately from dealer traffic. Provider credentials remain on the server. Responses are private and no-store. The console pauses hidden polling and respects manual refresh in economy mode. Missing connectivity marks previous readings stale and blocks operator controls. Snapshot and recovery commands have no offline replay queue.

[Backup NOC implementation and activation](../modules/backup-noc.md) covers this change against the #1164 base. This is source evidence for the development PR only.

## Open tabs during a web switch (#1201, #1202)

Previously opened tabs can still request a lazy script from the prior indexed release, even on a cold service-worker cache. The server keeps only available hashed script and stylesheet references across that switch. The PWA still rejects missing responses. A signed image can revalidate at the browser HTTP layer only. The API stays outside Cache Storage, including during offline use.

### Unknown addresses (#415)

An address the app doesn't have renders `mobile/app/+not-found.tsx` ("Page not found", Go to Home, Help & support). `+not-found` is in the root layout's public routes (`mobile/app/_layout.tsx`), so the installed app and the browser show it signed in or out instead of jumping to Home or sign-in. The expo-router sitemap route is off (`app.json`), so `/_sitemap` shows the same page.

## Service worker and web push failures are reported (#323)

A service worker that fails to register, and web push that fails to register again at sign-in, are reported to the System log (`reportCaught`) instead of being dropped. The app still runs without them, as before. Install and push banner dismissals in private mode stay silent, with the reason in the code.

## Vercel removed (#1265)

The web app is served only by the static web Worker behind the gateway; `mobile/vercel.json` and the Vercel ignored-build script are removed. Its cache headers come from the web publisher, not the gateway.

## Alert centre and a switch for every push (#449, #1282)

When a push arrives, the [service worker](../../mobile/public/sw.js) shows the generic notice as before and also posts `{type: "tradeapp-push"}` to every open window. The message carries nothing from the push. The app then reads its unread alert count (one small request). The notice still opens through `push/events/{id}`. Details: [notifications](notifications-architecture.md#alert-centre-built-449).

## Passkey offer after sign-in (#1308)

Passkeys stay web-only. The offer appears only where `PublicKeyCredential` reports a user-verifying platform authenticator (Face ID, a fingerprint or a screen lock), in the installed PWA and in a browser tab alike. The answer is kept per account in the device's local storage, so it is asked once per device and survives reloads. See [security](security-architecture.md#passkey-offer-after-sign-in-1308).

## Phone navigation and image transfer (#1302)

The gateway still prevents shared caching of private API data. The PWA reuses short-lived in-flight work in the page, with no new service worker cache. The active gallery can warm a second neighbouring photo on a reported fast web connection only after a real step and a ready selection. Save-Data, slow 2G and 2G disable speculative images. Check both an installed window and a browser tab after the next bundle update.

## Private search and offline behaviour (#1385)

[Vehicle search](../../mobile/src/redesign/submissions/useListPages.ts) posts its filters to a fixed API path. It stays outside the service worker asset cache and the [GET sharing logic](../../mobile/src/api.ts). A warm visit can reuse the current page after a matching scoped change check. A failed refresh can show the current page with Retry. A new filter cannot show that page as its answer. The service worker stores neither the typed term nor the exported records.

## Startup and request performance (#1444)

The exported HTML advertises up to three hashed Expo layout scripts for early download. Expo controls execution. Route preloading does not persist session or vehicle data in the service worker.

## Phone list rendering (#1444)

Phone browser and installed web layouts render a window of cards for My Valuations, own History and Deal Outcomes. Image reuse stays in session memory. The service worker does not store the report.

Current valuations, Deal outcomes and Cover deadlines are POST reads, so no cache holds a page or a search term. An installed app from before this change keeps using the earlier GET addresses until it updates. The Deal outcomes report is no longer one of the reads the Worker can take from the development standby ([core/standby.py](../../backend/core/standby.py)), which serves GETs only. The home summary still is.

## Cloudflare navigation hints (#1444)

A direct GET for a supported static route can start fetching its public route script while the browser parses the shell. This only applies to network responses. The router still determines execution and the service worker cache rules stay unchanged. There are no hints for API data, individual vehicles or large admin panels.

## Sign-in and session restore (#1444)

A static shell displays no account data. Protected launches start the session request during bundle initialization. Screens wait for acceptance of the current session. The startup payload carries the server clock and family deadline, avoiding a second session request. Public links skip this warmup.

The same answer carries `start`: the features that are on, the dealer's trading desk access and the unread alert count. [The app](../../mobile/src/features/session/start.ts) keeps them in memory only, for the sign-in that asked, and drops them when the sign-in or the dealership changes. An older server sends no `start`, and the app asks for each as before.

## Installed apps and the cockpit's sign-in check (#1459)

An installed app that has not updated yet has no check to show. The server's refusal then appears as "Confirm with your passkey or authenticator code". Updating the app, or signing in again, gets past it. Nothing about the check is stored on the device or by the service worker.

## Loading and response times (#1444)

The [public loader](../../mobile/public/index.html) moves one clipped strip through six messages. Logo motion starts after half a second. Reduced motion displays only the first line. The layout placeholders stay inert. This change introduces no boot script, extra asset, HTML cache or session data. Measure first contentful paint with the same origin, primed worker and cached scripts. Read the browser paint entries directly so the measurement avoids forcing layout during parsing.

## Support on installed clients (#1472)

Signed-in users can open tickets through Support or an authorised alert. A notification opens the server-provided ticket route through the existing account-bound tap flow. The ticket and screenshot endpoints require a current session and return private no-store responses. The picker resizes a screenshot locally. The stored image is fetched only on demand and the visible session owns the preview. The foreground check stops when the staff view is hidden. See the [helpdesk reference](../modules/helpdesk.md).

## Opening the NOC status page from an alert (#1468)

A NOC alert carries the path `/status`, which is now on the app's list of paths a notification may open. An administrator can open it while on the status page, the Operations console or the Backup panel, not only inside the main app. If the status page is already showing, no second copy is stacked. The page reads again when the app returns to the front, if its answer is more than 30 seconds old.

On an iPhone the app must first be added to the Home Screen, as for every other push. The status page says so and offers **Turn on** where the browser allows it.

### The app opens over https only (#1503)

An address typed without https goes to https with a 308 from the gateway, path and query kept. The installed app and its service worker already ran on https only.

## After the UX check of 25 December 2026 (#1536)

The web app's name, install banner and push fallback spell the brand "TradeApp". The manifest's id, scope and icons are unchanged, so an installed app stays the same app. The root layout reads a regional manager's address before the router tidies it.

## The help desk installs as its own app (#1554)

One site now offers two installable apps. TradeApp keeps the [root manifest](../../mobile/public/manifest.webmanifest). The help desk has [its own](../../mobile/public/helpdesk.webmanifest), with `id` and `scope` `/helpdesk`, its own name and its own [icon](../../mobile/public/icons/helpdesk/icon.svg).

- The export writes `helpdesk.html` from the finished `index.html` ([script](../../mobile/scripts/helpdesk-page.js)): the same app, with the help desk's title, manifest and icons in its head. The build fails if one of the texts it swaps is missing.
- `showApp()` in [pwa.ts](../../mobile/src/pwa/pwa.ts) makes the same switch when the address changes inside the running app, so the browser always offers the app of the page on screen.
- The install banner names the app of the page, and each app remembers its own dismissal. The notifications banner does the same: dealers are asked about covers, help desk staff about tickets (#1562). A browser that allowed notifications registers again at every start and sign-in, for staff as for dealers, because the server leaves out devices older than 30 days. Regional managers' devices are left out of this.
- The [worker](../../mobile/public/sw.js) keeps the help desk's page under its own key, so it opens without a signal and never in place of TradeApp's page.
- A push for the help desk carries `app: "helpdesk"` (#1562). The worker then shows the help desk's icon, and a tap brings forward an open help desk window or opens `/helpdesk`. Every other push looks for a TradeApp window or opens `/`.

Both apps share one address, so on one device they share one sign-in. Signing in to the help desk replaces the dealer sign-in there, and the other way round. Two separate sign-ins would need a second address. When TradeApp is already installed, some browsers offer the second app only from their own menu.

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
| 2026-12-16 | 3.18 | Background writes, fingerprinted assets and v3 cache eligibility (#1196). |
| 2026-12-16 | 3.19 | Open tabs during a web switch (#1201, #1202, scoped review). |
| 2026-12-16 | 3.20 | Pointed the PWA contract at the Cloudflare policy (#1174). |
| 2026-12-16 | 3.21 | Unknown addresses show the branded not-found page (#415). Only this paragraph was checked. |
| 2026-12-16 | 3.22 | Service worker and web push registration failures are reported (#323). Only this section was checked. |
| 2026-12-16 | 3.23 | Web hosting without Vercel (#1265). Only this section was checked. |
| 2026-12-17 | 3.24 | Alert centre and a switch for every push (#449, #1282). Only this section was checked. |

## Turning on push from Profile (#1386)

The dealer Profile's Notifications card starts with a **This device** line ([DevicePush.tsx](../../mobile/src/redesign/profile/DevicePush.tsx), web and the Home Screen app only). It reads `webPushState()`: on (with **Turn off**, #1613), not yet or turned off here (with **Turn on**), blocked (how to allow it in site settings), or unsupported (how to get a browser or Home Screen app that can). It is hidden when push is off on the server. "On" needs a stored device token **and** a live browser subscription (`pushManager.getSubscription()`); a token whose subscription the browser dropped reads as not yet, so Turn on subscribes again. The line reads again when the page becomes visible, so an unblock in the browser's settings shows on return. A failed Turn on is reported (`reportCaught`) and shown as an error message, and the button stays. No extra server call until Turn on.

**Turn off** runs the same release as sign-out (`releaseThisDevice()` in [AuthContext.tsx](../../mobile/src/context/AuthContext.tsx)): the server drops the device and the browser drops its subscription. The choice is kept on the device, so neither the next start nor another sign-in there registers it again. Turn on clears it. The browser's own permission stays as it was.
