# Frontend structure and design system

**Living reference — v1.0 | 2026-12-09**  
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

## Revision history

| Date | Version | Change |
| --- | --- | --- |
| 2026-12-09 | 1.0 | Initial living reference; refresh with relevant changes |
