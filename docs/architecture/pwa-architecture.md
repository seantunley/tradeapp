# Progressive web app architecture

**Living reference — v2.0 | 2026-12-09**  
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
  A->>API: Fetch permitted details for current user
  API-->>A: Authorized result
```

AuthContext and api.ts manage session transport and session generation. On sign-out, clear credentials and release device registration; pending release can be retried. Cookie mode is conditional. Never place customer records, private PDFs or bearer tokens in worker caches. A stale response after account or dealership switch must not populate the new session.

Release verification: install on Android and iOS, test first load and repeat load, offline shell and reconnect, no-store/API cache exclusion, expired sessions, logout/login as another user, worker update, push tap and offline release. Measure cold start separately from screen navigation and API latency; avoid relaxing security to hide a spinner.

Sources: [worker](../../mobile/public/sw.js), [manifest](../../mobile/public/manifest.webmanifest), [registration](../../mobile/src/pwa/pwa.ts), [root layout](../../mobile/app/_layout.tsx), [auth context](../../mobile/src/context/AuthContext.tsx), [API](../../mobile/src/api.ts). Update for worker/cache, install, auth, notification or offline changes.


## 4. Build, manifest and edge delivery
Repository mobile/package.json: Expo ~57.0.34, React 19.2.3, React Native 0.86.3. mobile/app.json declares version 1.0.7, Expo Router, Metro web bundler and single output. Native identifiers za.co.tradeapp.app, Expo Updates with fingerprint runtime policy; not proof of store release. Build: yarn build:web invokes expo export --platform web --output-dir dist --clear and checks zxing_reader.wasm. Vercel config sets this command; provider build overrides not returned.

| URL | Repository Vercel header / behavior |
| --- | --- |
| /sw.js | no-cache, max-age=0, must-revalidate; text/javascript |
| /manifest.webmanifest | application/manifest+json; public max-age=3600 |
| /_expo/static/* | public max-age=31536000 immutable |
| filesystem | serve real file |
| eligible navigation without extension | rewrite to /index.html, excludes _expo, assets and api |
| API | not part of SPA fallback; Cloudflare forwarding needs verification |
The CSP and permissions headers are in mobile/vercel.json. Runtime Worker policy at Cloudflare not verified; do not assume it respects origin no-store until checked.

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

live_changes.py watches submissions, cover_offers, cover_declines; process-local scoped counter digest, epoch, profile TTL 15 min and max 5000. Authenticated requests populate scope; membership/account/dealer writes invalidate profile; stale reads fenced. /api/changes returns null if unknown, client reloads authorized list. Multi-replica limitation explicit; do not horizontally scale without shared invalidation design.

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

## Revision history

| Date | Version | Change |
| --- | --- | --- |
| 2026-12-09 | 1.0 | Initial living reference; refresh with relevant changes |

| 2026-12-09 | 2.0 | Expanded implementation contracts, configuration and verification |
