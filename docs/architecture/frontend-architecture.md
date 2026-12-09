# Frontend structure and design system

**Living reference — v2.0 | 2026-12-09**  
**Inspected baseline:** [main @ 7f4dd8cc](https://github.com/seantunley/tradeapp/tree/7f4dd8cc5cb00583186e71567c43f6e9a03ce164). Code and repository evidence only; no live configuration or test certification. Proposed controls are explicitly identified. See [maintenance index](technical-reference.md).

## Application layering

```mermaid
flowchart TD
  R[Expo Router root layout] --> P[Auth and theme providers]
  P --> N[Screen routes]
  N --> F[Feature screens and hooks]
  F --> C[Reusable components]
  F --> A[api.ts]
  A --> B[Backend]
  P --> E[Error boundary and reporting]
```

The app uses Expo Router and React Native/web; root layout mounts authentication, themes, PWA registration and global feedback. Feature folders cover dealer management, submissions, vehicle and authentication, among others. Reusable feedback and vehicle components separate presentation from operations. API client handles session transport; auth generation prevents stale session attribution in error reports.

Keep screen layout and visual design consistent with existing TradeAPP identity; avoid gratuitous AI-style redesign. Maintain accessibility, mobile/desktop breakpoints, empty/error/loading states, keyboard handling and navigation return paths. For sensitive features verify scope switch and old async response behavior. Sources: [root layout](../../mobile/app/_layout.tsx), [features](../../mobile/src/features/), [components](../../mobile/src/components/), [auth](../../mobile/src/context/AuthContext.tsx), [design evidence](../design/). Update on navigation, shared state, components or design system changes.


## 2. Versioned application and module map
| Layer | Source | Responsibility |
| --- | --- | --- |
| Runtime | mobile/package.json, app.json | Expo SDK ~57.0.34, React 19.2.3, RN 0.86.3, Metro single web output |
| Router | mobile/app/_layout.tsx | Auth, theme, providers, splash, worker registration and root routing |
| Auth/session | src/context/AuthContext.tsx, authGeneration.ts, api.ts | Session transport, login/MFA, acting dealership and generation |
| Features | src/features/admin-*, auth, groups, home, operations, scan, submit, submissions, vehicle | Domain screens and hooks |
| Dealer redesign | src/redesign | Desktop/mobile view components, design system, scoped data hooks |
| Shared feedback | src/components/feedback | Toasts, dialogs, error boundary |
| PWA | src/pwa, public/sw.js | Install, cache, Web Push |
| Navigation | src/navigation/returnTo.ts | Single root redirect owner |

## 3. Routing and state correctness
```mermaid
flowchart TD
 R[Root layout] --> P{Public path}
 P -->|yes| V[Public view]
 P -->|no| A{Authenticated}
 A -->|no| L[Login]
 A -->|yes| H[App or valid remembered scan]
 L --> H
 H --> F[Feature screen]
 F --> S[Scoped load or mutation]
 S --> API[api.ts]
```
returnTo accepts only /scan?link with 32 hex ID; TTL 30 min, clears on signout/when signed-in app shows. Do not turn it into arbitrary return URL. Root owns redirect; sign-in screens do not independently navigate. Server still checks scan-link owner.

authGeneration is monotonic across login/logout/401/acting dealership; A→B→A still invalidates old requests. apiFetch checks generation before and after async token acquisition; UI consumers must also fence late responses. useScopedLoad key includes user, acting dealership and requested filter in gate. It aborts superseded load, preserves same-scope prior data on failure, never shows another scope's data. reloadGate FRESH_MS=5 min; a null version, user retry or change signal forces load; scope/filter changes not reused. useLoadOnOpen handles request identity changes and close. Avoid adding another unscoped global cache.

## 4. Design and configuration
TradeAPP design assets are versioned in docs/design; screenshots/prototypes are evidence, not deployed behavior. Shared primitives in src/redesign include Page, Sheet, Table, TabBar, TopBar, SkipLink, InfoTip and ToastPill. Prefer these over duplicating layouts; retain user-established visual identity and responsive desktop/mobile behavior. Test focus return, keyboard navigation, touch targets, no clipping, reduced motion, confirmation semantics and loading/error/empty. Never show private values in a toast or client error report.

Vercel EXPO_PUBLIC_BACKEND_URL, EXPO_PUBLIC_APP_ECONOMY_MODE, EXPO_PUBLIC_DEALER_REDESIGN and optional EXPO_PUBLIC_WEB_SESSION_COOKIE affect build/runtime behavior; actual values redacted. API app-config can toggle server features such as rewards without rebuild. Native app identifiers and updates in app.json. Tests: redesignHome, redesignLayout, redesignNav, redesignFoundation, reloadGate, redesignChangeWatch, sessionDispatch, returnAfterLogin, redesignProfileScope, errorBoundary, webTooltips. Update route diagram, scope contract, component docs and visual evidence on change.

## Revision history

| Date | Version | Change |
| --- | --- | --- |
| 2026-12-09 | 1.0 | Initial living reference; refresh with relevant changes |

| 2026-12-09 | 2.0 | Added technical implementation, settings, test and maintenance details |
