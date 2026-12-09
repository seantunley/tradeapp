# Progressive web app architecture

**Living reference — v1.0 | 2026-12-09**  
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

## Revision history

| Date | Version | Change |
| --- | --- | --- |
| 2026-12-09 | 1.0 | Initial living reference; refresh with relevant changes |
