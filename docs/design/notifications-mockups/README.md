# Notifications mockups (#866)

Static mockups for the proposed communication layer in [the notifications design](../../architecture/notifications-architecture.md). They are design references, not app code, and are never deployed. Sample names, numbers and amounts are made up.

Open the HTML files in a browser from a checkout (the dealer page loads the Car Feed fonts and logo from `../prototype-car-feed/assets`). The admin page switches tabs by URL hash: `#overview`, `#channels`, `#templates`, `#log`, and `#install` for the install-key panel.

## Dealer portal: Profile, Notifications

Car Feed Night look, from `docs/design/prototype-car-feed` and the current Profile screen. Each item gets its own Push, Email and SMS switch. SMS needs a verified number and a yes; some items are locked (sign-in and invoices always go by email; the weekly summary never goes by SMS). No AI wording and no supplier names.

![Dealer notifications at 1440 px](dealer-1440.webp)

[Phone, 390 px](dealer-390.webp)

## Admin cockpit: Notifications

A new Set-up entry in the cockpit, built from the cockpit's dark palette and the shared header, tabs, cards, badges and tables. Admin screens may name providers.

| View | Screenshot |
|---|---|
| Overview: 24-hour totals, delivery rate, waiting messages, SMS cost, per-channel health | [admin-overview-1440](admin-overview-1440.webp) |
| Channels and providers: switches, provider order for failover, health, key status and source, limits, later channels | [admin-channels-1440](admin-channels-1440.webp), [phone](admin-channels-390.webp) |
| Install a provider key: write-only, encrypted, checked with the provider, authenticator code required | [admin-install-key-1440](admin-install-key-1440.webp) |
| Templates: versioned wording per event and channel, variables, wording check, live preview, SMS length and segments | [admin-templates-1440](admin-templates-1440.webp) |
| Delivery log: masked recipients, provider, status from delivery reports, dead and failed filters, attempt timeline, Retry | [admin-delivery-log-1440](admin-delivery-log-1440.webp) |

![Channels and providers at 1440 px](admin-channels-1440.webp)

## Layout rules checked

- No centred column: pages fill the width at the normal page padding, with cards side by side on wide screens and stacked on phones. The install-key panel is a side sheet, which the rules allow.
- Rendered and looked at, 14 December 2026, at 1440x900 and 390x844 with Playwright Chromium.
