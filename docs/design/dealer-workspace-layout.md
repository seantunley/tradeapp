# Dealer workspace — mapping and scope

Baseline 7f4dd8cc5cb00583186e71567c43f6e9a03ce164. Mockups guide positioning; their extra controls are implemented against live data, not sample records. Existing tokens, logo, route permissions and backend logic remain authoritative. The mockup's inconsistent statuses, example prices and invented dealer names are not copied.

| Screen | Original inventory and placement |
|---|---|
| Shared shell | Actual Wordmark, Home/Get cover/Give cover/Submissions/History/VIN reports/conditional Rewards, active/hover, Help and Profile, skip link, dealership switcher. Left rail on desktop >=1440; smaller desktop retains top bar; native unchanged. |
| Home | Dealership and counts, Get cover, load error/Retry; new cover count and text, unread notice, See what's new, Submissions/Cover queue, all/ready/give/24h filters, cut notice, photo/title/reference/province, new/awaiting/declined tags, cover count/range or mileage, live-feed text, Choose a cover/Open/Give cover, empty/loading/error and Show all. Shared grid uses original cell renderers, existing table remains selectable. Search, awaiting valuation, filter disclosure, order toggle and grid/list added. Monthly counts, activity/history/unread, sample market and industry news stay below the grid. |
| Submissions | Search vehicle/ref/VIN, New submission, all existing status filters/counts including conditional no valuation, cut note, photo, title/ref/mileage, submission date, covers/top cover/standing/status, Open, empty/loading, keyboard table navigation. Search moved to toolbar; filter disclosure, date order and grid/list added; original table remains. |
| Get cover | Explanation, draft count/title/resume, four scanning modes, selected state, camera ring and Start camera, barcode input/busy/error, upload picker/error, phone send/new link/waiting/sent/unsent URL/consumed/expired/reconnecting, registration/VIN examples/validation/Enter and disabled Continue, current photo/title/plate/ref/count/highest/last-time/feed/status, All submissions, row navigation and empty. Scan tiles and compact stage; explicit Open added. |
| Vehicle detail | Back, photos/count/lightbox, title/stage/plate/condition/ref, timeline, open count/range, Deal done/No deal, manager restriction, buy-in and save, Change outcome, all spec fields, actual/estimated/missing TransUnion and previous values, PDF/download state, highest-first covers with dealer/price/status/vs trade/contact call/WhatsApp, empty, gauge, Market/Recon/Reports/History, sheets/overlays and expired/error route. Larger photo gallery with thumbnails and navigation; existing action/spec/table/tab components remain. |
| Other routes | Give cover list/detail, covers, history, VIN reports/new, rewards, profile, since, more, submit, scan, suppliers, governance, dealers, deal outcomes, partner API, design use shared authenticated shell where applicable; individual layout mapping/implementation still required. Admin/public/auth and native are not individually redesigned in this draft. |

## Verification gate

Before merge: run typecheck, existing mobile tests and visual/keyboard QA at 960/1280/1440/1920 and short heights. Exercise every filter, sort, view, search, scan state, contact, photo, outcome, report, permission, missing data and error; audit all remaining routes individually. No browser or CI result is claimed here.

## Extended implementation (PR #796)

The scope has expanded since the initial mapping above. The following changes are committed:

- Give cover: existing queue sorting, filters and open detail retained; grid/list using live cells; responsive inline and standalone details. Covers received: thumbnail and wrapping header.
- History and deal outcomes: existing tables and actions retained; alternate grid using live records. Since: responsive cards.
- VIN reports: shared heading, responsive columns. Rewards: compact layout. Profile: narrower navigation and two-column panels. Suppliers: full available width. More: desktop navigation tiles.
- Submission wizard: existing steps, fields and validation retained; responsive form, summary and rail. Scan: bounded controls. Get cover: scan tiles, recommendation, scanner stage, manual form and current covers.
- Owner detail: title above gallery and actions, thumbnail selection on desktop and mobile, existing valuation/report/cover table/tabs retained. Home: grid pagination and responsive supporting panels; mobile search. Submissions: mobile search and new submission action.
- Authentication/public: sign-in, forgot/reset password, request access, support/privacy, and Why TradeAPP layout adjustments.
- Admin: scrollable navigation, common page gutters/header, overview metrics and attention queue, submission list/detail layout, shared operations card/segmented control adjustments. Individual admin module internals have not all been separately redesigned or visually verified.

## Release status

The initial implementation passed GitHub CI and container validation. Subsequent commits require fresh checks. A local browser build could not be run because repository access from the local environment failed; pixel comparison and comprehensive route/field parity are not verified. Keep draft until current-head checks and desktop/mobile/admin visual acceptance are completed. Do not infer full screen-by-screen completion from shared shell changes. Preserve role-specific routes and all state/validation behaviors when finishing remaining standalone layouts.

## Mockup fidelity correction

The initial pass incorrectly treated mockups as generic layout guidance. Rebuilt Home with dedicated photo-first cards, overlays and CTA footer, full-width banner/toolbar and inline monthly strip; sidebar shown from 1280px, footer contains dealership identity; desktop titles and controls use existing body font and compact rectangular buttons. Owner detail is rebuilt into two actual columns: gallery/timeline/TransUnion/specs on left, deal actions/cover comparison/gauge/tabs on right. Submissions has explicit vehicle/reference/mileage columns, dense header, status tones, and live sort/search/view. Get cover has a compact SMS strip, green selected tile, light manual inputs and dense current-covers panel. Existing data/permission handlers remain. This is not pixel-verified: no browser render was available in this environment, and current CI and a side-by-side visual review are required. The remaining individual screens still require the same mockup-directed visual rebuild, not just shared shell styling.

## Vehicle detail correction against owner screenshots

The 963×331 approved reference has a left gallery/timeline split, integrated details/valuation/PDF strip, upper-right tabs, and a right cover summary with embedded dial above comparison. The actual 1729×864 screen exposed the incorrect stacked timeline, separate gauge, oversized photo and below-fold tabs. Replaced the desktop component with the above composition. All existing submission states, private offer, outcome dialogs, original cover status/result and contact routes, details, provenance and tab content remain; tab content sits beneath the primary trading workspace. The dial explicitly compares the highest OPEN cover with actual or estimated trade, not mockup sample figures. Added failed-image state; this does not establish or fix the upstream media error. Browser screenshot parity and current-head CI remain acceptance gates.
