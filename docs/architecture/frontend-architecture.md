# Frontend structure and design system

> **Historical baseline — 9 December 2026; not yet re-verified against current main (12 December 2026).** Do not treat this reference as a current deployment or business-rule certification. Reconciliation is tracked in [#909](https://github.com/seantunley/tradeapp/issues/909).

**Living reference — v3.0 | 2026-12-09**  
**Inspected baseline:** [main @ 7f4dd8cc](https://github.com/seantunley/tradeapp/tree/7f4dd8cc5cb00583186e71567c43f6e9a03ce164). Code and repository evidence only; no live configuration or test certification. Proposed controls are explicitly identified. See [maintenance index](technical-reference.md).

## Live changes in the browser (#1437)

[useChangeWatch](../../mobile/src/redesign/useChangeWatch.ts) shares one streaming fetch per visible tab across focused lists and details. It stops on hide or last unsubscribe, discards late frames after sign-in changes and reconnects on return. A four-second first-frame deadline and a 35-second silence limit detect unresponsive streams. Disconnection triggers an immediate JSON check, followed by jittered checks every four to six seconds while reconnect attempts back off. Native and unsupported clients keep their existing polling interval.

## Refreshing a vehicle already on screen (#1431–1435)

[useCoverSignal](../../mobile/src/redesign/useCoverSignal.ts) subscribes to the existing shared change check while the route has focus. A return to the route or foreground requests a fresh check. The listener retains an update during a slow read and tries a transient failure at most three times with short delays. A busy read gets another chance after 150 ms. The ordinary owner view pauses while desktop Cover history owns the refresh. A matching dealership version saves an offer read on the first check.

[Reports](../../mobile/src/redesign/vin/useVinReports.ts) checks saved summaries every 30 seconds while a pending order is visible on the focused screen, for at most 60 active checks per visit. A changed status causes an open report sheet to fetch the stored order again. These checks never submit an order. An order whose answer was lost can be found in the list later, when another car is already on the form. The message then names the VIN it was for, and that car's form stays as it is (#1499). A disc read before the list of makes has loaded fills its make in when the list arrives.

## Optional inspection estimates (#1414)

Profile preferences apply to the user and acting dealership. Background reads span inspection steps. A new repair or explicit price choice can schedule a paid lookup. Returning to a draft performs a read. Tyre size is committed on blur and cannot schedule research. Status polls carry only claim IDs. Dealers accept planning allowances individually with confirmation. Managers control provincial participation in Recon costs. See [recon estimates](../modules/recon-estimates.md).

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
| Staying signed in | src/features/session | `SessionKeeper` renews the session while someone works, asks "Still there?" before the idle limit and signs out at the limit, online or not. The limit comes with the sign-in, so it holds even if the session's end can't be read; that read is retried after 30 s, doubling to 5 minutes. Browser tabs share one clock; a tab told something by another only listens. An unfinished valuation, with any spoken notes that are not in the form yet, stays in that tab's memory for the same person (`unfinished.ts`), never on the device |
| Features | src/features/admin-*, auth, groups, home, operations, scan, submit, submissions, vehicle | Domain screens and hooks |
| Dealer redesign | src/redesign | Desktop/mobile view components, design system, scoped data hooks |
| Shared feedback | src/components/feedback | Toasts, dialogs, error boundary |
| Save messages | src/components/feedback/toast.ts | A save says so once, after the server confirmed it (#725). A re-read that fails afterwards is a separate warning ("saved, but this may be out of date") whose retry only reads. An answer that arrives after a sign-out or a dealership switch says nothing |
| PWA | src/pwa, public/sw.js | Install, cache, Web Push |
| Navigation | src/navigation/returnTo.ts | Single root redirect owner |

### Dealer sidebar and vehicle lists

| Part | Source | Behaviour |
| --- | --- | --- |
| Sidebar | [DealerSidebar.tsx](../../mobile/src/redesign/DealerSidebar.tsx), [nav.ts](../../mobile/src/redesign/nav.ts) | 200 px wide, or 56 px when collapsed to its icons (#1551, [below](#collapsing-the-desktop-menu-1551)). The logo comes first, then "Signed in as" with the person's name and dealership, which opens Profile, then the group switcher and the menu. Cover agents see My Covers below My Valuations throughout the desktop app. Every page, Home included, lists the same links. Trading desk and Rewards follow existing access rules. The daily joke sits above Help & support and Settings, with a red Sign out icon beside Settings. Reports, Recon suppliers and External dealers (managers only) open from Settings. In a window under 820 px high, a dealer group's menu, which also holds the dealership switcher, uses closer spacing so the whole joke still shows; text and icons keep their size. |
| Privacy | [HelpCentre.tsx](../../mobile/src/redesign/support/HelpCentre.tsx), [PolicyArticle.tsx](../../mobile/src/redesign/support/PolicyArticle.tsx) | Help & support opens the policy in a scrollable dialog. Closing it preserves the current topic and feedback draft. The public `/privacy` page uses the same article. Why TradeAPP stays on signed-out pages. |
| Help content | [content.ts](../../mobile/src/redesign/support/content.ts) | The guides and questions in Help & support, in four topics. Every label matches the screens on main. Since #1278 they cover editing a loaded vehicle, recording a sale outside TradeAPP, External dealers (managers), sharing a vehicle, Give cover's My picks, a customer who sold elsewhere (No Deal Done) and the Push and Email choice for each notification. Since #1497 they also cover the current Get cover steps, voice inspection with Ava, support tickets and help with signing in, the Home counts, the Cover Certificate, uninspected vehicles, live listings, passkeys, notifications on a phone, and prepaid credits (what they are, and how a manager requests an invoice for a bundle in Profile). Since #1567 they also cover the changes of 25 December 2026: condition and recon after the deal, the province, the progress bar and card while loading, Ava's languages, the details in the market lists, the Trading desk's board (on a computer only), vehicles that close by themselves, the collapsible menu, Today on TradeApp and how long a sign-in lasts. The text is bundled with the app: no request and no database read. |
| Shared rows | [CoverList.tsx](../../mobile/src/redesign/CoverList.tsx), [Table.tsx](../../mobile/src/redesign/Table.tsx) | The five vehicle lists opt into `DTable vehicleRows`. Each sortable heading is a full-cell button. Paired chevrons mark available sorts and a single arrow shows the active direction. The whole row opens with a click, Enter or Space. `CoverVehicle` groups the name, derivative, mileage and reference beside a 126 × 73 or compact 96 × 64 thumbnail. Screens supply the plate separately. Active deadlines are amber. Times are SAST and earlier years stay visible on submissions. |
| My Valuations, Home worklist and History’s My cars | [Submissions](../../mobile/src/redesign/submissions/SubmissionsRedesign.tsx), [Home](../../mobile/src/redesign/home/HomeRedesign.tsx), [History](../../mobile/src/redesign/history/HistoryRedesign.tsx) | Sort controls retain TA number, plate and mileage alongside the sortable column headings. On the desktop table, My Valuations puts Edit beside Open on a car still in progress (#1117), never in the installed app. The Blocks layout shows the same Edit over the picture (#1616). A car's record is edited only on a computer: Submit opened with `?resubmit_from=` on the phone layout or in the installed app shows "Vehicle details can only be changed on a computer." and a way back, instead of the form (#1344). It opens Submit with `?resubmit_from=`. Submit then shows "Edit vehicle", with no draft or reset, and saves the car as a new version. Before covers are cancelled, the dealer confirms them in [ConfirmEditCovers](../../mobile/src/redesign/submit/ConfirmEditCovers.tsx). The screens keep their own status, amount and routing rules. Home retains its default priority order and saved layout. |
| Phone lists | [VehicleListCard](../../mobile/src/redesign/CoverList.tsx), [GiveMobile.tsx](../../mobile/src/redesign/give/GiveMobile.tsx) | Phone cards label the live feed countdown. The cover remains open after the car leaves the feed. A My Valuations card shows My offer at the top right, or the sale price on a completed deal, and the highest cover with the number of covers at the bottom left. It doesn't say where the value came from (#1590). History’s My cars always labels the highest cover. Give cover has its own card (#1673) and Get cover opens the scanner. [Layout checks](../design/dealer-vehicle-lists/README.md) use synthetic records. |
| Give cover | [GiveDesktop.tsx](../../mobile/src/redesign/give/GiveDesktop.tsx), [useGiveCover.ts](../../mobile/src/redesign/give/useGiveCover.ts) | Tabs are Waiting, Given and Saved; Declined shows as a tab only while it is open. Columns are vehicle, feed deadline, your status, trade reference and retail. Saved joins the three lists already loaded, one row per vehicle, so it makes no extra request. Every load asks for `worklist=1`, so a car opened before reads Viewed before; `visit=1` is added only on a visit |
| Get cover | [GetCoverDesktop.tsx](../../mobile/src/redesign/getcover/GetCoverDesktop.tsx), [CurrentCovers.tsx](../../mobile/src/redesign/getcover/CurrentCovers.tsx) | Four ways to read a disc, with My phone first, beside typed entry. Current valuations shows time left, last activity, open covers and the highest open cover |

The last activity label comes from the server; its rules are in [workflow](workflow-architecture.md). Dealer screens say valuations, not submissions, for a dealer's own cars (owner, 12 December 2026). Both tables still use `DTable` for keyboard use, and both keep the grid view. Tests: redesignGetCover, redesignGiveRefresh, redesignGiveWorkflow, and the desktop browser check described in [deployment](deployment-and-release.md).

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
 S -->|Dealer vehicle list or Receiving| T[Offer current image keys]
 T --> API
 F -->|Scroll or Load more| N[Check first response and next offset]
 N --> T
```
returnTo accepts only /scan?link with 32 hex ID; TTL 30 min, clears on signout/when signed-in app shows. Do not turn it into arbitrary return URL. Root owns redirect; sign-in screens do not independently navigate. Server still checks scan-link owner.

authGeneration increases on login, logout, 401 and acting dealership changes. Returning to the original dealership still invalidates old requests. apiFetch checks the generation before and after async token acquisition. UI consumers must also discard late responses. `personGeneration` in the same [module](../../mobile/src/context/authGeneration.ts) stays the same while the person's own sign-in is renewed: after a security check or a change to their sign-in methods, or when they sign in again in another window. The form's draft writer follows it (#1499). Everything else belongs to authGeneration. useScopedLoad keys the reload gate by user, acting dealership and requested filter. It aborts superseded loads, preserves same-scope prior data on transient failures and never shows another scope's data. useLoadOnOpen handles request identity changes and close.

Home, My Valuations, Current covers and History start empty lists immediately. Their responses carry the [version from before the list read](performance-architecture.md). Within five minutes the same version allows a warm visit or first watcher notification to reuse the completed result. A changed or missing version, an expired result or a manual retry requires a new read. A watcher notification during a read is compared when it finishes. The shared vehicle reader retains no completed payload.

On web and mobile, [the shared vehicle reader](../../mobile/src/redesign/submissions/readMyVehicles.ts) and [Trading desk Receiving](../../mobile/src/redesign/trading-desk/useDeskFeed.ts) use [a bounded image map](../../mobile/src/redesign/submissions/listThumbnails.ts). It retains up to 96 images and 4 MiB of base64 text in memory. Each request keeps references to the entries it offered so a concurrent page cannot evict an image it needs. The client restores bytes only for a matching key and vehicle on a fresh response. The map clears on an authentication generation change and rejects late results. Older responses still work with inline images. [Tests](../../mobile/__tests__/readMyVehicles.test.ts) exercise eviction, overlap, photo removal and dealership changes.

[My Valuations](../../mobile/src/redesign/submissions/useBoard.ts), [All time History](../../mobile/src/redesign/history/useHistory.ts) and the [admin queue](../../mobile/src/features/admin-dashboard/hooks/useAdminDashboardData.tsx) request pages of 40. The [admin continuation](../../mobile/src/features/admin-dashboard/hooks/useAdminPages.ts) uses the admin GET route and is tied to the first response. Replacing that response cancels unfinished pages. Scroll events within 320 px of the bottom and an accessible Load more button share one pending read. A duplicate ID or changed version restarts the list. A failed continuation leaves a retry button. Access refusals clear displayed rows.

The admin queue searches its bounded window on device and exports without images. [Admin tests](../../mobile/__tests__/adminPages.test.ts) cover continuation races and denial. Dealer pages send filters in the request body and use [separate page state](../../mobile/src/redesign/submissions/useListPages.ts).

Current valuations, Deal outcomes and Cover deadlines load 40 rows and add 40 as the end of the list comes near (#1444). [useListWindow](../../mobile/src/redesign/submissions/useListWindow.ts) holds that window. The server supplies the counts, figures, search, filter and order for the whole list. A refresh reads the rows already loaded again, up to 200 to a request, so the place in the list is kept. Two pages join only when the server's change version is known and the same for both, and no group was due to change in between. Otherwise everything loaded is read again together. A list too long for one request, read while versions are unavailable, keeps its rows and says it couldn't load the whole list. When the next rows fail to load, Retry reads the rows already shown and the ones that failed. Another filter, order or search shows the loading line until its own rows arrive. Cover deadlines reads again when the server's next change of group is due. [Tests](../../mobile/__tests__/listWindow.test.ts) cover these cases, and [press Retry](../../mobile/__tests__/listWindowRetry.test.tsx) on each of the three screens.

Give cover passes a version selector to `useScopedLoad` without enabling focus skips. Its three responses must agree before an unchanged poll is suppressed. Focus still updates the visit and the saved-car list. Versioned screens recover once if the first poll has a null signal. Home invalidates its old marker before publishing a preview and requests compact monthly activity. The watcher reports a change once. When the read that should show it fails on the network or with a 5xx, `useScopedLoad` keeps it and reads again on the next healthy check, at most three times, about five seconds apart. A read that replaces it (a reload, or the app coming back) takes over the change and its count of tries, including a newer change queued behind it. A refusal (401, 403, 404 or 429), leaving the screen or switching dealership is never tried again this way.

### Give cover loading and price entry (#1385)

[Give cover](../../mobile/src/redesign/give/useGiveCover.ts) publishes each first page as it arrives. [The scoped loader](../../mobile/src/redesign/useScopedLoad.ts) lets a preview replace an earlier preview. An unknown count displays a dash. During initial loading, a failed tab offers its own Retry, preserving an unfinished Waiting visit. A refresh that loses any previously loaded tab keeps the last finished snapshot, including the personal order, saved cars, counts and visit baseline. Retry then refreshes the whole set. A refusal with 401, 403 or 404 removes the entire snapshot even after a transient error in another tab.

A live update keeps every car the dealer has loaded (#1499). [useGiveWindow](../../mobile/src/redesign/give/useGiveWindow.ts) leaves the rows on screen while it reads the same number of 40-car pages again, one after the other, and swaps them in one go. The car being read and a typed amount stay put. That car is the phone's open vehicle or the first car on its screen, or the row open on a computer. When the pages read again don't hold it, it has moved further down or has left the list, and one small read by its id (`car`) tells which before anything on screen changes. A car that is still listed stays, after the loaded cars, until its own page is opened. A car that left goes. An older server can't answer, so the car stays. If the list changes again during such a refresh, the read starts over at most once in five seconds, with the old rows on screen. Changing the tab, order, filters or picks still starts at the first page. If a page can't be read, the cars stay with the usual Retry. A car counts as gone from the feed only when all three lists were read to their end without it; until then the server decides when the price is sent.

On a phone, cars that come in or leave above the one being read must not move it. Native lists hold the place themselves. In a browser [KeepPlace](../../mobile/src/redesign/give/KeepPlace.tsx) measures that car before the update and puts it back after it, then holds it for the few frames in which the cars around it are drawn. It lets go as soon as the dealer scrolls or opens another tab, search or order, which starts at its own first car. The list is also told each car's measured height, so it leaves the right room for the cars it doesn't draw. The refresh above and `KeepPlace` take the same car as the one being read: the first with more than its edge showing under the search. Check this in [giveListPlace.test.tsx](../../mobile/__tests__/giveListPlace.test.tsx).

In [phone detail](../../mobile/src/redesign/give/AppDetail.tsx), web focus and window or visual viewport resize events schedule a single layout check per frame. Only the focused price panel scrolls into view. If there is too little room for Review and the amount, the amount takes priority. Native scrolling keeps its keyboard insets. The phone renewal button has a minimum height of 44.

### Busy responses (14 December 2026, #361)

`apiFetch` reads `Retry-After` on HTTP 429 and 503 in seconds or HTTP date form.
It reports the delay through `retryAfterMs` on the thrown error and suppresses
repeat business requests with the same method and path until that time. Query
changes cannot restart a poll early. Authentication and billing requests keep
their own handling. At most 64 deadlines are kept in memory, cleared when
`authGeneration` changes. A response from an older session cannot pause a new one.
The helper never schedules a replay. Tests cover expiry and account changes in
[sessionDispatch.test.tsx](../../mobile/__tests__/sessionDispatch.test.tsx).

### The administrator's phone pages (#1499)

A phone, or a browser window under 1024 px, gives an administrator the tab pages instead of the cockpit.

- A read that fails says so with **Try again** and never looks like an empty list: History, Deal outcomes, Reports, a report order and [Submissions](../../mobile/app/(app)/submissions.tsx), through [LoadFailed](../../mobile/src/components/admin/LoadFailed.tsx). A failed refresh keeps the last good answer and says that it may be out of date. "Order not found." shows only for a 404.
- A car's covers use the cockpit's own status words ([model.ts](../../mobile/src/features/admin-dashboard/sections/car/model.ts)), and the top figure is the highest open cover. The outcome is shown, never set: the server takes it from the submitting dealership only. Choosing suppliers is gone from the page for the same reason.
- A report still being prepared is read again by pulling down or with **Check again**. Nothing is read on its own. Reports lists no prices; they live in Billing.
- Deleting a car says what the cockpit says: it moves to the trash and can be restored from Audit and logs (#1614).
- History sends one search after each pause in typing, and an answer to an older search is dropped.
- [Partner API](../../mobile/app/(app)/partner-api.tsx) and the other administration addresses send anyone else home. `/rewards` gives an administrator the voucher requests ([rewards](rewards-architecture.md)).
- The submissions page holds only what an administrator can open there. The dealer's branches, the web table and the wide row were unreachable and are removed: dealers have the Car Feed board, and a wide window has the cockpit's queue.

Tests: [adminPhoneReads](../../mobile/__tests__/adminPhoneReads.test.tsx), [adminPhoneCar](../../mobile/__tests__/adminPhoneCar.test.tsx), [adminRoutes](../../mobile/__tests__/adminRoutes.test.tsx).

### Deferred administration modules (#989)

The desktop administration shell keeps navigation in place while the dashboard module loads. Operations and governance also use independent imports on web. Simultaneous mounts share one load, a rejected load clears the pending promise, and only the current mount renders with its current props. Native builds import the existing components directly. The dealer Home route has no added code request.

### Trading Desk access on foreground (#990)

The provider associates the access decision with both the current user and dealership and the session generation. While the same request is pending, another active event can reuse it. Leaving the foreground cancels that request. A new login, retry or change of scope starts a fresh request. A delayed reply from the previous session cannot replace the new decision.

**The Trading desk's board on a computer (#1544).** [BoardRow.tsx](../../mobile/src/redesign/trading-desk/BoardRow.tsx) draws one row for each car, in columns that line up. Receiving cover shows the car, its covers against trade, the highest cover, the last change and the closing time. Giving cover shows the car, its trade value, the dealer's own cover and the closing time; it never shows or receives another dealer's cover. [ValueLine.tsx](../../mobile/src/redesign/trading-desk/ValueLine.tsx) places every open cover between 80% and 125% of the car's own trade value, with the 5% trade band shaded, and draws a cover beyond an end at that end. Covers at the same price share a dot, with their number above it. A row compared with an estimate says "Estimated trade". A car without a trade value has no line. After a refresh, a car whose covers changed is marked for eight seconds, on the board only. The rows are drawn for a 1440 window and shrink to 90% at most in a smaller one. Each side keeps its Refresh button. The phone keeps its earlier rows. Tests: deskBoard, deskHighlight.

A change that arrives while a Trading desk list is being read is not lost (#1499). [useDeskFeed](../../mobile/src/redesign/trading-desk/useDeskFeed.ts) notes it and reads the list once more when the first read ends, however many changes came in between.

## 4. Design and configuration

The authenticator setup blocks in [sign-in](../../mobile/src/redesign/auth/SecondStepRedesign.tsx) and
[security settings](../../mobile/src/features/auth/mfaUi.tsx) use one QR drawing component. The
[geometry reader](../../mobile/src/features/auth/qrGeometry.ts) accepts the square viewBox and compact dark horizontal
runs generated by the server, caps input length and passes only the numeric drawing data to the component. It ignores
unrecognized input and leaves the manual key and setup link available. No credential is written to a file or sent to
an image service. See the [dependency review](security-architecture.md) for the package upgrade criteria.

Money boxes for a cover, an external cover, an agreed price and My Offer read whole rand (#1499). `parseRand` in
[format.ts](../../mobile/src/redesign/format.ts) drops cents after a point or comma, so 250000.50 is R250 000 and never
R25 000 050. Three digits after the point or comma are thousands. The cover and agreed-price boxes share `RandField` in
[ui.tsx](../../mobile/src/redesign/ui.tsx), which keeps typed cents in view until the dealer leaves the box, then shows the
amount that will be sent.

TradeAPP design assets are versioned in docs/design; screenshots/prototypes are evidence, not deployed behavior. Shared primitives in src/redesign include Page, Sheet, Table, TabBar, TopBar, SkipLink, InfoTip and ToastPill. Prefer these over duplicating layouts; retain user-established visual identity and responsive desktop/mobile behavior. Test focus return, keyboard navigation, touch targets, no clipping, reduced motion, confirmation semantics and loading/error/empty. Never show private values in a toast or client error report. A `<Link asChild>` never carries its own `onPress`: on the web it would replace the router's and the browser would reload the page. Put it on the child, as TabBar does; a lint rule enforces this (#949). A menu link passes its press event to `beginNavigation`, which ignores a click that opens a new tab or window (#952).

Web build settings EXPO_PUBLIC_BACKEND_URL, EXPO_PUBLIC_APP_ECONOMY_MODE and optional EXPO_PUBLIC_WEB_SESSION_COOKIE affect build/runtime behavior; actual values redacted. API app-config can toggle server features such as rewards without rebuild. Native app identifiers and updates in app.json. Tests: redesignHome, redesignLayout, redesignNav, redesignFoundation, reloadGate, redesignChangeWatch, sessionDispatch, returnAfterLogin, redesignProfileScope, errorBoundary, webTooltips. Update route diagram, scope contract, component docs and visual evidence on change.

### Market search lifetime (#921)

The vehicle summary in `useMarket.ts` keys figures by submission, make, model, derivative, comparison year, production range, fuel, gearbox and catalogue code (`mm_code`). The server reads the car's drive from that code. Correcting a search field clears the previous figures from view. Unrelated renders leave all three site requests alone. A site without enough search data finishes as unavailable. Each set of reads shares an abort signal, and the listings dialog owns a separate signal so closing it leaves the summary intact. A late response skips matching and state updates. Exact, wider and similar matches keep the same definitions, with the wider count calculated once per response. See `mobile/__tests__/liveListings.test.tsx`.

### The dealer's own vehicle page on a computer

[VehicleDesktop.tsx](../../mobile/src/redesign/vehicle/VehicleDesktop.tsx) lays out the page. [DesktopGallery.tsx](../../mobile/src/redesign/vehicle/DesktopGallery.tsx) draws the photo block on this page and on the Give cover vehicle page: one large photo, 3 to 2, with round arrows on it, and every photo of the car small in a row under it (owner, 25 December 2026, #1530, which replaced the single photo of #874). The large photo is always shown whole, whatever its shape: one that isn't 3 to 2 has plain edges beside or above it, and nothing is cut off. Only the small photos are trimmed to fit. The photo's name and its place in the set ("2 of 4") stand at the end of the row. Pressing the photo opens it uncropped in a larger window, with Previous and Next. The small photos use the same files as the large one, and are asked for only once the large one has loaded. On a connection that saves data they stay as names, and only a chosen photo is downloaded. [PhotoStage.tsx](../../mobile/src/redesign/PhotoStage.tsx) keeps that photo in place until the next one has loaded, and fetches one photo ahead once an arrow is pointed at or pressed (#943). Until then the photo keeps its own name, and the row says "Loading" and the name of the chosen one. A photo that fails says so and offers Try again; choosing it again asks once more, and nothing retries by itself. Give cover's large photos use it too. A body panel's photo shows a loading mark instead, so one panel's photo never stands under another's name. A car with no photos shows "No vehicle photos yet". Photo order and names come from `PHOTO_ORDER`. The phone layout is separate. Test: redesignCarDialogs.

**One picture at every size** (owner, 25 December 2026, #1530). A laptop and a wide screen show the same arrangement, the same photo shape and the same lines of text; only the size differs. [detailDesktop.tsx](../../mobile/src/redesign/vehicle/detailDesktop.tsx) holds what this page and the Give cover vehicle page share. The page is drawn for a 1280 px window, 1080 px wide beside the dealer menu, and `DetailFrame` scales it as a whole with CSS `zoom`: `detailScale` gives 1 at 1280, about 1.15 at 1440 and 1.59 at 1920. It never goes under 0.85 or over 1.6. The menu keeps its size. No part of either page may switch its columns, photo shape or text on the window's width. Two cards that can't fit beside each other, under about 1030 px, stack. A browser that doesn't know `zoom` shows the page at its base size. `PageScale` tells the ⓘ explanations how much the page is enlarged, so they open in the right place.

From top to bottom:

1. The values in one row, in the owner's order: TransUnion trade, TransUnion retail, vs trade value, Highest cover, My offer to customer.
2. The photos beside [DesktopCovers.tsx](../../mobile/src/redesign/vehicle/DesktopCovers.tsx), the covers received (#884), both the same height. The photo takes 57% of the width.
3. Vehicle details beside the valuation timeline.
4. Live market listings, Condition & recon, and Reports, in the owner's order. Each card is as tall as what it holds.

Only the recon lines are folded (owner, 28 December 2026, #1589): [ReconSections.tsx](../../mobile/src/redesign/ReconSections.tsx) shows one row for each section with its total, such as Bodywork, and a click opens its lines slowly. The phone, Give cover, the shared page and the regional manager's view of a car use the same rows. Nothing else is folded away or behind a tab. Vehicle details starts with the service history, green for a full history, amber for partial and red for none. Then come the year, province, gearbox, fuel, colour, VIN and M&M code, and the mileage for its age. The timeline card ends, for managers, with the Deal log row. Its Open button shows the same log as before. The log is written by the server as things happen, so moving the button changes nothing that is recorded.

| Part | Behaviour |
| --- | --- |
| Mileage for its age | [MileageForAge.tsx](../../mobile/src/redesign/vehicle/MileageForAge.tsx) replaced the trade dial (#1101). It shows the mileage, the km a year and five bands (Very low to Very high, green through yellow to red) with a marker for this car and the typical range for its age. It uses the same bands as Give cover (`mileageScale` in `give/filters.ts`) and stays after an outcome is recorded |
| Highest cover and vs trade | The highest open cover and its percentage against trade, or estimated trade when that is all there is. The percentage is red more than 5% below, green within 5% either way, and amber above. Without a trade figure it shows a dash. Both stand in the values row and are hidden once the outcome is recorded |
| List | Dealership and agent name, cover, change, updated. Eight covers fit; with more, the list scrolls inside its panel. Any column except the buttons can be sorted |
| Change | What the latest update did to the price. A cover given today and not changed says "New"; an older one, or one renewed at the same price, even after an earlier change, says "Unchanged"; the earlier change stays in its history. A dash means the price history is incomplete |
| Updated | "Today" or the day, over the time. SAST |
| Contact and history | The phone button opens Call and WhatsApp, and is off when there is no number. The arrow opens that dealer in the covers window |
| Deal Done and No Deal Done | Below Covers received, a mint button with a check opens Deal Done. A graphite button with an amber cross opens No Deal Done. Both have explicit text labels. Managers can open either form once the vehicle is ready, even with no covers. No buyer is preselected. The outcome changes only on save. Closed deals show Change outcome for managers. It asks first when a sale would be cleared (#1616) |
| My offer to customer (**Place offer** without a saved offer, **Change offer** with one) | Changes `dealer_offer_zar` only. An amount typed while the last one is saving stays in the box, still to be saved (#1499) |
| Trade and retail values | First in the values row (#1530). Each label carries TransUnion's one-colour mark ([TransUnionLogo.tsx](../../mobile/src/redesign/TransUnionLogo.tsx)). An estimate is not TransUnion's, so it shows no mark and is named as an estimate |
| Share and Trust Report PDF | Top right of the header: Share while the car is live (#1096), then the Trust Report, which took the Deal log button's place (#1101) |

`useVehicleData` asks for price changes in the same covers request when the page opens on a computer. There is no polling. Rules for the figures are in [desktopModel.ts](../../mobile/src/redesign/vehicle/desktopModel.ts). Tests: redesignMyCarResize, vehicleDetailMockup, and the browser check in [deployment](deployment-and-release.md).

## 5. Session and platform storage architecture

In a cookie-enabled web build, [api.ts](../../mobile/src/api.ts) stores a reference in the shared credential slot. It
selects one HttpOnly cookie for the API. The credential stays outside script access. A successful auth response supplies
an in-memory receipt bound to the request generation and previous selection. The storage lock rechecks both before
committing it. A quiet renewal preserves the generation. The [session keeper](../../mobile/src/features/session/SessionKeeper.tsx)
applies the same activity and warning rules on both transports. Signed-out reads and stale 401 responses are quiet,
while expiry of the selected session still returns the user to sign-in with a reason.

**Web security check (#895, #929).** [securityCheck.tsx](../../mobile/src/redesign/auth/securityCheck.tsx) runs the check on sign in, request access and forgot password. It runs every time and the submit button waits for its token, but its box is drawn only when a click is needed, as wide as the fields and dark, and goes away again once the check answers, expires or fails. A check slower than 1.5 seconds says so in a line of text, including the one that follows an expired token. The phone app has no check.

[AuthContext.tsx](../../mobile/src/context/AuthContext.tsx) is authentication provider, bootstrap reads shared token key then /api/auth/me, login and second-step/passkey routes, finishSignIn, register push, logout/release device and refresh user. When the kept sign-in can't be checked at start because nothing answers, or the answer is a 408, 429 or 5xx, `unreachable` is set instead of asking for a password (#1499). The root layout then shows "Can’t reach TradeApp" over the screen that was opened, with Try again and Sign in instead. It asks again when the connection returns, when the app comes to the front, and after 10, 20, 40, then every 60 seconds. Only a 401 leads to the sign-in screen. Context value memoized. apiFetch uses authGeneration and acting dealer snapshot; scope switch/logout/sign-in bumps generation; late 401 only affects same generation. UI response still needs scoped load/cancellation fence. [Root layout](../../mobile/app/_layout.tsx) wraps KeyboardProvider, SafeAreaProvider, ThemeProvider, AuthProvider, Stack; rootRedirect checks auth/public/app groups, operations admin exception; a signed-in visit to `/` keeps only Home's own `view` on the way to Home (`worklist`, or `covers` for a dealer who gives covers); app tab layout role-dependent tabs/hidden routes. Hidden navigation is not authorization.

```mermaid
flowchart TD
 R[Root layout and theme] --> A[AuthProvider bootstrap]
 A --> G{Auth and route state}
 G -->|Public| P[Public route]
 G -->|Unauthenticated| L[Sign in or second step]
 G -->|Authenticated| T[App tabs / admin operations]
 T --> F[Feature screen]
 F --> H[Scoped load and view state]
 H --> API[apiFetch selected session and acting dealer]
 API --> B[Backend authorization]
```

Native storage singleton in [index.ts](../../mobile/src/utils/storage/index.ts): AsyncStorage general values, expo-secure-store sensitive values; web Metro picks [index.web.ts](../../mobile/src/utils/storage/index.web.ts), secure* falls through AsyncStorage, NOT equivalent to native Keychain and not inaccessible to script. Optional HttpOnly cookie mode reduces bearer token exposure only when both flags enabled; actual settings withheld. General/secure methods JSON serialize supported primitive values, fallback required, get returns fallback on miss/parse error, set/remove false on failure, never throw (warn path); callers must not silently treat failed sensitive persistence as success. Same token namespace/key on write/read. Avoid raw sensitive local storage/drafts; PWA shell cache not private data cache. Device unregister can use device secret; pending release retained on failed offline logout, retried at launch. Native updateGate version logic independent of web.

Source [mobile/package.json](../../mobile/package.json): Expo57, React19.2.3, RN0.86.3, Expo Router57, Node22 engines/Yarn1.22.22, TypeScript6; build:web exports dist and checks ZXing WASM. Dist not backend runtime assets except selected images copied Docker. GitHub Actions publishes the validated export to Cloudflare. Do not infer current UI feature availability from a folder alone; role/feature switches and deployed revision matter.

### The Give cover vehicle page on a computer

[CoverCarDesktop.tsx](../../mobile/src/redesign/give/CoverCarDesktop.tsx) lays out the page a covering dealer sees (#877), from the same parts and at the same scale as the dealer's own vehicle page (#1530): the photos beside Your cover, then Vehicle details beside Live listings, then Condition & service, Reconditioning with Reports under it, and Recalls & known issues. [CoverCar.tsx](../../mobile/src/redesign/give/CoverCar.tsx) loads the car and decides between this page and the phone layout, which is separate.

| Part | Behaviour |
| --- | --- |
| Photos | The same photo block as the dealer's own vehicle page |
| Your cover | TransUnion's trade, retail and new list price with their date, the amount, and the rand difference from trade as the dealer types. Estimated figures are labelled as estimated. The warning above retail stays |
| Skip | Goes to the next car in the Give cover queue, or back when there is no queue. It sends nothing to the server |
| Review cover | Opens the confirmation. Nothing is sent until the dealer confirms |
| Declining | Not on this page (owner, 12 December 2026). On a computer, a dealer declines from the opened row in the Give cover list. The phone layout keeps its Decline button |
| Live listings | One row per site. Pressing a row opens the listings window inside the app |
| Identifiers | Plate, VIN and engine number are always in view, in Vehicle details (owner, 25 December 2026, #1530) |
| Reports | The reports the seller ordered, each with View. A `tab=reports` link still opens them in a window |

Test: redesignCoverCar.

### Initial dealership state (#962)

The shared request client adds the startup flag only on the four POSTs that can complete sign-in. The authentication provider can use the returned user immediately. New valuation reads the home province and group managers can switch before any reload. No second profile request runs during sign-in. The phone profile for administrators still receives original pictures.

## 6. Source route and feature inventory

This is an actual Git-tree navigation inventory, not a guarantee each feature is enabled. 35 Expo route files and 20 feature directories at baseline. Link to screen wrappers and owning feature; avoid moving domain logic into routing files.

| Route file | Expo path/group |
| --- | --- |
| [(app)/_layout.tsx](../../mobile/app/(app)/_layout.tsx) | (app)/_layout |
| [(app)/cover.tsx](../../mobile/app/(app)/cover.tsx) | (app)/cover |
| [(app)/cover/[id].tsx](../../mobile/app/(app)/cover/[id].tsx) | (app)/cover/[id] |
| [(app)/covers/[id].tsx](../../mobile/app/(app)/covers/[id].tsx) | (app)/covers/[id] |
| [(app)/deal-outcomes.tsx](../../mobile/app/(app)/deal-outcomes.tsx) | (app)/deal-outcomes |
| [(app)/dealers.tsx](../../mobile/app/(app)/dealers.tsx) | (app)/dealers |
| [(app)/design.tsx](../../mobile/app/(app)/design.tsx) | (app)/design |
| [(app)/get-cover.tsx](../../mobile/app/(app)/get-cover.tsx) | (app)/get-cover |
| [(app)/governance.tsx](../../mobile/app/(app)/governance.tsx) | (app)/governance |
| [(app)/history.tsx](../../mobile/app/(app)/history.tsx) | (app)/history |
| [(app)/index.tsx](../../mobile/app/(app)/index.tsx) | (app)/index |
| [(app)/more.tsx](../../mobile/app/(app)/more.tsx) | (app)/more |
| [(app)/my-covers.tsx](../../mobile/app/(app)/my-covers.tsx) | (app)/my-covers |
| [(app)/partner-api.tsx](../../mobile/app/(app)/partner-api.tsx) | (app)/partner-api |
| [(app)/profile.tsx](../../mobile/app/(app)/profile.tsx) | (app)/profile: Preferences holds the notification choices, a Push and an Email column per item from the server's catalogue (#1130), side by side from 620 px of card width and stacked under each item below it. An email switch the dealer never set follows the push switch (`email_follows`): `usePrefs` moves it with push and puts it back if the push save fails. A save's reply gives only what that save decided (a following email switch's new value after a push save), so an older reply can't roll back a switch whose newer save landed; a failed first email change returns the switch to following push |
| [(app)/rewards.tsx](../../mobile/app/(app)/rewards.tsx) | (app)/rewards |
| [(app)/scan.tsx](../../mobile/app/(app)/scan.tsx) | (app)/scan |
| [(app)/since.tsx](../../mobile/app/(app)/since.tsx) | (app)/since |
| [(app)/submissions.tsx](../../mobile/app/(app)/submissions.tsx) | (app)/submissions |
| [(app)/submit.tsx](../../mobile/app/(app)/submit.tsx) | (app)/submit |
| [(app)/suppliers.tsx](../../mobile/app/(app)/suppliers.tsx) | (app)/suppliers |
| [(app)/vehicle/[id].tsx](../../mobile/app/(app)/vehicle/[id].tsx) | (app)/vehicle/[id] |
| [(app)/vin-reports/index.tsx](../../mobile/app/(app)/vin-reports/index.tsx) | (app)/vin-reports/index |
| [(app)/vin-reports/new.tsx](../../mobile/app/(app)/vin-reports/new.tsx) | (app)/vin-reports/new |
| [(auth)/_layout.tsx](../../mobile/app/(auth)/_layout.tsx) | (auth)/_layout |
| [(auth)/forgot-password.tsx](../../mobile/app/(auth)/forgot-password.tsx) | (auth)/forgot-password |
| [(auth)/login.tsx](../../mobile/app/(auth)/login.tsx) | (auth)/login |
| [(auth)/register.tsx](../../mobile/app/(auth)/register.tsx) | (auth)/register |
| [(auth)/reset-password.tsx](../../mobile/app/(auth)/reset-password.tsx) | (auth)/reset-password |
| [_layout.tsx](../../mobile/app/_layout.tsx) | _layout |
| [index.tsx](../../mobile/app/index.tsx) | index |
| [kredo-api/docs.tsx](../../mobile/app/kredo-api/docs.tsx) | kredo-api/docs |
| [operations.tsx](../../mobile/app/operations.tsx) | operations |
| [privacy.tsx](../../mobile/app/privacy.tsx) | privacy |
| [support.tsx](../../mobile/app/support.tsx) | support |
| [why.tsx](../../mobile/app/why.tsx) | why |

| Feature folder | Source |
| --- | --- |
| admin-ai | [feature](../../mobile/src/features/admin-ai/) |
| admin-dashboard | [feature](../../mobile/src/features/admin-dashboard/) |
| admin-dealers | [feature](../../mobile/src/features/admin-dealers/) |
| admin-notifications | [feature](../../mobile/src/features/admin-notifications/): Cockpit > Notifications (#866): channels and providers, Templates (#1130: the wording of each dealer email, previewed in a sandboxed frame at desktop or phone width, tested on yourself and published) and the delivery log, which names every catalogue event, including the cover and feed emails (#1130), and its reasons (`switched_off_by_user` when the dealer turned the email off). See [notifications-architecture](notifications-architecture.md) |
| admin-overview | [feature](../../mobile/src/features/admin-overview/) |
| admin-rating | [feature](../../mobile/src/features/admin-rating/) |
| admin-shell | [feature](../../mobile/src/features/admin-shell/): the cockpit menu scrolls when the window is too short for it, open or collapsed; collapsed, the hovered icon's label is drawn at the sidebar root, outside the scroll area, so it is not clipped. The wide shell keeps this group's navigator mounted on every section (#1505), but Audit and logs is the only route it draws. A phone screen such as `/scan` never starts there, so opening its address can't clear a kept scan or ask for the camera: one shell and one dashboard serve the whole visit, and Back, Forward, refresh and a link to `/?view=<section>` work. An open car or person is in the address too (`/?view=submissions&car=<id>`, `/?view=dealers&person=<id>`, #1536), so Back closes it and a refresh opens it again; [returnTo](../../mobile/src/navigation/returnTo.ts) keeps only a plain id through sign-in. Other addresses in the group go to the Overview. When the window crosses 1024 px, nothing is drawn for one tick, because the shell and the tabs are different navigators; the admin then starts on the Overview |
| admin-users | [feature](../../mobile/src/features/admin-users/) |
| auth | [feature](../../mobile/src/features/auth/) |
| dealers | [feature](../../mobile/src/features/dealers/) |
| governance | [feature](../../mobile/src/features/governance/) |
| groups | [feature](../../mobile/src/features/groups/) |
| home | [feature](../../mobile/src/features/home/) |
| legal | [feature](../../mobile/src/features/legal/) |
| notifications | [feature](../../mobile/src/features/notifications/) |
| operations | [feature](../../mobile/src/features/operations/) |
| profile | [feature](../../mobile/src/features/profile/) |
| scan | [feature](../../mobile/src/features/scan/) |
| submissions | [feature](../../mobile/src/features/submissions/) |
| submit | [feature](../../mobile/src/features/submit/) |
| vehicle | [feature](../../mobile/src/features/vehicle/) |

New screen must declare route, auth/role and feature gating, active dealer context, loading/empty/error/stale states, cancel/fence rules, data contracts, component/theming reuse, accessible native/web layout, deep link/return behaviour and tests. Keep pricing/private fields out of cover-agent view on server, not hidden JSX. No browser screenshots or UI behaviour verified in this pass.

## Desktop licence disc reader (#1071)

[GetCoverDesktop](../../mobile/src/redesign/getcover/GetCoverDesktop.tsx) keeps four buttons in one labelled group. My phone starts selected. The tick, colour and pressed state reflect the same selection. Below 1160 px the desktop picker uses smaller artwork and gives the longer Upload photo label extra space alongside the dealer sidebar. The [illustrations](../../mobile/src/redesign/getcover/DiscMethodArt.tsx) are local decorative SVGs and require no network fetch.

Selecting a method reveals its controls and clears any previous read error. Sending an SMS, starting the camera and opening the file picker each require a separate action. The scanner receives keyboard input on focus. The [desktop tests](../../mobile/__tests__/redesignGetCover.test.tsx) cover the single selection, sending, polling and dealership changes. The phone capture routes and manual entry rules stay unchanged.

## Phone feedback (#1222)

16 December 2026, compared with `1eacefc`. The [motion helper](../../mobile/src/redesign/phoneMotion.ts) checks the web platform, a phone user agent (iPhone, iPod or Android Mobile), the dealer breakpoint below 960 CSS pixels, a coarse primary pointer, normal motion preference and Web Animations support. Phone browser tabs and installed phone PWAs use the same gate. A narrow desktop, desktop PWA, tablet or native app retains its existing feedback. Desktop-mode phone browsers may also retain the original treatment. The check controls decoration only.

| Event | What moves | When |
| --- | --- | --- |
| Give cover | 260 ms shield on the existing success notice | The current car's save succeeds. Declines and errors keep their own text. |
| Record a sale | 340 ms key fob | Both the outgoing outcome and the successful response say the deal is done. Reopening, saving an offer and recording no deal are excluded. |
| Received offers | 280 ms envelope by the open count | Open covers appear or the leading cover changes in the vehicle view. Amounts stay inside the authorised view. No background notification or additional polling. |
| Submit, report and scan | Car on the submission receipt, folded page on the ready PDF and tick on the decoded VIN | The existing outcome, current PDF URL or checked scan controls insertion. |
| Controls and capture | Tab and bookmark press, changed photo after load, selected panel lift | These are local interactions. The existing optimistic bookmark and rollback still own its state. Reopening the photos step leaves restored shots still. |

The [inline drawings](../../mobile/src/redesign/PhoneMark.tsx) are decorative. The text, live region, dismissal and action targets remain available immediately. The topmost toast host uses the same toast object when a confirmation sheet closes. A weak set prevents replay on that handoff. Marked confirmations skip the usual JavaScript drop animation. Other toasts follow the original path. The browser runs finite transforms and releases the preference listener on cancellation or completion. A reduced-motion change cancels active transforms. There are no new remote assets, timers, data stores or dependencies.

[Phone motion tests](../../mobile/__tests__/phoneMotion.test.tsx) cover gating, replay, dismissal, animation lifetime and confirmed deals. [Cover tests](../../mobile/__tests__/redesignCoverCar.test.tsx) exercise pending, failed and successful writes. In an isolated Chromium comparison the phone cover notice scheduled zero JavaScript frame callbacks versus 23 on the previous version. Desktop and reduced-motion notice captures matched. Real-device timing and the deployed bundle remain unverified. Reverting this UI change restores the previous feedback without data changes.

## Dealer cover flows on phones (#1062, #1070, #1078)

The phone tab bar stays visible on the Give cover feed. The full-screen car page at `/cover/{id}` hides it in the installed apps, mobile browsers and PWAs. This replaces the browser behaviour from #621. Full-screen sheets have their own opaque background while loading.

Opening a car inside the feed keeps the current URL. The detail header returns to the feed. Browser Back follows page history and leaving the feed dismisses the detail. See the [phone and desktop browser comparisons](../design/phone-cover-1070/README.md).

In native apps, after a scan from Get cover, Back from the first wizard step returns to Get cover. Opening the submitted valuation also leaves Get cover as the return screen. In Waiting, applying filters or removing a filter chip starts at the first match and scrolls to the top. Cancelling a filter edit keeps the current car.

Dealer tabs follow visit history. On phones the wizard header returns to the preceding step, then the previous screen. Native Android Back does the same. Web keeps browser history and uses route replacement when leaving Scan for Submit or opening a completed valuation. The wizard controls wait for a pending save or submission. Saving a draft, resetting the form or submitting successfully clears the Submit tab’s draft parameter so selecting the same draft loads it again.

Waiting follows the selected ID across refreshes. If it leaves the list, the card at its position takes over, or the last remaining card. The open car keeps its original list of IDs for navigation only. The current feed and vehicle still determine whether a price can be confirmed. Leaving Give cover dismisses the car and filters, including during loading or an error. The loading and error header offers Back. Covers received shows outcome descriptions and readable labels for inactive covers.

The dealer layout follows `useDesk()` in [tokens.ts](../../mobile/src/redesign/tokens.ts). Native iOS and Android share one phone layout with browser tabs and installed PWAs below 960 CSS pixels. At 960 and above, web keeps its sidebar, tables and six-step wizard. The admin shell has its own rules. Home keeps its dashboard. `nav.ts` and `TabBar.tsx` select Home, Get cover, Give cover, Valuations and More. History is under More alongside Reports and recon suppliers. The profile opens from the dealer card, separately from sign-out. Support & FAQs uses the existing support route. The rewards flag still applies and the phone menu omits Trading desk. Menu placement grants no additional access.

| Surface | Read or action | State and failure handling |
| --- | --- | --- |
| Get cover | `GetCoverApp` reuses the scoped progress board and draft loader. Show up to three in-progress valuations and the link to the full list. | Loading, retry and empty states are independent of camera, photo and manual capture. Clear denied reads. |
| Capture | `SubmitRedesign` runs Vehicle, Photos, Recon, Service history and Condition as five phone steps and saves the current one. Desktop adds Review as step six, which the phone maps to its final step. Recon holds the inspection, the panel editor and the repair costs. Condition holds the overall word, the ratings, paint and accident history. | Recheck all five steps and the catalogue before handing off to the existing submission flow. Photos precede the interactive panel editor. The panel subtotal uses the existing marks and pricing rules. |
| Covers received | `VehicleMobile` and `ReceivedApp` use the owner vehicle screen model. Expand an offer to contact its dealer. The highest open figure excludes inactive covers. The covers page at `/covers/{id}` opens with nobody picked, and its Accept button stays off until the dealer picks a cover; if that cover closes, nobody takes its place (#1499). | Completed outcomes retain results and the edit permission gate. Deal actions open the existing outcome sheets. Keep history, reference figures, evidence, My offer and the Trust Report accessible. |
| Give cover | [GiveMobile](../../mobile/src/redesign/give/GiveMobile.tsx) is one scrolling list of cards (#1673): photo, name, mileage, province, body type, trade and retail value, the number of covers, Details and Place cover. Above it are the tabs, four body types and the filters that are on. The search, Filters and Sort ([ListControls](../../mobile/src/redesign/give/ListControls.tsx)) stay in view while the cars scroll. More cars load as the end comes near, and a failed page waits for Try again. The reasons for a pick and the status of a returned price sit on the card. In economy mode [ListStatus](../../mobile/src/redesign/give/ListStatus.tsx) offers Refresh now above the cars. Skip car lives in Vehicle actions on the car page and never declines or writes. | Filter edits and counts are local until Apply. Closing the sheet discards edits. Another tab, search, filter or order starts at its first car. Limits and refresh failures remain visible. |
| Cover detail | `AppDetail` reuses `CoverCar`, the agent detail endpoint, protected report delivery and the price confirmation. Under the photo come the name, six facts (mileage, gearbox, fuel, colour, service history and condition), Your cover, and a row for each section. Condition & recon starts open. Market listings are only read when that row is opened. Trade, retail and the time left stay above the action bar, and each explains itself when pressed. On phone web the full-screen detail shares the existing Sheet focus stack with dialogs, including price confirmation and the Trust Report. | A changed dealer or car gets a fresh opening. A car dropped from the loaded list cannot be confirmed from that opening. A confirmed price uses the server revision when supplied. Refresh the list after a write. |

### Covers received details (#1078)

[VehicleMobile](../../mobile/src/redesign/vehicle/VehicleMobile.tsx) keeps separate trade and retail figures in the [phone price card](../../mobile/src/redesign/Phone.tsx), under Highest cover and My offer and directly above the covers received. Missing amounts use a dash and estimates retain their source warning and earlier prices. Under Customer deal, My offer to customer and Timeline expand independently. Changing vehicle detail tabs preserves both rows and the unsaved offer. A change of vehicle resets the rows and selected tab (#1411). On desktop, [VehicleDesktop](../../mobile/src/redesign/vehicle/VehicleDesktop.tsx) shows trade and retail in their own block directly above Covers received, at every desktop width; they were under My offer (#1493). Their explanations open downwards, because the block can be the first in the scroll area.

Both phone pages use [VehicleDetailTabs](../../mobile/src/redesign/vehicle/VehicleDetailTabs.tsx) (#1411, #1412). The [tab bar](../../mobile/src/redesign/ui.tsx) shows Recon, Photos, Market and Reports with one panel visible. Each tab controls the same panel. The panel takes its accessible name from the selected tab, including after keyboard navigation. Recon opens first and uses the same item total as the list. Photos counts available vehicle slots and repair photos together. On Get cover, Reports keeps the existing order and view permissions and excludes the separate Trust Report. [useVehicleScreen](../../mobile/src/redesign/vehicle/useVehicleScreen.ts) starts the three marketplace summaries when Market is first selected for that car. Switching tabs keeps the search alive. The search key and cancellation rules above still apply. Desktop loads those summaries immediately and retains Offer history (#1216).

On Give cover, Identity & mileage and Service & recalls expand independently under Vehicle checks. The condition summary remains above the price. Switching tabs preserves the typed cover and both checks. Photos opens the selected image in the existing gallery. The Reports panel and the report shortcut share the seller’s read-only reports and certificate eligibility checks. [CoverCar](../../mobile/src/redesign/give/CoverCar.tsx) starts phone listing summaries on the first Market selection per car. Desktop still requests them on opening.

[Phone gallery selection](../../mobile/src/redesign/vehicle/useDetailPhotos.ts) (#1419) uses the six vehicle slots, including legacy sides. Only Photos shows a separate Recon photos heading when the current detail has repair pictures. Each line uses its photo list or its older single photo. Private inspection panel captures stay separate. The enlarged [gallery](../../mobile/src/redesign/give/OpenCar.tsx) opens at the tapped position, skips missing slots and lets the user swipe or tap either arrow across both sets. The hero and its prefetch list keep only vehicle pictures. The viewer also works when only repair photos are available.

[Give cover on phones](../../mobile/src/redesign/give/AppDetail.tsx) keeps the car count between Previous and Next (#1420). Place cover scrolls to the price and focuses the editable amount during the same tap, even from More. An existing price, the review step, confirmation and the choice to revise a standing cover are preserved (#1421). An automatic scroll on opening does not focus the field.

Both vehicle pages and the listing selector use [the same marketplace order](../../mobile/src/features/vehicle/liveListingsNames.ts) on phones and desktop (#1422). AutoTrader comes first, then WeBuyCars and Cars.co.za. The [Get cover phone header](../../mobile/src/redesign/vehicle/VehicleMobile.tsx) keeps Trust Report beside Share. Below 370 px Share uses its icon and accessible name. Pending history still disables the report action (#1423). A gold seal identifies the ready report. In [Covers received](../../mobile/src/redesign/vehicle/ReceivedApp.tsx), only the highest open cover gets the mint card. Its accessibility hint reads “Highest cover”. It expands in place for dealer contact details (#1426). The reports section is called Reports across navigation, vehicle details and ordering. Dealers open Reports directly from the desktop menu or under More on phones. Admin counts and billing keep the specific VIN reports label. The existing VIN field, URLs and permissions remain unchanged (#1424).

### Phone car page and shared phone pieces (16 Dec 2026, #1214 to #1221)

- **Opening sections.** Every phone disclosure (the shared `Disclosure` in [Phone.tsx](../../mobile/src/redesign/Phone.tsx), Give cover's Vehicle checks, Help answers, a cover's contact row, Home's analytics, the detailing and panel lists) opens through [Reveal.tsx](../../mobile/src/redesign/Reveal.tsx). The body mounts at once, grows from nothing to its measured height and fades in over `MOTION.reveal` (0.6s) on `MOTION.revealEase`, an even curve slow enough that a press is plainly seen (#1342; was 0.3s on the design ease). An open section shows its summary and chevron in mint; with `card`, its body sits in the gunmetal card Reports uses (#1342). Closing runs the other way, then unmounts. Once open it takes its natural height, so content that loads later still fits. With reduced motion it appears and goes at once. Height can't use the native driver; the bodies are small (#1214). Reversed mid-run, it turns back from where it is: closing while it opens keeps the body until it has shrunk, and reopening while it closes stays clipped until it has grown. "Still closing" and "settled open" are kept apart for this, and a section that starts open or closed runs nothing.
- **Header.** The phone header names the page with the car's reference, `TA-…`, falling back to "Covers received" (#1215); the line under the photo no longer repeats it, and shows only how long the car is open for covers (#1241, #1339). The status tag sits on the photo, bottom right. Under the title and meta line, four blocks show Condition, Mileage, Fuel and Transmission from the car's `specs`; under them a second strip shows Colour, Service history and the M&M code when known, then the VIN. These replace the Identity & mileage section, and Condition & recon no longer repeats Overall and Service history (#1342). The meta line above them no longer repeats mileage and condition; it shows the province and the submitted date (#1242). The number plate is no longer shown there (#1220). The line about covers staying open after the feed is gone (#1217).
- **TransUnion mark.** `Figures` puts TransUnion's small round mark (`TransUnionMark`, the ring and "u" from [TransUnionLogo.tsx](../../mobile/src/redesign/TransUnionLogo.tsx)) beside any label starting "TransUnion". Estimates are labelled "Estimated", so they never get it (#1218).
- **Home shortcuts.** On phones, My Valuations and My Covers take the Get cover and Give cover colours (border, surface and icon) like the action cards above them (#1219).
- **Contacts.** A cover's message button shows WhatsApp's glyph ([WhatsAppLogo.tsx](../../mobile/src/redesign/WhatsAppLogo.tsx)) in WhatsApp green. The phone button asks "Phone call" or "WhatsApp" (`Contact` in [parts.tsx](../../mobile/src/redesign/vehicle/parts.tsx)): the apps use the system dialog, and a browser opens the same two choices in a small `Sheet`. WhatsApp opens the chat through `wa.me`, where the dealer can call; there is no public link that starts a WhatsApp call (#1221).
- **Desktop car page columns.** In the top row, the middle column (Service history, Identifiers, Valuation timeline, Deal log) is a fixed 270px and the covers column stops at 720px ([desktopStyles.ts](../../mobile/src/redesign/vehicle/desktopStyles.ts)). On a wide window the freed width goes to the photo column, so the photo grows and the middle column has no empty half. At 1440 and below the page is as before (#1228). In a narrow photo column (about 1280 wide) the My offer row wraps its button to its own line, and the trade and retail figures keep room for the full amount, with the TransUnion logo wrapping under them (#1229).

No new API, request or stored data; the facts come from the vehicle already loaded. See [Reveal tests](../../mobile/__tests__/reveal.test.tsx), [phone and resize tests](../../mobile/__tests__/redesignMyCarResize.test.tsx) and [native dealer tests](../../mobile/__tests__/nativeDealer.test.tsx).

**TransUnion value lookup scans the disc (#1231).** The lookup sheet on Home ([TuLookupSheet.tsx](../../mobile/src/redesign/home/TuLookupSheet.tsx)) has Scan disc, which opens the existing scan screen (camera, Capture, Upload photo) with `returnPath: "tuLookup"`. The sheet closes first, because its layer would cover the scan screen; [DealerDashboard.tsx](../../mobile/src/redesign/home/DealerDashboard.tsx) keeps the typed form and, when Home is focused again, reopens it with the disc's VIN and licence number (`takeScannedDisc(owner, "tuLookup")` in [discScan.ts](../../mobile/src/features/scan/discScan.ts)). `afterScan` keeps the typed form when nothing was scanned (cancel, Type it). A scan that read only the VIN or only the plate keeps the typed other half only when the half it read matches what was typed; otherwise that half is left empty, so a lookup never pairs one car's VIN with another car's plate. It looks only when Scan disc was pressed, so a scan left for another screen is never taken. On the scan screen ([ScanRedesign.tsx](../../mobile/src/redesign/scan/ScanRedesign.tsx)), "Use these details" goes back to the lookup; for any caller other than Submit (a VIN report, a car's disc, the lookup), Type it goes back to that caller instead of opening Submit, and the button says "Use these details" instead of "Continue · step 1 of 4". The paid lookup still runs only on Look up values. See [Home tests](../../mobile/__tests__/redesignHome.test.tsx) and [scan tests](../../mobile/__tests__/redesignScan.test.tsx).

Reports counts available delivered rows and completed ownership history. Pending and disabled rows do not count. The separate Trust Report button stays in the header. Opening the list does not order a report. Existing permission checks, order confirmations, delivery and ownership restrictions remain in the screen model. See [phone and resize tests](../../mobile/__tests__/redesignMyCarResize.test.tsx).

There is no new API, supplier integration, polling loop, persistence format or schema migration. The preview count reflects **loaded** vehicles subject to existing list caps. Test phone layouts, gesture direction, draft resume, photo and repair ordering, confirmation and scope changes with the mobile tests. Compare the web layouts at narrow and desktop widths. On real devices verify the picker, camera permission, safe areas, keyboard, screen reader and report handoff.

### Phone controls and bounded queue counts (#1385)

The phone web bar uses a navigation landmark with one current link. The vehicle timeline groups each step as a list item. Empty comparison messages remain inside a table row and cell. The shared information and dismissal buttons occupy at least 44 by 44 layout units, including on web where hit slop does not extend the DOM target. Keeping a vehicle for stock displays the entered amount on confirmation and uses the existing stock outcome.

The admin Home badge and both inbox headers reflect `counts_truncated` on the same response as the counts. A plus sign denotes a lower bound, even for zero, alongside a visible note about the newest 4,000 cars. [queueCounts.ts](../../mobile/src/features/submissions/queueCounts.ts) shares that wording with the desktop queue. The server has counted every car since #1444, so `counts_truncated` is false and the plus sign shows only against an older server.

## Key-term tooltips (#726)

The ⓘ (`InfoTip` in [InfoTip.tsx](../../mobile/src/redesign/InfoTip.tsx): the solid icon, the white label bubble switched off, the explanation also the button's accessibility hint) now sits beside the terms a dealer has to understand to read a car. The words live in one file, [keyTerms.ts](../../mobile/src/redesign/keyTerms.ts), as static text with a test id each, so a tip makes no request and keeps no state. **Trade value** and **Retail value** are explained as TransUnion's figures, the trade value accepted as the valuation at submission (TradeAPP gives none of its own); an estimate keeps its own explanation (`valueTip`). They show on the car page's details strip, in the Give cover table headings and on the cover card. On the phone's Give cover car page the trade, retail and time left figures are themselves the buttons (#1673). The cards in its list explain nothing. **Match** is explained beside the live listings filter (`LiveListingsResults`): Exact match, Same trim, not confirmed and Similar trims. **Covers** is explained on the car page's covers heading and the My valuations Covers column. **Leaves feed in** and the Feed deadline and Live feed headings share one explanation built from `FEED_DAYS` and `MAX_FEED_DAYS` in [carStatus.ts](../../mobile/src/redesign/carStatus.ts): the dealer who loads a car chooses 7, 14 or 21 days or any number from 1 to 30 (14 unless changed), sending it again after an edit starts the days again, and covers already given stay open until the outcome is recorded. Table headings take an optional `tip` on a column ([Table.tsx](../../mobile/src/redesign/Table.tsx)); the tooltip always opens below the heading (`below` on `InfoTip`), because the table block clips what opens above it. The heading row sits above the rows (`zIndex`), so the tooltip opens over them, and the ⓘ gives back its padding so the heading keeps its height. Phone `Figures` take a `tips` map keyed by label. In a browser a tap or click focuses (or hovers) the ⓘ before its press arrives; the focus opens the tooltip, and the press that follows a focus or hover leaves it open instead of toggling it shut, so a phone browser can open one at all. The next press closes it; leaving or blurring the ⓘ closes it too. The grid cards' small stat lines carry no tip, as the card clips what opens beyond it. There is no "Ready to sell" callout in the Car Feed to explain. See [keyTermTips.test.tsx](../../mobile/__tests__/keyTermTips.test.tsx).

## Dealer phone header and make preferences (#1416, #1418)

[PhoneHead](../../mobile/src/redesign/Page.tsx) sizes the full TradeApp wordmark, including “Get Cover, Give Cover”, against the available width. The mark reaches 48 points at a 390-point viewport. The [header actions](../../mobile/src/redesign/TopBar.tsx) reserve 44 points each for Alerts, Help and Profile. Below 460 points or with enlarged system text, Help retains its icon and accessible name and drops its visible caption. Desktop and sign-in keep their compact logos.

The [390 × 844 header capture](../evidence/1417/header-390x844.png) shows the isolated React Native Web header rendered in Chromium with a sample profile and three unread alerts. Only the header was mounted. This checks spacing independently of the dashboard and does not verify a physical device.

The [Waiting make control](../../mobile/src/redesign/give/Recommendation.tsx) shares the make lookup with the picker. The logo and preference symbol remain inside the same button, with no extra API request. See [Cover picks](../modules/cover-picks.md) for fallback and tap behaviour.

## Collapsing the desktop menu (#1551)

A small button at the foot of the desktop menu collapses it to its icons and opens it again. In the dealer's menu it sits beside Help & support, in the regional manager's beside Sign out. It shares that line, so the menu gets no longer and the whole daily joke still shows (#1560). Collapsed, the joke is hidden. Collapsed, each link shows its name beside its icon on hover or keyboard focus, the current page stays marked and the unread alert count stays on the bell. The browser remembers the choice for that computer, under `dealer.sidebar.collapsed`. If storage is blocked, the choice lasts until the page is reloaded.

[sidebarWidth.ts](../../mobile/src/redesign/sidebarWidth.ts) holds the two widths and the choice. Pages that work out their own layout beside the menu (Home, the dashboard, the vehicle page, the vehicle grid and the regional workspace) read the width from it, and so does the alerts panel, so they use the freed 144 px at once. The choice is read before the first paint, so the page doesn't open at one width and jump to the other. Phones have no such menu and are unchanged.

## Dealer Home activity strip (#811)

`mobile/src/redesign/home/PlatformActivity.tsx` sits below the dashboard on desktop and phone.
It keeps the SAST day and animation value in state. Focus, foreground and local midnight reconcile
the day before displaying new activity. A stale response cannot repopulate the previous date.
`useScopedLoad` isolates the signed-in user and acting dealership and clears denied data.
Normal mode uses the shared change watcher for new activity. Economy mode uses a grey indicator and reads on visits. The server clock sets the day boundary.

The status lens and text distinguish refresh failure from an empty day. The time is inset on desktop,
while the phone uses a second line for the event. Reduced motion disables automatic rotation and fades.
Pointer hover, keyboard focus and the open sheet pause rotation. Only linked vehicles show an exact time.
Cars are named by the shared `carName` (#1552): year, make, then the derivative. The model is added only when the
derivative doesn't say it, and the catalogue's production years are left out. See `mobile/__tests__/redesignHome.test.tsx` for rollover and retry cases.

## Trust Report builder for the owning dealership (#940)

`VehicleRedesign` mounts `OwnerTrustReport` above both layouts, keyed by vehicle. The report starts with every extra off. Readiness uses the current vehicle, condition, photos and ownership report. Covers use the existing count and, when the list is complete, the highest open cover by the vehicle page's own rule, so a declined or closed price is never shown as the highest. Managers of the car's dealership also get an External Covers switch (#1635). It uses the external covers the vehicle page has already read, and is disabled with the reason while the car has none or they couldn't be read. Either covers switch makes the report the internal Dealer File. No report order or PDF request runs when options open or change. Waiting for ownership history blocks generation.

Only users with My Offer edit permission can add a missing offer here. Saving sends `dealer_offer_zar` and `offer_if_absent` to the deal handler. Change an existing offer on the vehicle page. A saved R0 is read-only and cannot be included in a report until the amount is positive. A successful save selects Purchase Offer. A failed save preserves the draft. The buy-in never substitutes for My Offer.

Generate PDF pins the chosen URL, filename and audience together in `TrustReportSheet`. Edit options discards the preview. On web, print, download and Email use the preview bytes. On a computer, Email downloads an Outlook-compatible .eml file with the customer PDF attached. In a phone or tablet browser it opens the device's share menu with the same PDF, or downloads the PDF when the browser can't share files. On native, the guarded viewer opens automatically and the device handles printing and saving. Email uses the device chooser for a mail app. Dealer Files disable Email. Give cover retains its own manual viewer and existing permissions.

## Dealer Home dashboard (#941)

[HomeRedesign](../../mobile/src/redesign/home/HomeRedesign.tsx) scopes each view to the signed-in dealer.
The default [dashboard](../../mobile/src/redesign/home/DealerDashboard.tsx) uses the existing
sidebar and phone header. Worklist uses `/?view=worklist` so browser Back, refresh and the sidebar Home
link can distinguish it from `/`. The billing hold is visible in either view. Home shows the number
of cars with covers to review. Opening the dashboard does not mark any covers seen or request
the received-cover batch. Worklist and Since use those details.

Desktop pairs Get Cover and Give Cover with My Valuations and My Covers. The right column
shows Receiving cover, Giving cover and Deals done. Each cover summary opens filtered lists
from the loaded data, including vehicles leaving the feed within 24 hours. The TransUnion
lookup and counters share a row with the deal ring and legend. Phones retain their
two rows of counters, three action cards and separate shortcuts for cover agents.
On wide desktop screens (at least 1230 px), vertical spacing follows the window height.
The action rows stay in place when Analytics opens. The activity ticker remains in the
page flow so short windows, wrapped content and account notices can still scroll.
To check the fit, expand Analytics at 1920 × 928 and 1440 × 900 with five makes and all
three deal categories. The entire ticker and its controls should be visible without scrolling.
The [Home colours](../../mobile/src/redesign/tokens.ts) pair receiving with mint and
giving with blue. Each action has a text label, icon and visible keyboard focus.
The Get Cover, Give Cover, My Valuations and My Covers tiles show a count at the bottom right:
the dealer's cars open for covers, the cars in Give Cover's Waiting list, the valuations in progress and the dealer's covers still open. A tile shows no figure until its own count is known. The first
three come from the [totals](api-architecture.md) on Home's existing list reads.
On desktop the My Covers tile and the sidebar's My Covers open one page, [`/my-covers`](../../mobile/app/%28app%29/my-covers.tsx) (#1536): every cover the dealer gave, a page at a time. An old `/?view=covers` link still works. Home checks
cover-agent access and waits for the covered vehicles to load. A dealer can still open
another list or dialog during that wait. Doing so clears the shortcut, as does closing
the list, changing dealer scope or losing access. The link grants no permissions.
The tabs remount when a group manager picks another dealership, so
[useChooseDealership](../../mobile/src/features/groups/useChooseDealership.ts) clears the
shortcut before the change. Restoring the saved dealership keeps it.
The existing cover-agent flag controls access to giving, queue and covered vehicles.
The [details sheet](../../mobile/src/redesign/home/DashboardDetails.tsx) searches the loaded
rows and renders 25 at a time. Changing account, acting dealership or agent access remounts
the dashboard and closes local dialogs. Only pressing the lookup tile loads the dealer
[TransUnion sheet](../../mobile/src/redesign/home/TuLookupSheet.tsx). A separate submit is required
to contact the supplier. The admin modal shares its result formatting and validation.

[Home analytics](../../mobile/src/redesign/home/HomeAnalytics.tsx) sits above Today on TradeApp.
The three columns share one collapsible panel at 1230 px and above and stack on narrower
screens. The dealer's open list supplies offer gaps and waits.
The independent [analytics request](../../mobile/src/redesign/home/dashboardAnalytics.ts) loads
the monthly comparison, revision events and make counts. Deals done uses the same summary for archived
outcomes even when Analytics is collapsed. The [dashboard](../../mobile/src/redesign/home/DealerDashboard.tsx)
defaults to **Last 30 days**. The ring, legend and vehicle lists use the same filtered rows.
Choosing **This month** reuses the loaded summary. Both choices keep Monthly performance on the current month. Toggling the panel makes no request. Home remembers the setting
for each user and acting dealership. A warm visit reuses the same day and month when the dealer
version matches. Another dealership's queue activity does not refresh the summary. Scope changes remount the view. Only a matching day and month can populate the chart.
The ring falls back to explicitly partial local results while historical outcomes are unavailable.
The [follow-up sheet](../../mobile/src/redesign/home/FollowUpSheet.tsx) sorts by gap, age or
revision time, with labelled values on phones and aligned price columns on desktop.

The ticker can pause rotation independently of day and data refresh. The chevron opens the
day sheet even when the current message links to a vehicle. See the [workflow](workflow-architecture.md)
and [Home tests](../../mobile/__tests__/redesignHome.test.tsx) for the boundaries and routes.

## Phone sheet spacing and ownership history (#1448)

The standard [phone sheet](../../mobile/src/redesign/Sheet.tsx) extends the scroll viewport 12 points into the right gutter and reserves the same space inside it. The indicator stays clear of values and controls while the content lines up with the header and footer. The final row can scroll above the pinned actions. Full-screen sheets and desktop dialogs keep their own layout.

[Ownership history](../../mobile/src/redesign/vehicle/Sheets.tsx) puts the VIN on a separate line and each value below its label on phones. Names and dates wrap without a line limit. Desktop retains two columns. Both layouts use the same report rows and status notes.

## Deal outcomes without a buy-in or profit (#833)

In the [Deal done sheet](../../mobile/src/redesign/vehicle/parts.tsx), Change returns an unsaved outside sale to “Who bought it?” on phones and desktop. The label can wrap beside the inset button. The [outcome draft](../../mobile/src/redesign/vehicle/useOutcome.ts) clears the buyer, version and agreed price together. Save stays disabled until the owner chooses again. A new cover supplies its own price and version. Changing the selection sends no deal update and does not reopen an existing outside sale (#1446).

Dealers record no buy-in (#819), so no screen shows a profit. The [Deal outcomes report](../../mobile/src/redesign/history/DealOutcomes.tsx) has one amount column, "My offer", in every outcome bucket, and Valuation history has it too, on the screen and in the export (#1609, in review). A car without an offer shows a dash. The admin copy of the Deal outcomes screen still shows the value at submission. The car's outcome line shows the agreed sale price only, and no longer falls back to a historic buy-in. The deal hook ([useVehicleDeal](../../mobile/src/features/vehicle/hooks/useVehicleDeal.ts)) keeps only My Offer and the Deal done toggle: the unused classic Deal Tracking card, its buy-in, recon and sale inputs and its profit PDF download were deleted. The deal reply is `{ok, deal}` and the Home tile's counts carry no profit total.

## TransUnion logo (#1025)

[TransUnionLogo.tsx](../../mobile/src/redesign/TransUnionLogo.tsx) draws the TransUnion logo as an outline in one colour. It is the only copy in the app: Home's value lookup card, the values strip and badge in [DesktopValuation.tsx](../../mobile/src/redesign/DesktopValuation.tsx), Give cover's values panel, and the admin's values card, guide and phone tile all use it. It takes a height and a colour: white on dark, dark on light. Don't add a picture of the logo. `TransUnionMark` in the same file draws only the round "tu" mark, from the same paths, for small phone labels (#1218).

The name keeps its capitals inside a sentence too. The review sheet before a cover is placed ([CoverConfirmation.tsx](../../mobile/src/redesign/give/CoverConfirmation.tsx)) compares the cover with trade, or with retail when there is no trade value: "2.4% above TransUnion trade". Only the word "Estimated" goes to lower case there (#1625).

## TransUnion lookups by M&M code (#1120, #1121)

The submit wizard's quote ([useTuQuote.ts](../../mobile/src/features/submit/useTuQuote.ts)) adds the chosen derivative's M&M code to its key and sends it as `mm_code`. Cars typed in by hand send no code. The server uses the code only when TransUnion finds no car for the VIN, or matches it to another variant (#1591). A change of derivative therefore makes a new request, and the server reuses a paid answer that is for the derivative now picked. The app keeps no answer of its own (#1593): each time the last step is opened it asks the server, which reuses what was paid for unless a newer guide is out, and Submit waits for the answer. When the reply carries `vin_vehicle`, the last step shows "Check the variant" above the review: which variant the VIN was matched to, and that the value, or the missing one, is for the variant picked. It never blocks Submit.

**Guide month (#1593).** Only the admin panel shows which month's TransUnion guide is used (owner, 28 December 2026); no dealer screen does. It is on the admin Overview, the admin car page's TransUnion card, the admin's phone home and the admin's phone value lookup. `tuGuide` in [tuAnswer.ts](../../mobile/src/features/vehicle/tuAnswer.ts) words a car's. A car valued before the month was kept uses the month it was looked up in, which was always the guide asked for then. TradeAPP's own estimate shows none.

**Two prices for admins (#1595).** The TransUnion card on the admin's car page in Submissions shows the guide price, which is what dealers see, and under it the price TransUnion adjusts for the car's mileage and condition (`tu_values_adjusted`). No other screen shows the second. A car whose lookup didn't keep it says so, and Look up again gets it.

The admin car page's TransUnion card (`tuCard` in [model.ts](../../mobile/src/features/admin-dashboard/sections/car/model.ts), from #1126) reads the car's TransUnion fields (`tu_values_*` and the latest answer, as the dealer screens do through [tuAnswer.ts](../../mobile/src/features/vehicle/tuAnswer.ts)) and says whether the value was found by the VIN or by the M&M code. It reads `tu_values_found_by`, which the server keeps with the last good valuation on submission and on every priced lookup, so the label is right straight after submission and after Look up again (`tuLookupPatch` sets it from the reply's `mm_used`, fresh or reused). When the code was used because TransUnion matched the VIN to another variant (`tu_values_attempt.vin_vehicle`), the card and the Summary tab name that variant; when TransUnion confirmed it has no car for the VIN they say the VIN is not on its file; and when neither is recorded they say only that the M&M code was used, never why. The reason comes with the value (`tu_values_vin_match`), so it is right straight after submission, before any refresh (#1596). A car valued before the field was kept shows no "Found by" row: the VIN is never assumed. The same holds elsewhere on the page (#1182): the Valuation card says how the set valuation's own quote was found (`price_found_by`), not the latest refresh, and says nothing when unknown; a lookup in the TransUnion card's list says "by VIN" or "by M&M code" only from the record's `by` (`lookupWay`); and a reused older answer without `mm_used` leaves the card's "Found by" unknown. The submit wizard and the card's code comparison read a code as 6 to 8 digits, as the server does. The earlier right rail, which showed the market guide's figures under TransUnion's logo (#1121), was removed by #1126, so this change adds no admin screen code.

## Vehicle step: a car the list can't complete (#1019)

[useCatalogue.ts](../../mobile/src/redesign/submit/useCatalogue.ts) returns `missing`: the label of the first field, fuel type or transmission, for which the dropdown reply counts matching cars but lists no value. The Vehicle step then says which one the list lacks and offers **Type it in**, the same switch as "Not in the list? Type it in"; what was chosen stays filled in. The value is never guessed. The M&M code shown is the one sent for the chosen year, make, model and derivative, or a dash when the server sends none. In the admin's vehicle list upload, [FlatfileUploader.tsx](../../mobile/src/components/admin/FlatfileUploader.tsx) shows the preview's `notes` (how many cars lack one of the two) above its warnings; notes need no tick.

## Vehicle condition editor (#965, #1012, #1027, #1033)

[Detailing](../../mobile/src/redesign/submit/Detailing.tsx) shows eight selectable services with individual prices, instructions and photo controls. Existing manual Valet costs appear as a single read-only subtotal here and remain editable in recon. A service badge counts once with or without a price. At phone widths the costs follow the service grid. Standalone read-only diagrams include the existing manual Valet in the Detailing subtotal.

Take-on and viewing share the [condition tabs](../../mobile/src/redesign/submit/PanelMap.tsx). The tabs use one row on wide screens and three rows in narrow spaces. Each badge counts marked parts in the current draft or saved inspection, including a tyre and rim separately at the same corner. Multiple conditions on one part count once. Dashboard marks count towards Interior. Switching between Overview and Dashboard keeps Interior selected. The counts require no extra requests.

[ConditionParts](../../mobile/src/redesign/submit/ConditionParts.tsx) pairs the tyre and rim at each corner and offers separate spare controls. The mechanical grid shows six systems. Only the selected grid mounts images. Selecting Other reveals the required description in every view.

The final inspection step follows Photos. `PanelMap.tsx` draws the selected view with SVG highlights. The phone layout stacks and collapses the controls. An optional whole-rand cost updates the panel subtotal and overall estimate. Selecting No damage clears the conditions and cost. Submit accepts no new paint readings. An existing measurement appears as Previous reading with an option to remove it. Recon lists included costs read-only with a separate action for other repairs. The editor numbers findings in the same part order as the Trust Report, regardless of which part was marked first. A marked part takes up to three photos. `PartPhotos` shows one Add photo tile: the camera on a touch screen, the file picker on a computer. A touch screen also gets a round photo library button in the tile's corner, as on the Photos step (#1076). Test: extrasPanels.

After Photos, use Exterior, Interior, Tyres & Rims, Mechanical or Detailing. The cabin overview opens a right-hand-drive dashboard detail. The parts list provides a second way to reach small targets. The five tabs share one selection, ordered findings and a running subtotal. On the vehicle page, signed links load when requested and only selected images render.

### Overall condition and the four areas (#1037)

**No edit on the vehicle page (owner, 18 Dec 2026, #1330).** The vehicle page's Condition & recon panel ([Tabs.tsx](../../mobile/src/redesign/vehicle/Tabs.tsx) `VehicleRecon`, desktop and phone) has no Edit button, and its View condition window no Edit condition. The two edit sheets behind those buttons left the app with #1499. A submitted vehicle is changed on a computer with Edit, which opens Submit (#1117). A car loaded as "Vehicle unseen" shows only "Subject to View" in the panel (and as the phone section's summary): no Overall, service history, extras, vehicle condition, recon lines or estimate. The same rule holds wherever the shared `ConditionService` and `Recon` sections draw an unseen car ([DetailSections.tsx](../../mobile/src/redesign/give/DetailSections.tsx) `SubjectToView`): the Give cover page on phone (one line under its Condition & recon heading) and computer, and the shared Trust Report link.

On Submit, choosing an overall word suggests a rating for each of the four areas, from `AREAS`, `PRESET` and `PILL_SCORE`. A rating that was saved or that the dealer chose stays, until **Reset all ratings** is confirmed. The deal log words a change to an area as Good, Fair or Poor, and leaves out the weighted number that follows from them.

## Dealer sign-in panel (#398)

The login route renders `mobile/src/redesign/auth/SignInRedesign.tsx` in a single responsive tree. On wide web screens the vehicle photograph sits beside the form. On phones it sits above it. The brand mark, password reset, passkey option where supported, access request and help links belong to the form. Changing width preserves field values and the active verification step.

The [desktop sign-in image](../../mobile/src/redesign/auth/SignInImage.web.tsx) (#1480) selects one of six locally bundled vehicle photos by South African calendar date. It updates at midnight or when a hidden tab returns. Only the selected WebP loads on a normal visit. An image error falls back to the original Hilux JPEG. The photo owns its timer independently of the sign-in form. Narrow web and [native](../../mobile/src/redesign/auth/SignInImage.tsx) keep their original pictures. [Rotation tests](../../mobile/__tests__/dailySignInPhoto.test.tsx) exercise the date boundary and returning to the tab.

The primary button is mint when ready and subdued while waiting. The secondary passkey action has a face icon and an outlined surface. A slow web check shows a status line with motion disabled for people who prefer reduced motion.

On desktop web, [sign-in motion](../../mobile/src/redesign/auth/signInMotion.ts) uses CSS to draw the accent, stagger the headline and lift the panel by six pixels (#1482). The eight-second photo zoom starts once, 700 ms after the image loads, after the smaller elements settle. The enabled primary button responds to hover and press. Valid fields turn mint on focus while retaining the keyboard outline. The form remains visible and editable throughout. Reduced motion skips all six effects. The [browser check](../../scripts/check_signin_motion.py) runs against a local build, verifies the effects and checks that switching to the phone layout preserves the typed address.

### First visit and dealer access (#1385)

The [production web export](../../mobile/app.json) splits routes so the browser can open sign-in before downloading the inspection and reporting screens. The [root layout](../../mobile/app/_layout.tsx) starts loading the dealer Home module only when an authenticated dealer is being redirected there. A remembered scan link or shared car keeps its own destination. The module import does not mount a screen or read dealer records. [One list](../../mobile/src/navigation/pageCode.ts) holds the code of every signed-in page (#1444). A direct visit fetches its page alongside session startup, and a dealer's browser then fetches the other dealer pages one at a time while idle, about 300 KB compressed on the first visit and none after that. The router opens a page in the same frame when its code is already there. Otherwise React shows the loading mark and holds the finished page back for up to 300 ms. The existing account and dealership checks still precede the data request. An import failure leaves retry and error handling with the router, and idle loading stops at the first file it can't get, as after a release. Data saver and 2G connections skip it. A new page under `app/(app)` must be added to the list; [a test](../../mobile/__tests__/pageCode.test.ts) checks.

The [sign-in panel](../../mobile/src/redesign/auth/SignInRedesign.tsx) prioritises the photo on that screen, using an 800-pixel WebP on narrow web displays. The [web font rules](../../mobile/src/redesign/fonts.ts) let people type before the fonts load. A single local variable face supplies body weights and the browser requests display weights as needed. Native builds retain their static fonts and existing navigation.

[Request dealer access](../../mobile/src/redesign/auth/RequestAccessRedesign.tsx) starts with province and role unselected. After a submit attempt the form identifies each field needing attention, focuses the first and clears individual errors as the applicant corrects them. It accepts local mobile numbers with a leading zero or country code, and explicit international numbers. Email and telephone autofill are enabled. Invalid input never consumes a security token or sends a request. The server still validates every submitted request.

To check a release, export web and open `/login` with a cold browser cache. Count all scripts loaded through first paint, including deferred layouts. Check that sign-in remains usable with font downloads blocked. At phone and desktop widths, submit `/register` empty, correct the highlighted fields and choose a province and role. [Public page tests](../../mobile/__tests__/redesignPublicPages.test.tsx) cover these checks on the form and [sign-in tests](../../mobile/__tests__/redesignSignIn.test.tsx) cover pending fonts.

## Changes to dealer groups

Rename beside a group's name changes the name in place (#1610).

[Dealer groups](../../mobile/src/features/dealers/sections/DealerGroupsModal.tsx) asks the server how many accounts would lose reporting access before a dealership is removed or a group is deleted. Cancel leaves the group intact. Confirmation includes the preview fingerprint. A conflict requires a fresh preview. After the change the window lists what it did to billing, in the server's words, until the next change (#1499).

## Failed reads in the cockpit's Billing (#1499)

[useBillingRead](../../mobile/src/features/admin-billing/api.ts) keeps the last answer when a read fails and says which address it was for (`from`). A tab with figures on screen shows [ReadFailed](../../mobile/src/features/admin-billing/ReadFailed.tsx) with Try again. The invoice list drops rows that belong to another filter, while it loads and after a failure; Show more keeps them. A save calls `show` with the server's answer, so the saved values stay on screen without a second read. Payers are named from the client list; `payerName` falls back to the name the server puts on a group payer's row, as a deleted group is on no list. Tests: [adminBilling.test.tsx](../../mobile/__tests__/adminBilling.test.tsx).

## One key per attempt (#1499)

A credit request ([useCredits](../../mobile/src/redesign/billing/useBilling.ts)) and a new support ticket ([Tickets](../../mobile/src/redesign/support/Tickets.tsx)) send an Idempotency-Key and send the same one again until the server has answered. A changed draft is a new attempt.

## Dealer management centre

Dealerships and their people are managed on [Cockpit > Accounts](../../mobile/src/features/admin-users/AdminUsersScreen.tsx) (#1081). Creating a dealership opens its first-user form straight away. Application dates use South African time. The advertising selector requests only brief records.

The old dealer management screen and its dealer cards were removed in #1081. The `/dealers` address now opens Accounts for administrators and sends anyone else to Home. Regional managers never reach it: the app layout gives them their own workspace (#1048).

### Adding a dealership (#1049)

**New dealer** is the main action on the Dealer management screen, for administrators only. The existing New Dealership form and then the first user's form open over the directory. Cancelling leaves the directory as it was. Once the dealership is created, the directory shows that dealership on its own, asked for by its ID because it may be pages away in the list, and reads it again when the first user's form opens and when it closes. **Show all dealerships** returns to the full list. The first user's form starts blank every time it opens, so a draft for one dealership never reaches another, and it can't be closed while it is being saved. The older Management tools page no longer creates dealerships, and adding one never reads its full account list.

## Regional invitations and account settings

[Accounts](../../mobile/src/features/admin-users/AdminUsersScreen.tsx) (#1081) opens a dealer network with group offices, branch users and external reporting readers, grouped by dealership; each dealer opens one [person page](../../mobile/src/features/admin-users/PersonPage.tsx) with every action on them. Admins and platform users have their own tab, with the signed-in admin's own password and sign-in factors. Applications and Performance are the third and fourth tabs (#1290); Find a person stays a button on the dealer network tab. The admin home shortcut opens the same controls. The editor separates day-to-day permissions and read-only reporting, previews matching branches and protects suspension. Dealers with reporting access open the [reporting overview](../../mobile/src/redesign/regional/RegionalOverview.tsx) from Profile (`/regional`), with dealer navigation; its dealerships, team and results are on that one page (#972). The dealer and admin views share the [report request and cancellation logic](../../mobile/src/features/dealers/useRegionalPerformance.ts). Find any user searches across the network, including accounts without a current home; since #1612 those open too, and their page offers Move to another dealership and the sign-in actions. The person page's move dialog says what is switched off and what stays behind. Edit details no longer shows the company name and address, which changed only a copy on the person: it points to the dealership's own details. Public support and privacy pages remain accessible.

[Users and permissions](../../mobile/src/features/admin-users/AdminUsersScreen.tsx) opens a dealer network with group offices, branch users and external reporting readers. Platform admins retain their own tab. The admin home shortcut opens the same controls. The editor separates day-to-day permissions and read-only reporting, previews matching branches and protects suspension. Dealers with reporting access open the [regional page](../../mobile/src/redesign/regional/RegionalOverview.tsx) from Profile, beside the dealer menu. Find any user searches across the network, including accounts without a current home. Public support and privacy pages remain accessible.

A regional manager's sign-in mounts [its own workspace](../../mobile/src/redesign/regional/RegionalWorkspace.tsx) on app routes. Assignment choices use a paginated list, load only the selected section and cancel searches on navigation. Save uses the shared authentication dialog.

## Regional network performance

The administrator's [performance screen](../../mobile/src/features/admin-dealers/RegionalAnalytics.tsx) loads only while the Accounts Performance tab is open (#1290). It cancels a pending fetch on blur or period change, clears previous data and displays current and previous valuation totals with explicit decisions and unanswered outcomes. The directory and account security views remain available independently.

## Recon photos in vehicle details (#609)

[Vehicle detail](../../mobile/src/features/vehicle/hooks/useVehicleData.ts) and the [admin record reader](../../mobile/src/features/admin-dashboard/hooks/adminVehicleRequests.ts) request recon links explicitly. [The URI helper](../../mobile/src/utils/vehicle-detail.ts) resolves the current car’s signed paths against the API origin before rendering the line or opening its gallery. It supports both single and multiple photos and preserves inline images from older servers. The form for editing and re-submitting continues to read originals separately.

## Keyboard focus ring (#1003)

One rule in [`public/index.html`](../../mobile/public/index.html) (`web-polish`) draws the ring for every web screen:
white, 2 px, with a 2 px black edge inside it, so it shows on dark, light and mint. It appears for the keyboard only,
except in text fields, where the browser also shows it after a click.

- The ring is drawn inside the item, never outside it, so the next item or a scrolling panel cannot hide part of it.
- `::after` draws it above the item's own photo or gradient. Text fields have no `::after` and use the outline.
- An item without its own corner radius gets 8 px.
- A text link or a row with no side padding spreads `FOCUS_ROOM` ([`redesign/ui.tsx`](../../mobile/src/redesign/ui.tsx)); its ring stands 6 px clear of the words.
- A link inside a sentence is a `TextLink` with `inline`: it stays on one line and its ring is the height of that line, so it is whole and clear of the line above.
- Tab or an arrow key to a chip or tab that its sideways strip cuts off moves the strip until all of it shows. One handler in [`WebTooltips.tsx`](../../mobile/src/components/feedback/WebTooltips.tsx) does it for every strip on the web. A tap or click never moves one.
- A price field carries the ring on its frame, so the R is inside it ([`redesign/fonts.ts`](../../mobile/src/redesign/fonts.ts)).
- A dialog title that takes focus for screen readers shows no ring.

Do not add a separate outline to a component; this rule wins.

## Car names (#1020)

[carName.ts](../../mobile/src/utils/carName.ts) builds every car name, with the same rules as the server's [car_name.py](../../backend/core/car_name.py); both are tested on the cases in [car_names.json](../../backend/tests_docstore/fixtures/car_names.json). A catalogue model can list several generations or models ("GOLF 4 / 5 / 6/ 7/ 8"). The name says only the car's own model: "GOLF VII 1.4 TSI", "3 SERIES 320i (E90)". When the derivative names none of them, the list stays whole. `modelName` gives the model on its own, for headings and "Model" rows. It picks one model from a list only when the derivative says that model's whole name ("Z4 M40i" is "Z4"; "A3 35 TFSI" doesn't say whether it is the Sportback or the sedan, so the list stays). A generation on its own is never the model: "7 1.4 TSI" under that Golf list is "GOLF 7 1.4 TSI". `modelLabel` is unchanged and is what the listing searches use.

## Cover confirmation when a vehicle is edited (#873, #1117)

Sending an edited vehicle that has active covers opens [a second sheet](../../mobile/src/redesign/submit/ConfirmEditCovers.tsx)
with the active count and **Change and cancel covers**. Dismissing it keeps the covers and the form. A changed count or
price prompts again. The history and Give cover views label these covers cancelled. Give cover retains the old amount in
history and starts a fresh price entry. The condition editors that asked the same question left the app with #1499.

## Recon photos while loading a car (#1029)

[usePhotosAndRecon](../../mobile/src/features/submit/hooks/usePhotosAndRecon.tsx) starts a recon photo's upload when the dealer adds it. [useSubmitDrafts](../../mobile/src/features/submit/hooks/useSubmitDrafts.tsx) does the same when a draft or a re-submission opens. [useSubmitAction](../../mobile/src/features/submit/hooks/useSubmitAction.tsx) names each uploaded photo on its own line and keeps the order. The Submit for cover button stays on "Submitting…" while uploads are still arriving. [Media architecture](media-architecture.md) gives the waiting rule and the measurements.

## Admin Operations navigation (#1043)

The header reflects the highest severity across affected dealer workflows. A detail response omits workflow rows, so the header switches to a neutral service-only reading. A fresh Overview needs at least one assessed workflow before it can show a healthy result. If a client sample is unavailable, the console still shows the server checks. The original investigation stays visible independently of this status.

[Operations](../../mobile/app/operations.tsx) and [Backups](../../mobile/app/backups.tsx) require a focused administrator and a [supported screen](../../mobile/src/features/admin-shell/nocLayout.ts). Phone browsers, installed phone PWAs and native phones return to Home before either monitoring host mounts. The web check uses phone identifiers and a screen short edge of at least 600 CSS pixels for supported displays. Native uses the window's shorter edge in logical units. The sidebar hides both destinations on phones. Operations contains the Operations, Security and Billing NOCs and Running costs. The ordinary Billing view is separate. This presentation rule leaves API authorisation unchanged.

The Operations console is keyed to the user. Leaving the route releases the polling hooks and local diagnostics. Backgrounded apps and hidden browser tabs defer recurring reads. The data hook requests only the active snapshot extension and supplementary history for the visible panel. Failed refreshes preserve the last known reading with a stale warning.

Overview selects a workflow. Its investigation links carry the original measurement and server into endpoint, topology, deployment and runbook views. On narrow displays, selecting a row reveals the inspector below the list. Topology offers Map, Traffic and a searchable service catalogue. Its optional Cloudflare read begins only when the Worker panel is opened. This admin route uses the existing deferred web entry point and leaves dealer navigation unchanged.

## Regional reporting in the dealer design (#972)

[RegionalOverview](../../mobile/src/redesign/regional/RegionalOverview.tsx) is one read-only page in the look of Home. From the top: six totals with the figure for the period before, every dealership with its own results, the chosen dealership's outcomes and team, and three short lists (no valuations, outcomes missing, best conversion). On a computer the busiest dealership is chosen first and its details stand beside the table; on the phone a dealership opens in a dialog over the list. Two people see the page:

| Person | Frame | Address |
| --- | --- | --- |
| A dealer with regional reporting | The dealer menu stays beside it (under More on the phone) | `/regional`, opened from Profile |
| A regional manager | [RegionalWorkspace](../../mobile/src/redesign/regional/RegionalWorkspace.tsx), a menu with Overview, Profile, Help & support and Sign out. The dealership and car open in it are in the address (`/?dealership=<id>&cars=1&car=<id>`, #1536), with `days=60` or `days=90` when the period isn't the usual 30, so a refresh lists the same cars | Any app address |

Anyone else who opens `/regional` is sent to Home. The period, search, province, order and chosen dealership live in the page, which stays mounted behind a dealership and behind Security, so they are kept.

[useRegional](../../mobile/src/redesign/regional/useRegional.ts) makes three kinds of read: the dealership directory (100 at a time until it ends; a dealer group holds at most 200), one performance report for the period, and the team of the dealership on show. Search, province and every column heading therefore work on the complete list, without another request. Reads run again when the page is shown, a newer one cancels the older one, what is on screen stays until the answer arrives, and a failed read clears it in case access was taken away.

The dealer app has one dark look today, so these screens are dark only. Day colours come with the dealer app's own light theme.

## A dealership's cars for a regional manager (#1054)

[RegionalCars](../../mobile/src/redesign/regional/RegionalCars.tsx) opens from **View the cars** in the chosen dealership on the regional Overview. It lists the cars loaded in the Overview's period, newest first, with a choice of outcome. On a computer the chosen car stands beside the list; on the phone it opens in a dialog. The car shows its photos, trade and retail value, outcome, covers, vehicle details, condition and reconditioning. Nothing on the page changes a car.

The Overview stays mounted but hidden behind the cars, so its search, order and period are kept when the manager goes back. A dealer with regional reporting has no button and the server refuses the reads. `useCars` in [useRegional](../../mobile/src/redesign/regional/useRegional.ts) reads 50 cars at a time and asks for the next page at the end of the list; a car that moves between pages while more are loaded is shown once. `useCar` reads one car when it is chosen.

The page, panel and text styles that both regional screens use are in [parts](../../mobile/src/redesign/regional/parts.tsx). The condition rows come from the same function as the Give cover page ([`conditionRows`](../../mobile/src/redesign/give/DetailSections.tsx)).
## Incoming traffic on the service map (#1050)

[WallBoard](../../mobile/src/features/operations/wall/WallBoard.tsx) uses the attached five-minute reading for incoming line style and count. Only a positive request count produces a solid connection. Paused, stale and manual views suppress moving dots. The inspector shows [source details](../../mobile/src/features/operations/wall/InboundDetails.tsx) without a fetch. [FlowBoard](../../mobile/src/features/operations/views/FlowBoard.tsx) keeps each source selectable on narrow screens. [Native API calls](../../mobile/src/api.ts) label iOS and Android when preparing a first-party dispatch. This label has no effect on session generation or dealership scope. [NocWall](../../mobile/src/features/operations/NocWall.tsx) reuses its display input across parent renders until a reading or control changes. The display still checks freshness on its own clock. The webhook inspector includes rejected traffic in volume and excludes unverified refusals from the health calculation.

## The car's own province (#1558)

Province on Submit's vehicle step ([StepVehicle.tsx](../../mobile/src/redesign/submit/StepVehicle.tsx)) is a dropdown of the nine provinces. It was read-only text. The dealership's province shows until the dealer picks another, and a group manager gets the province of the dealership the car is for (`provinceFor`). The app sends only a province the dealer picked, otherwise `null`. Drafts, the unfinished form and Edit and re-submit keep the choice, Reset clears it, and Review shows it. The dropdown is the shared `Select`: the browser's own list on the web and the wheel in the phone app.

During a release the app can go live shortly before the server. An older server ignores the field, so a car sent in that gap gets its dealership's province. The dealer can correct it with Edit and re-submit.

## Days in the live feed (#1063)

[FeedDays](../../mobile/src/redesign/submit/Frame.tsx) draws the choice above “What happens next”: on Review and submit on a computer, and on the Recon step on a phone. It shows the date the car leaves the feed. Drafts, the unfinished form and Edit and re-submit keep the number. [carStatus.ts](../../mobile/src/redesign/carStatus.ts) holds the 1 to 30 check. Every other screen already shows the server's `feed_until`.

The choice appears only when the server reports `features.feed_days` ([features.ts](../../mobile/src/utils/features.ts)). Without it, the text says 14 days and no number is sent, whatever a draft holds. A failed check keeps the last answer. Before a number other than 14 is sent, Submit asks the server once more. If the server can't confirm it, nothing is sent and the dealer is asked to check the days. The usual 14 adds no request.
## Security monitoring surface (#1053)

The Operations header groups the Operations, Security and Billing NOC buttons. They move to a separate row on narrower screens. The selected wall is separate from the current tab, so closing it restores that tab and its polling scope. The Security NOC shortcut follows the same availability flag as the Security tab and launches its own local DOM surface. The authenticated React Native host owns polling and the guarded finding handover. React renders escaped, masked evidence on the same screen for mobile and web. The live wall and historical snapshot use separate readers. Switching back fetches fresh data. A time range control, keyboard navigation and account or case filters operate on the frozen dataset without further requests. Narrow layouts put the selected event before the scrollable activity log.

See the [Security NOC implementation and activation guide](../modules/security-noc.md). Hosted verification remains open under #1057.

## Billing monitoring surface (#1066)

Operations loads BillingHost on demand and suspends its parent poll. The authenticated host delivers a user-scoped aggregate or a deliberately requested register to BillingSurface. On phones the six panels stack. Web users can make the wall full screen and export a filtered register. The disabled view has no automatic refresh or sample records. See the [Billing NOC reference](../modules/billing-noc.md) for the detailed contract.

## Title holders beside owners (#1087)

The ownership timeline carries `role` (`owner` or `title_holder`) on each row. The VIN report view labels rows "Current title holder" or "Previous title holder" beside the owners, newest first. The owner timeline modal marks title holders and counts owners only. A report that is not populated but lists title holders shows them with its status note, and only title holders: never an owner row, count or date. The admin reports card opens them from "View title holders".

## Sharing a car (#1092, #1109)

The vehicle page has a Share button while the car is open for covers: in the desktop header beside the Trust Report button, and in the phone header. The phone header has no Deal log: managers open it on the desktop car page (owner, 15 December 2026, #1107). The Share button opens [ShareCar](../../mobile/src/redesign/vehicle/ShareCar.tsx), which makes the link on the first action and offers WhatsApp, Email and Copy link. When the browser refuses WhatsApp's tab, the sheet shows the link and asks for a second tap (#1499). Its wording is "valuation details", never "Trust Report".

The link opens [app/share.tsx](../../mobile/app/share.tsx), a public route (`PUBLIC_ROUTES`) that reads the token from the address after `#` and renders [SharedValuation](../../mobile/src/redesign/share/SharedValuation.tsx). The page reads the existing public projection. Its six possible photo slots, condition, service history, recon, mileage, identity without the plate, values, recall data and report status all come from this one response. The summary uses the same condition and service labels and recon calculation as Give cover. Missing estimates show a dash. Only shared details use the expandable [section layout](../../mobile/src/redesign/give/DetailSections.tsx). On phones the sender and contact buttons follow the gallery and the expiry and Give cover action stay visible in the bottom bar. On desktop the sender, action and introduction occupy the right column.

### Recipient flow and media (#1109)

Reviewed against [main b6e744c4](https://github.com/seantunley/tradeapp/tree/b6e744c4a622c511203385ba8653fae29fdded99) plus this change on 15 December 2026. This describes source behaviour only.

```mermaid
flowchart TD
  A[Dealer chooses WhatsApp] --> B[Create or reuse share link]
  B --> C[Recipient opens link]
  C --> D{Share valid?}
  D -->|Yes| E[Show car and dealer]
  D -->|No| F[Expired or retry screen]
  E --> G[Watch introduction]
  G -->|Close| E
  E --> H[Give cover through dealer sign-in]
  E --> I[Recheck on focus and every visible minute]
  I -->|Expired or unavailable| F
```

The [WhatsApp invitation](../../mobile/src/redesign/share/invitation.ts) names the car once, omits missing mileage, province and signature fields, and includes the private link once. Only dealer-selected sharing opens the external composer. A recipient can forward a message, and its plain text survives link expiry. Keep VIN, registration, contact numbers, prices and owner data out of the invitation. The WhatsApp and email texts state the link's end from the `expires_at` the server returns with it, in SAST (24 hours, or sooner when the car leaves the feed first), never a typed-in length; an unreadable time says only "Private link". Copy link copies the bare link.

[SharedGallery](../../mobile/src/redesign/share/SharedGallery.tsx) requests the first supplied photo first. Once it loads or fails, the remaining visible previews use the existing checked photo URLs. This can load up to five additional display copies on a phone or two on desktop, with no new derivative store. A failed hero offers retry. The expanded viewer is a portal and is removed during a focus check. The watermark and away screen cover that layer too.

[IntroVideo](../../mobile/src/redesign/share/IntroVideo.tsx) uses a small public poster. Only a tap creates the browser player for the same-origin [MP4](../../mobile/public/media/tradeapp-intro.4c71da0f.mp4) and [English captions](../../mobile/public/media/tradeapp-intro.01b54476.vtt). The public demo has no share token. Each media file's name carries the first eight hex characters of its SHA-256, and Cloudflare serves `/media/` names of that shape with `public, max-age=31536000, immutable`, so a replaced video must get a new name (a PWA test checks every file). These static files are outside service-worker precaching. No supplier, database or application API calls are needed for playback. A player error offers retry without refetching the car. Closing or losing the valid view removes the player. Rollback restores the earlier frontend together with its static assets. No migration, new environment variable or backend deployment is needed.

While open, the page asks `GET /api/share/status` every minute when visible, and ends by itself at the link's end. When the page comes back into view it takes the details out of the page (not an overlay, so nothing hidden can be reached by keyboard or screen reader) and shows "Checking the link is still live…" until a check passes, including a check that was already on its way. The page fails closed: an ended link (410) clears the car and shows "This link has expired" for good; a check that can't be answered (offline, a server error, or no answer within 10 seconds) also clears the car and offers Try again, which shows it again only after a full read succeeds. Only one check runs at a time, and the link's end wins over a pending retry.

Give cover opens `/cover/<id>` when signed in. Signed out, a sheet offers Sign in and Request dealer access. Sign in goes to `/cover/<id>`, which the root layout remembers ([returnTo](../../mobile/src/navigation/returnTo.ts)); the sign-in screen says "Sign in to give cover", and signing in lands on the car. The page's web guards switch off while another page is on top of it.
## Saving a valuation in progress (#1385)

The dealer wizard [checkpoints](../../mobile/src/features/submit/hooks/useAutoDraft.ts) a changed form after 1.5 seconds of inactivity, on step changes and when the app changes foreground state. The blank form and edits of submitted cars are excluded. Each form has one [writer](../../mobile/src/features/submit/draftCheckpoint.ts) bound to its person and dealership. A renewed sign-in of the same person carries on. Signing out, a new sign-in and a switch of dealership end it, and Save draft then says why nothing was saved (#1499). Save draft waits for earlier requests, uses their acknowledged ID and revision, and leaves a further edit on screen. Reset discards the automatic copy of a new vehicle. Resetting a resumed form leaves its saved draft available.

After an interruption, open Get cover → Saved drafts → Resume. The time shown by the wizard reflects the most recent acknowledged save. An offline or unacknowledged change can be lost on reload. Keep the form open until it saves. Reconnecting on web retries unsaved changes. Nothing is written to browser or device storage. The existing same-user recovery after an app-initiated sign-out retains its in-memory copy, with the draft's key, its save number and the saves that got no answer. So the form goes on with the same draft, also when nothing was saved before the sign-out, and a car sent before it is known again (#1499). A save whose answer was lost no longer blocks the next one: each save carries a [number](../../mobile/src/utils/saveRun.ts) and the server knows the form's own (#1499). A resumed draft restores the wizard step, registration, scanned details, manual entry and unseen flags. Opening at a later step leaves the saved revision untouched until the dealer navigates or edits. Choose the dealership again as before. Older and newer pages are available when more than 200 drafts exist.

## One form for each vehicle (#1499)

A disc read from Get cover or Home, New valuation and Enter manually open Submit at an address of their own (`newCar` in [nav.ts](../../mobile/src/redesign/nav.ts)). The form starts empty, on the phone, on the computer and in the installed web app. Reset, Save draft and a finished submission clear one list of fields (`resetAll` in [useSubmitFields](../../mobile/src/features/submit/hooks/useSubmitFields.tsx)), so nothing of the last car stays, its plate included. An opened draft sets every one of them. The vehicle left unfinished goes to its own draft. If that can't be saved yet, [finishDraft](../../mobile/src/features/submit/finishDraft.ts) says so and tries again when the connection returns or the app comes to the front, and more slowly in between. Until then its changes are only in this app's memory. The Submit tab opened by itself keeps one form: a saved draft asked for there saves the vehicle already in that form first, before it is read ([useAutoDraft](../../mobile/src/features/submit/hooks/useAutoDraft.ts)).

Submit is a dealer's screen. Anyone else who opens its address goes Home, because the server takes a vehicle from a dealer only. The older form that an admin could still open, and the Re-submit button on an admin's expired vehicle, left the app with #1499.

Re-scan inside a form comes back to that form. A disc from another car replaces the registration, VIN, make and colour. The model, derivative, years, fuel, gearbox and body type are emptied, and the dealer is asked to check the mileage, photos and condition.

Each vehicle is submitted with one key, also when its draft is opened again. If the server answers that the key belongs to another car, the app sends the vehicle again under the next number of the same key, `<key>.2` up to `<key>.5`, without asking. A repeat of the same car gets the first answer, also when it was sent before its first draft was saved, its answer was lost and the app was closed: the server ties both keys to one draft. A vehicle typed in again from nothing is a new vehicle.

A recon line with photos or a chosen area but no category or amount is named on Continue. A line with nothing in it is still left out.

## Screens that can't be fetched (#1499)

On the web every screen is a file of its own. When one can't be fetched, [ScreenUnavailable](../../mobile/src/components/feedback/ScreenUnavailable.tsx) shows "No connection" in place of that screen only, and the rest of the app stays open behind it with any unfinished vehicle. It fetches the file again on Try again, when the screen is opened again and when the connection returns. When the site answers but the file is gone, a newer web version is out. The page then reloads by itself, unless [unsavedWork](../../mobile/src/utils/unsavedWork.ts) reports something only this page holds. In that case the dealer gets "TradeApp has been updated" with a Reload button.

It is set as `unstable_screenErrorBoundary` on the root Stack and reads the route through `expo-router/build/Route`. Both can change in an expo-router upgrade, and [screenOffline](../../mobile/__tests__/screenOffline.test.tsx) fails if they do. The root [ErrorBoundary](../../mobile/src/components/feedback/ErrorBoundary.tsx) still handles a real crash.

Three seconds after the Submit form opens, the nine main dealer screens are fetched one after another, on the web only. Data saver, a 2G connection and being offline skip it. These are static files that the browser keeps, so it adds no API call. The idle fetch after launch (#1444) covers every dealer page, but stops for good at its first failure; this one asks for the main pages again. A page that is already here costs nothing.

## Deleting a saved draft (#1098)

[SavedDrafts.tsx](../../mobile/src/redesign/getcover/SavedDrafts.tsx) gives each draft a Delete button: beside the row on phones (the row still resumes it) and next to Resume in the desktop table. Delete asks "Delete draft?" first; Cancel changes nothing. A confirmed delete calls the existing `DELETE /api/drafts/{id}`, which moves the draft and its photos to the trash, then reads the list again. A second tap while the question is open is ignored. A yes given after a sign-out or account switch sends nothing. A failed delete shows the error and reloads, since the draft may already be gone. It adds one request per confirmed delete and no polling.

## My Valuations opens on In Progress (#1093)

[My Valuations](../../mobile/src/redesign/submissions/SubmissionsRedesign.tsx) starts on the cars in progress (`DEFAULT_FILTER` in [board.ts](../../mobile/src/redesign/submissions/board.ts)), on desktop and phone. A car with Deal done or No deal recorded needs nothing more there. A dropdown holds the three choices with their counts: In progress, Deal done and No deal (#1606). It is the browser's own select ([SelectBox](../../mobile/src/redesign/give/SelectBox.tsx)); a phone app build shows the same words on its wheel, never the keys it filters by. The choice is not kept: each visit opens on In progress. Turning off Check valuation returns to it too. The first read asks the server for `outcome=progress`, so decided cars are not sent until a dealer picks them, and the counts still cover every choice. The list leaves out archived cars, so Deal done and No deal hold the recent ones. Valuation History holds every finished car (#1536). [List tests](../../mobile/__tests__/dealerVehicleLists.test.tsx) check the default and each choice.

## Dealer application (#968)

The public [six-step onboarding flow](../modules/dealer-onboarding.md) uses the complete desktop width and a compact mobile header. It creates a draft only after Start. Five seconds of inactivity coalesce edits into one save. Step changes and Save and exit flush pending edits immediately. After a stale revision, automatic writes stop and Reload replaces local changes with the server copy. The normal retry control remains available for transient save failures. Review edits return directly to Review.

The Supporting documents step ([DocumentsStep](../../mobile/src/redesign/onboarding/DocumentsStep.tsx), #728) uploads each file on its own as a Blob with the draft capability in a header. Phones can choose a file or take a photo; images are shrunk to 2400 px JPEG on the device first. Navigation and Submit wait while a file uploads. Without server storage the step shows the preparation checklist only. In the cockpit, an application's review lists its documents with Open, and a dealership's Verification documents dialog lists what is on file with Open and Remove ([VerificationDocuments](../../mobile/src/features/admin-users/VerificationDocuments.tsx)). `openAuthedPdf` takes a MIME type so images open the same way.

## Admin Submissions queue and car page (#1126)

The queue ([SubmissionsQueue](../../mobile/src/features/admin-dashboard/sections/SubmissionsQueue.tsx), from the approved mockup `docs/design/admin-submissions-mockups/queue-1440x900.webp`) fills the page in the cockpit look: a header with Export CSV, tabs by the car's state with the server's counts (In the live feed, No outcome yet, Deal done, No deal, Archived, Needs attention), a search over reference, VIN, registration, car and dealer, and a table (car, reference and date loaded, dealer, live feed until, covers and the highest, TransUnion trade, outcome). The wording is in [queue.ts](../../mobile/src/features/admin-dashboard/queue.ts); nothing waits for a price (#331). A tab reads `GET /api/admin/submissions?state=…` 40 rows at a time; a search reads that tab whole, without photos (#1459). The search, the phone list and the tablet grid draw each photo with [QueuePhoto](../../mobile/src/features/admin-shell/QueuePhoto.tsx): a row asks for its photo once it is on screen, up to 12 rows to a request. It keeps the last 200 in memory and drops them when the sign-in changes. An imported car's https photo link is drawn too, which Give Cover never does. The admin Home badge for cars to cover asks for ids only. Export CSV takes the tab on screen without photos. The mockup's dealership and date filters are not built. Every other cockpit view reads only `GET /api/admin/submissions/counts`, never rows or photos: the Overview's "Needs your attention" rows (cars without a TransUnion value, valuations to check, out of the feed without an outcome, from `attention_reasons` and `state_counts`, each opening its tab; a car without a value points to the car page's one action, Look up again, #1614) and the sidebar's Submissions badge (cars that need attention). The TransUnion column and the CSV show `tu_trade_current`, the value that stands now, not the stored figure a newer no-price answer superseded. When the server says `counts_truncated` (more than 4,000 cars), the Overview never shows the all-clear and says the counts cover the newest 4,000 cars, the queue says the same beside its counts and search and in an empty tab or search, and Export CSV says so when it saves; a server without `tu_trade_current` gets the app's own `latestNoPrice` rule on the answer fields it already sends; a response without `attention_reasons` shows the cars that need attention as one row rather than as zero. The old split list, cockpit home, top bar and their style sheets (`features/admin-dashboard/styles.part1-6.ts`) are gone; the TransUnion flat-file uploader keeps its own button style. Tests: adminSubmissionsQueue, adminWorkspace.

Opening a car from Admin Submissions replaces the old stack of detail sections with one page, built from the [car page parts](../../mobile/src/features/admin-dashboard/sections/car/CarPage.tsx). A header (car, badges, facts, Earlier valuations, Open Trust Report, Delete, and the dealer line with Call, WhatsApp and Go to Accounts, which opens the Accounts screen, not this dealer) sits over seven tabs: Summary, Vehicle, Photos, Reports, Covers, Documents and History. A sticky values panel on the right (above the tabs on narrow widths) shows the TransUnion values, the valuation, My Offer and the market guide, each under its true source. The market guide never fills the TransUnion card. Earlier valuations open as a card on the page, and closing it keeps the car open; the compare card no longer opens on its own. The page shows nothing about purchase price, buy-in or profit. All times are SAST.

The page makes one read on opening. The Documents tab reads `/api/admin/submissions/{id}/records` and the History tab reads `/api/admin/audit?collection=submissions&entity_id={id}` only when opened, once per car, with no polling. Photos reads panel photos the same way, and shows that read's loading and failure (with a retry) on their own, whatever the other tiles; the tab's count follows the panel photos once read.

**Review round (PR 1136).** The TransUnion card shows what dealers see, by their own rule ([tuAnswer.tuFigures](../../mobile/src/features/vehicle/tuAnswer.ts) on the server's `value_estimate`): a price that a newer no-price answer superseded appears only as a labelled earlier figure, and the estimate dealers see instead is shown as one. The market guide card says whether dealers see its figures. The card's Lookups list is read on its first press or when Documents opens, one read for both. Look up again asks first, then calls the dealer's guarded lookup (`POST /api/kredo/tu-values` with the car's id: a claim on the car so two clicks never both pay, the same answer reused for 10 minutes, the hourly cap, no billing charge); it changes TransUnion's figures, never the valuation, and the card, lookups and history read again. The lookup's answer carries the estimate dealers see (`value_estimate`, set or null, worked out by the server with that answer), and the page takes it with the TransUnion figures, so the car is not read again (that read can start the market guide's own supplier fetch). A lookup reads "No car found" only for TransUnion's confirmed MSG039 and "No trade or retail value" for a car it answered for without one (`no_price`). The M&M codes are compared padded to eight digits, as the server sends them (#1120), so a catalogue code stored without its leading zero matches; placeholders (`FREETEXT`, `0`, `[]`) are no code. Covers are kept per car as loading, failed (with a retry) or ready, never shown as none while loading or after a failure, and count the whole book from the server's `counts`, with a note when the list stops at 100. A car that takes no covers now (`can_place_cover` false) shows Closed rather than days left in the feed. Body panels show the recon amount entered on the panel (`recon_zar`; the server mirrors it as a recon line, so totals use the lines only) and a paint reading only where an older record has one.

Pure logic (values, outcome wording, cover status, report rows) is in [model.ts](../../mobile/src/features/admin-dashboard/sections/car/model.ts) and covered by [adminCarPage.test.ts](../../mobile/__tests__/adminCarPage.test.ts) and [adminCarPageRender.test.tsx](../../mobile/__tests__/adminCarPageRender.test.tsx).

## Focus ring on framed fields (#1132)

The keyboard focus ring (a white ring with a black edge) is set once for every screen in `mobile/public/index.html`. A text input that draws its own border carries the ring itself. Many fields are a bordered frame with a bare input inside, plus an icon, an eye button or an "R". For those, a focus listener installed once from the root layout (`src/utils/focusFrame.ts`) tags the frame `data-input-frame`: the input's direct parent, when the input has no border, the parent has one, and the parent is about the input's height. The same module adds a small style tag (`FRAME_CSS`, as `redesign/fonts.ts` adds its page styles; the policy allows inline styles) that rings the frame and not the input, so no second box shows inside it. The rule is not in index.html, whose loading page is kept under 10 KB (`pwa.test.tsx`), and no field can take focus before the app has loaded. This replaces the price-field-only rule from #940 (`data-money-field`). The page's security policy allows no inline script, so the listener lives in the app bundle. Speed and cost: one listener and a style read on each focus; no network.

## Cockpit secrets register (#1163)

System contains "Secrets register" ([nav.ts](../../mobile/src/features/admin-shell/nav.ts), cockpit view `secrets`), rendered by [SecretsRegisterScreen](../../mobile/src/features/admin-secrets/SecretsRegisterScreen.tsx). The screen uses the shared cockpit blocks (`AdminPage`, `PageHeader`, `Card`, `Table`) and fills the page width: four count tiles, filter chips with a search box, then one table card per group.

A row opens [EntrySheet](../../mobile/src/features/admin-secrets/EntrySheet.tsx), the right-hand panel used by Notifications. It shows where the value lives, the settings that carry it with "Set on this server" or "Not set on this server", and how to change it, above four inputs: owner, value last changed, where the backup copy is kept, and notes. There is no input for a value, and a dashed note says never to type one. The server's refusal of value-like text shows in the panel. "Add an account" opens the same panel for an outside account, which can later be removed.

One read when the screen opens; each save is one request and returns the whole register, so nothing is read again. Filtering and search run on the device.

A draft in the panel belongs to the register as it was when the panel opened: every save sends that revision, kept in a ref that a refreshed list never moves. After a 409 the screen reads the register again and the panel stops saving: Save and Remove are replaced by Close, and the message says nothing was saved and to open the entry again. The panel still holds the admin's older fields, so letting it retry would send them over the other admin's change. Reopening starts a new draft from the current entry and revision. If the re-read fails, the panel says so and the list shows a "may be out of date" note with "Read it again". The date field accepts only a real day, and an added account goes to the server with its details in a single request. Checked at 1440x900 and 1024x768 in Night (the cockpit is wide web only).

## Admin backup console · #1168

The `/backups` route uses a separate lazy-loaded DOM screen. Route focus and current administrator identity control the host lifetime. A slim heartbeat drives overview refresh. Cursor pages load when the operator selects filters. The web host supports an audited CSV download. Native users can inspect events without passing a provider credential into the view.

[Backup NOC implementation and activation](../modules/backup-noc.md) covers this change against the #1164 base. This is source evidence for the development PR only.

## Desktop administration (#1193)

Scope checked against main `50be7158` and the #1193 changes on 16 December 2026. This section covers source and synthetic desktop renders. It makes no claim about the deployed version.

[AdminShell](../../mobile/src/features/admin-shell/AdminShell.tsx) owns routing, the remembered rail and the existing open-findings refresh. [Navigation](../../mobile/src/features/admin-shell/nav.ts) groups the cockpit into Workspace, Configuration, System and Labs. Labs marks Dealer rating and Advertising as Beta in both the expanded menu and the collapsed accessible label. These labels confer no access. Rewards still follows the feature response. Operations, the NOC overview and the Backup NOC are their own routes, drawn inside the same menu and header by [CockpitFrame](../../mobile/src/features/admin-shell/CockpitFrame.tsx) (#1536). The frame steps aside under 1024 px, while a wall board is open and in full screen, without starting the page again. [AdminDialog](../../mobile/src/features/admin-shell/AdminDialog.tsx) is the one pop-up of the cockpit, and [dates.ts](../../mobile/src/features/admin-shell/dates.ts) its one date style. The breadcrumb uses the group and active page from the same navigation entries. A disabled Rewards link falls back to Overview before the dashboard selects its data reads.

[AdminText](../../mobile/src/features/admin-shell/AdminText.tsx) gives desktop text a default font before applying each component’s own styles. The bar registers the local font while mounted. There is no descendant font override. The car header and vehicle identifiers use the monospaced token. Price figures use the numeric token with tabular digits.

[Overview](../../mobile/src/features/admin-overview/Overview.tsx) shows what needs attention from the queue counts (#1126; see Admin Submissions queue and car page): one row per reason with Review, which clears the search and opens that tab. A failed counts read has a retry, and a clear read says every car has a value and an outcome. Voucher status is separate when Rewards is enabled. One line names the TransUnion guide in use, when it was first used and when a newer one was last looked for (#1593); it comes with the counts, so it costs no extra request. The admin's phone home names the guide in use under its TransUnion tile, from the counts it already reads. Refresh repeats the counts and month reads and the enabled voucher read. There is no extra polling or billing query.

[Activity](../../mobile/src/features/admin-overview/Activity.tsx) uses the SAST start instant from [home-mtd](../../backend/routes/stats.py). The “Cover offers” count and “Value of cover offers” aggregate cover offers, so multiple offers on one vehicle contribute independently. The report chart uses the first three report types in server order and groups the remainder by count. Missing or failed month responses show unavailable figures. The CSV action still exports submissions through the existing handler.

[Dealer rating](../../mobile/src/features/admin-rating/AdminRatingScreen.tsx) reads the existing admin-only rating endpoint. Tier filters and sorting use the returned rows locally. Coverage dates and the partial-result warning stay beside the table even with the formula collapsed. No scores are written or exposed to dealerships. See the [desktop gallery](../design/admin-1193/README.md) and [placement workflow](advertising-architecture.md).

### Cockpit forms and lists that keep their place (#1499)

The cockpit draws itself again whenever its badge is read, about once a minute. [Edit dealership details](../../mobile/src/components/EditDealershipDetailsModal.tsx) and a person's [Photos](../../mobile/src/components/DealerPhotosModal.tsx) go by the record's id, so what an administrator typed or picked stays until another record is opened. Emptying VAT number, registration number or an accounts contact box clears it.

On a car page each action's answer is added to the car as it is at that moment, and only while that car is open ([useAdminDashboardData](../../mobile/src/features/admin-dashboard/hooks/useAdminDashboardData.tsx)), so two that overlap both stay. Look up again also reads the queue once, for its "needs attention" count.

[Make catalogue](../../mobile/src/components/AdminCatalogueScreen.tsx) saves only what was switched, one save after another. **Hide these** and **Offer these** change exactly what the list shows and ask first, with the names. [Partner API](../../mobile/src/components/AdminPartnerApiScreen.tsx) has Edit and Switch on again (which shows the partner's new key once), refuses a rate that isn't whole rands above 0, and names the month its figures are for. These screens and Advertising open only in the web cockpit, except Partner API, which a phone opens too.

## Web startup through the bound origin (#1196)

The gateway supplies only public headers to the [web origin](../../infrastructure/cloudflare/web/origin.mjs). It now passes the browser's validators through to the asset binding and retains the security headers on a conditional 304. The [installed client](../../mobile/public/sw.js) returns successful HTML and bundle responses while local storage writes finish. A full cache therefore no longer turns a working online navigation into an offline fallback. See the [PWA contract](pwa-architecture.md) for upgrade and bypass behaviour.

## Desktop admin badge refresh (#1199)

[CockpitMenu](../../mobile/src/features/admin-shell/CockpitMenu.tsx) scopes its badge to the current administrator and authentication generation. The [scheduler](../../mobile/src/features/admin-shell/visibleRefresh.ts) keeps the last start time across remounts. A burst of navigation within five seconds defers the next read until that window ends. Cleanup cancels obsolete timers and aborts the old request. Economy mode has no recurring poll. The full findings panel can refresh independently.

The admin's name at the foot of the menu opens [AdminDetailsDialog](../../mobile/src/features/admin-users/AdminDetailsDialog.tsx) (#1610): their own first name, last name and mobile number. Edit beside an admin in Accounts > Platform admins opens the same dialog for that admin. So do Edit beside a help desk user, and Edit details on a regional manager's page. Those three are on the computer cockpit only. On a phone, an admin opens their own details with Edit under **My details** on [Profile](../../mobile/src/features/profile/sections/ProfilePhone.tsx), and one line under the tiles on [Home](../../mobile/src/features/home/sections/HomeHeroAndActions.tsx) says that billing, notifications, operations and the other sections are on a computer (#1611).

```mermaid
flowchart TD
  N[Admin navigation] --> Q{Same login started a read within five seconds}
  Q -->|No| R[Fetch open count]
  Q -->|Yes| T[Wait for remainder of window]
  T -->|Screen remains mounted| R
  T -->|Screen replaced| C[Cancel timer]
  R --> S{Current login and screen}
  S -->|Yes| B[Update badge]
  S -->|No| D[Discard response]
```

## Market cards and explicit site links (#1203)

[useMarket](../../mobile/src/redesign/vehicle/useMarket.ts) requests compact comparisons from all three sites, Cars.co.za included ([#1607](integrations-architecture.md#carscoza-listings-1607-in-review)). Full responses from older servers also work. Replacing the selected vehicle or its comparison fields aborts the previous card requests. Tests cover independent sites, exact prices, missing data and catalogue corrections.

## Moving between vehicles on phones (#1230)

On phones, [GiveMobile](../../mobile/src/redesign/give/GiveMobile.tsx) keeps the list visible under a transparent full-screen layer when the dealer taps Details, the photo or a report shortcut. Waiting changes the Details label to Opening… on selection. The layer blocks duplicate taps and accepts Escape or hardware Back. If verification takes more than 450 ms, [CoverCar](../../mobile/src/redesign/give/CoverCar.tsx) offers Cancel. This timer never delays the response. The matching vehicle, gallery, certificate, values, panel and action bar appear together. A refusal shows recovery controls.

[AppDetail](../../mobile/src/redesign/give/AppDetail.tsx) can keep the matching thumbnail until the first display photo loads. Its gallery and [ReceivedApp](../../mobile/src/redesign/vehicle/ReceivedApp.tsx) opt into a one-photo head start on phone web. Test Next with a delayed detail, a removed listing, a dealership switch and a failed request in [nativeDealer.test.tsx](../../mobile/__tests__/nativeDealer.test.tsx).

```mermaid
flowchart TD
  A[Select a car] --> B{Matching feed row}
  B -->|Yes| C[Show name and thumbnail]
  B -->|No| D[Show placeholders]
  C --> E{Fresh detail}
  D --> E
  E -->|Refused or failed| F[Remove preview and show error]
  E -->|Allowed| G[Render current detail and eligible actions]
```

## Rows first, photos after (#1459)

The [phone valuation list](../../mobile/src/redesign/submissions/SubmissionsRedesign.tsx) anchors filter labels on the left and reserves the first card’s space while loading. On desktop, each valuation status button reserves room for a five-digit total before the response arrives. Counts remain blank until loaded. The [page request](../../mobile/src/redesign/submissions/useListPages.ts) allows the opening In progress page to include small photos when there are only one or two cars (#1474). Other valuation lists, History's My cars and Deal Outcomes ask for their rows without photos. Each deferred row then asks for its own photo once it is on screen, up to 12 to a request. [ListPhoto](../../mobile/src/redesign/ListPhoto.tsx) does this for the desktop table, the blocks and the phone cards, and [the admin queue](../../mobile/src/features/admin-shell/QueuePhoto.tsx) uses the same reader with its own route. Until the photo arrives the row shows the frame it shows for a car without one.

- On the web, `IntersectionObserver` says when a row is on screen. A phone build has none (#1444). There My Valuations, History's own cars and Deal Outcomes draw only the rows near the screen, so a drawn row counts. Every other list draws all its rows, so [Scroller](../../mobile/src/redesign/ScrollRegion.tsx) tells the waiting photos when their page moves or grows, and each asks for itself once its row is on screen or within half a screen of it. A browser without `IntersectionObserver` does the same (`watches` in ScrollRegion), so a long list of adverts left alone doesn't load every advert's details (#1540).
- The last 200 photos stay in memory, by car, by when it last changed and by `thumbnail_rev`, which the server changes when it makes a list photo again. They are dropped when the sign-in changes. Scrolling back or refreshing the list asks for nothing new.
- An imported car's https photo link is drawn here as in the admin queue. Give Cover draws image data only.
- A row that came with its photo is drawn as it is, so the app works with a server from before this change.
- The photos are not links the browser can cache. A photo is private: every view is checked against the current sign-in, and a cached link would need that check once per photo.

## Preparing the next Give cover car (#1237)

The [thumbnail reader](../../mobile/src/redesign/submissions/listThumbnails.ts) shares a total of 96 entries and 4 MiB of encoded images. Waiting reserves half of each limit. Given, Declined and the shared paged lists each reserve a sixth. Waiting has first use of spare space. Each Give Cover response replaces its own group in feed order. Each request offers only its group's keys and keeps that snapshot until the response arrives. A late Declined response therefore cannot evict the reserved Waiting images. Larger images can exhaust the byte allowance before the entry limit.

[Give Cover](../../mobile/src/redesign/give/useGiveCover.ts) uses the same bounded in-memory image map as My Valuations for Waiting, Given and Declined (#1240). It restores confirmed images before a car is opened. Only a successful detail with a following vehicle schedules preparation. The app requests an idle callback with a 250 ms timeout or uses a 32 ms timer where idle callbacks are unavailable. Leaving the detail cancels pending work. An earlier tap still opens the selected car.

The list thumbnail is independent of originals and display copies in private R2. If [#148](https://github.com/seantunley/tradeapp/issues/148) moves thumbnails to links, revisit both preview paths before changing the feed. Remote links currently wait for selection to avoid speculative requests and access grants.

[GiveMobile](../../mobile/src/redesign/give/GiveMobile.tsx) draws the cars on screen and about two screens either side, and only those ask for their photo (#1673). Data saver and 2G draw half a screen ahead. Cars further away leave the list's memory, so its length doesn't matter.

[CoverPicture](../../mobile/src/redesign/give/CoverPicture.tsx) remembers the last 40 photos a list has shown, of at most 256 KiB of encoded text each. That bounds the text at 10 MiB, separate from decoded image surfaces and the shared list reader above. A photo is kept under its car's ID and the server's mark for that photo (`thumbnail_rev`), so a refresh asks for it again only after it was replaced. A row without a mark, from an older server, is known only by itself. The oldest photo goes first. Session, dealership and preference changes remount the list and drop them all. The existing batch reader still limits work to two concurrent requests of up to 12 IDs each.

Once [AppDetail](../../mobile/src/redesign/give/AppDetail.tsx) opens successfully, the detail pager prepares the next vehicle from its original sequence of IDs. Both cars must still be in the current list. [CoverCar](../../mobile/src/redesign/give/CoverCar.tsx) draws only the list's photo off-screen, with no words, controls or detail read. Next reuses that opening by step and vehicle ID. Returning to a previous vehicle creates a fresh opening.

```mermaid
flowchart TD
  A[Detail opened] --> B{Next car still listed}
  B -->|Yes| C[Prepare one hidden summary]
  B -->|No| D[No preview]
  C -->|Next| E[Request selected vehicle]
  C -->|Removed or session changed| D
  E --> F{Fresh detail allowed}
  F -->|Yes| G[Show complete page and record view]
  F -->|No| H[Show error without a photo]
```

The prepared thumbnail stays hidden during a pager step. A neutral progress screen covers the feed while the previous car is discarded. Only the authorised gallery can use the poster for the selected vehicle. The high-resolution photo may finish decoding later.

The separate Place cover shortcut can show an editable local draft on a revisioned new-offer card. Subject to View takes precedence over ratings. A different revision, mileage, condition, total or reference values, a prior offer or lost eligibility discards that draft. The live response controls review, decline, certificate access and view recording.

On a tap in the list, [GiveMobile](../../mobile/src/redesign/give/GiveMobile.tsx) starts one authenticated read before scheduling the sheet. [useCarDetail](../../mobile/src/redesign/give/useCarDetail.ts) takes that request once for the same vehicle and sign-in generation. Leaving the list cancels an unclaimed read. The mounted page cancels its own request on exit. Changing session or dealership remounts the list. Retry and returning to a car start fresh. A mismatched vehicle response fails before controls or view recording. Check image reuse, list changes, denial and a round trip through Previous in [nativeDealer.test.tsx](../../mobile/__tests__/nativeDealer.test.tsx).

### Plain wording and a not-found page (16 Dec 2026, #407, #415, #417)

- **Home worklist error (#407).** `LoadError` in `home/HomeRedesign.tsx` says what the dashboard says: "Couldn’t load Home." or "Couldn’t refresh Home. Showing earlier data.", with Retry. It never shows the raw error text.
- **Not found (#415).** `mobile/app/+not-found.tsx` is a branded page ("Page not found", Go to Home, Help & support), left-aligned at the page padding, in place of Expo's "Unmatched Route" page and its Sitemap link. The sitemap route is switched off in `app.json`. `+not-found` is one of the public routes in `app/_layout.tsx`, so the sign-in routing shows it signed in or out instead of jumping to Home or sign-in.
- **Scan camera note (#417).** On the web, refused camera access says "Camera access is off for this site. Turn it on in your browser's settings, or Capture takes a photo of the disc instead."; a page with no camera (plain http, no device) says "Your camera isn't available here. Capture takes a photo of the disc instead."

Tests: `redesignHome`, `redesignPublicPages`, `redesignScanWeb`.

## VIN match warning (#1044)

**Submit on a computer builds the car (#1545).** [Progress.tsx](../../mobile/src/redesign/submit/Progress.tsx) draws the six steps as one bar. Each part fills with what its step still needs, opens that step when pressed, and has a tick and a full bar only when the step's own checks pass; until then it stops at 90%. Recon has nothing it must be given, so it is ticked once the dealer has opened it and left it, or when panels are marked. Any step can be opened from any other, so a jump past Recon leaves it unticked. A draft doesn't record the visit. [StepPhotos.tsx](../../mobile/src/redesign/submit/StepPhotos.tsx) gives each photo a large space, two across at every width. An empty space shows the outline of the view to match ([PhotoOutline.tsx](../../mobile/src/redesign/submit/PhotoOutline.tsx)), drawn for the body type chosen on step 1. A filled one says "Added": photos chosen on a computer skip the photo checks, so it never says the photo is clear. [CarCard.tsx](../../mobile/src/redesign/submit/CarCard.tsx) stands beside every step and fills in with the photo, facts, condition map and recon total. Its TransUnion trade and retail come from the lookup Review & submit already makes; opening an earlier step never asks TransUnion. The form's buttons stay in view at the foot of the window, and Save draft is in the page header. The fields, checks, drafts and sending are unchanged, and so is the phone. Test: submitProfile.

[vinCheck.ts](../../mobile/src/redesign/submit/vinCheck.ts) asks the server at two points in Submit: at Continue on the first step and at Submit. If there is a difference it opens the dialog "The VIN doesn't match this car" with "Go back" and "Continue anyway". Both checks send the dealership the car is for (an edited car's own, else the scan link's or the one picked, as the TransUnion lookup and the submit name it) and the last one also the accepted TransUnion quote. That dealership is worked out once on the Submit screen and also names the TransUnion lookup, so a quote paid for is for the dealership the submit sends the car to (for an edited car, the one that loaded it, not the one picked for new cars). A make or year difference is asked about once for the same car and dealership; a model difference is asked about once for the same car, dealership and quote; a new one is asked about again. With no full VIN nothing is asked, and a check that fails or takes over 4 seconds is left out, so it never stops a dealer. A check that couldn't answer is not taken as "nothing to warn about": it returns `unchecked`, or `unchecked-skipped` when the dealer had already carried on past a warning about the very same evidence (the VIN, the dealership, the make and year picked, and for a model warning the model picked and the accepted quote). A warning accepted for other picks, another dealership or another quote is not carried over. The submit sends `vin_warning_skipped` and `vin_check_unavailable` from that result (`useSubmitAction`). The result is kept through the confirmation of cancelled covers when a car with covers is edited.

## Give cover personalisation (#1159, #1262, #1270 and #1274)

[MakePicker](../../mobile/src/redesign/give/MakePicker.tsx) opens with up to twelve familiar makes. [Explore](../../mobile/src/redesign/give/makeDiscovery.ts) groups the available makes into themed collections, while Search all opens a virtualised A–Z list. A single draft survives collection changes and updates the match count against loaded Waiting stock. Search finds aliases. Labels remain visible without artwork. The sound toggle persists on the device and applies to all three steps. Playback is limited to a choice changing.

The shared Expo screen opens when the first focused Give cover load returns null picks. Make logos, body photos and five odometer dials support tap, second tap and hold. Dragging moves neighbouring bubbles without selecting them. Reduced motion stops drift. My picks reopens saved choices. The pager resets on preference changes and keeps the current car on routine reloads. Desktop column headers override the personalised order. Choose For you in Sort vehicles to restore it.

[Client ranking](../../mobile/src/redesign/give/picks.ts) returns both the ordered cars and a map of recommendation badges by vehicle ID. [Give cover](../../mobile/src/redesign/give/useGiveCover.ts) calculates this once for filtered Waiting results. Both layouts read the map, so changing pages or sorting columns cannot award extra badges. The strongest matches occupy at most 15% of the loaded results, rounded down. Weaker matches still affect order. A pass suppresses the badge even when a favourite keeps the car near the front.

[PickBubbles](../../mobile/src/redesign/give/PickBubbles.tsx) measures the available space and reflows the same page into three, four or six columns. Each make has its own rise and sway. Scaling all the makes together when many are favourites keeps room for drift. Swipe horizontally for the next collection or drag vertically to move a bubble. On the opening set a pass can replace one make. Undo restores the previous choice. [The Waiting menu](../../mobile/src/redesign/give/MakeMenu.tsx) applies the server response after a successful single-make edit and refreshes the window without cancelling manual sorting.

On web, the responder belongs to the make slot while the vote belongs to the make (#1341). A pass can replace the label before the finger lifts. Keeping the responder mounted lets it suppress the following click. The new label restarts the entrance animation unless reduced motion is on.

[Web artwork](../../mobile/src/redesign/give/PickerArt.web.tsx) loads a single local sheet when setup opens. Each bubble clips the cell for its exact key in the generated grid. The first load error switches all current and future pages to individual badges until the browser reloads. The separate [native entry](../../mobile/src/redesign/give/PickerArt.tsx) uses [bundled images](../../mobile/src/redesign/give/PickerImages.tsx) without importing the sheet or web markup. The four small body photos warm during make selection on web. The swipe hint is visual on touch devices and only the page range is announced. See [Give cover preferences and recommendations](../modules/cover-picks.md) for the contract, ordering, measurements and rollback.

The [make registry](../../mobile/src/redesign/give/pickLogos.ts) supplies both platforms with the same key for each badge. For Meiya, native and the web fallback use the [local PNG](../../mobile/assets/pick-logos/meiya.png). Normal web loads use its cell in the 114-badge sheet without a separate Meiya request. Adding a key can shift later cells. Rebuild and ship [the cell index](../../mobile/assets/picker/makes.json) and WebP together whenever the registry changes.

## Errors the app catches (#323)

Every `catch` in `mobile/src` and `mobile/app` that hides an error either reports it with `reportCaught(action, fallback)` (`src/utils/reportError.ts`), shows it, or carries `// silent-ok: <reason>`. Reported: links and the phone's settings that would not open, a scanned licence disc that could not be read, the notification tap, the push nudge and the required-update check. Explained: failed requests already reported by `apiFetch`, display preferences, a closed share sheet, and queue tails whose caller gets the error. `__tests__/silentCatches.test.ts` fails on a new one.

## Alert centre and a switch for every push (#449, #1282)

Desktop: Alerts sits under Valuation History in the [sidebar](../../mobile/src/redesign/DealerSidebar.tsx), with an amber unread count; it opens the [panel](../../mobile/src/redesign/AlertsPanel.tsx), 440 px wide at the sidebar's edge over a veil on the page. Its close button, Esc or a click anywhere outside it, the menu included, closes it (#1587). Phones: a bell beside Help in the logo bar ([HeaderActions](../../mobile/src/redesign/TopBar.tsx)) opens the same list full screen. The count ([alerts](../../mobile/src/features/alerts/alerts.ts), `useUnreadAlerts`) is one request at start, on returning to the front, on a push (the service worker's `tradeapp-push` message) and when the panel opens; never on a timer. The sidebar and every screen's top bar share that one request and one focus and push watch: a badge that mounts later in the same session does not ask again (#1345; before, each mounted badge asked, four to six requests per screen). Rows are grouped by SAST day, 30 at a time; opening one marks it read and opens its app path. Profile shows the new switches from the server's catalogue with no app change. The owner approved the mockup on 17 Dec 2026. Details: [notifications](notifications-architecture.md#alert-centre-built-449).

## A screen whose code belongs to an older web version (#1284)

The web app loads some screens' code only when they open. When a newer web version is published while a tab is open, that tab can ask for a file of its own version. The publisher keeps earlier versions' files for 14 days, so the file is normally still there. If it is missing or comes from another build, the [error screen](../../mobile/src/components/feedback/ErrorBoundary.tsx) recognises the loading error (`isStaleCode`) and reloads the page once onto the current version instead of showing "Something went wrong". The reload is noted in the tab's session storage and happens at most once a minute, so it can't loop; without session storage it never reloads and shows the error as before. Each such reload is reported as an unhandled error with its action named. Any other error shows the error screen as before. Cost: none until it happens; then one page load.

## Passkey offer after sign-in (#1308)

`AuthContext` exposes `passkeyOffer` and `endPasskeyOffer`. `finishSignIn(data, withPasskey)` raises the flag for a sign-in without a passkey and clears it on sign-out, expiry or a rejected session. The root layout mounts [PasskeyOffer](../../mobile/src/redesign/auth/PasskeyOffer.tsx) beside `DialogHost`: it uses the sign-in panel's look (metal rim, dark card, display heading) and its buttons from the shared [SignInAction](../../mobile/src/redesign/auth/SignInAction.tsx): mint Set up now, dark Not now. Like the sign-in screen, it is dark in Night and Day. The sign-in screen shows a status hint under Use Face ID / passkey when the browser prompt ends without a passkey. See [security](security-architecture.md#passkey-offer-after-sign-in-1308).

## Shared screen and gallery reads (#1302)

[The owner list reader](../../mobile/src/redesign/submissions/readMyVehicles.ts) uses `dashboard=1&totals=1` for Home and omits the thumbnail header. The worklist and Recent activity use `dashboard=1&pictures=0`: the same small rows for every open car, with a recorded sale's price and what each photo needs. They still read all open cars, because the worklist sorts and counts them in the app together with the cars waiting for a cover and the covers given. The dashboard and worklist have distinct contracts and cannot satisfy one another's reads. Each reader retains independent cancellation. No completed vehicle rows are cached.

Owner and Waiting cards use the [scoped totals](api-architecture.md#scoped-totals-and-previews-1385) independently of preview length. The Home header shows the read time as “Updated 16:27” with a clock beside it (#1410). It uses South African time on every device and only appears when the snapshot includes a scoped total. The existing scoped loader retains the last complete snapshot on refresh within the same session. Search in an incomplete preview is labelled and links to the full vehicle or cover screen. The open-only owner preview cannot supply completed deals, so the dial waits for outcomes. Older servers retain their partial count markers.

Concurrent panels can use the same change response in one synchronous turn. Each channel still checks its own version, key and age. A later visit starts a new check. The request layer shares the credential read in a burst and a small allowlist of identical GETs with independent cancellation and results. Explicit headers, visits and writes keep their own requests.

The Home Worklist and Give Cover can share thumbnail fingerprints within the current sign-in and acting dealership. The dashboard's three text lists use `dashboard=1` and leave that image memory alone. [Home reads](../../mobile/src/redesign/home/useHome.ts) still check all list versions, recheck on refresh and apply the ordinary cancellation rules. Earlier servers supply full rows with the same fields. Give Cover still asks for the ranked list and records visits. The VIN report form requests confirmation fields and the two VIN lists request summaries. Detail opens still fetch authorised content separately. Market tiles join identical pending requests in the same session and can consume compact figures or the previous advert rows.

[photoPlan.ts](../../mobile/src/redesign/photoPlan.ts) supplies the adjacent display choices. A fast web connection can request a second neighbour after a real step and a ready selection. The phone detail gallery also allows this when connection hints are missing, unless the browser reports limited bandwidth. A covered gallery suspends new loads. [usePhotoWait.ts](../../mobile/src/utils/usePhotoWait.ts) measures visible selections only. Signed URL changes remove obsolete photo state. Give Cover and History also finish sampled navigation attempts.

## Long histories and session timers (#1302)

History sends its filters to the server. The trading desk shares the next deadline timer. Superseded vehicle reads are cancelled and a cover control refresh can request metadata only. The session warning countdown updates while visible. Incomplete dashboard totals carry a lower-bound marker even when the current vehicle list fits.

## Phone dashboard and gallery readiness (#1312)

[DealerDashboard](../../mobile/src/redesign/home/DealerDashboard.tsx) groups the initial phone figures for up to 100 ms and opens earlier when all required figures settle. The scoped activity feed starts with the other reads. Its strip reuses that request and never holds up the figures. On a normal opening the first cards already contain the figures. The one-second deadline starts on mount and also bounds the wait for the dashboard's Get Cover and Give Cover buttons. A failed Home read shows its error immediately. A failed analytics read permits the labelled partial breakdown. Refresh and period changes keep the dashboard in place. Returning from the worklist shows the dashboard at once, because the mark appears only once per dealership and sign-in. Switching dealership or signing in again mounts a fresh dashboard. Desktop keeps its original behaviour.

After 100 ms the first available scoped count, core lists or complete analytics snapshot can release the dashboard independently. If none arrives the one-second deadline still applies. Pending phone figures display a dash and announce loading. The own-car count uses the scoped total when supplied and otherwise adds a plus sign for a partial list. It is scoped to the user, role, dealership, sign-in generation and active request. A complete period summary can supply deal counts independently. Opening details still requires the corresponding list. Failed reads never supply zeroes. [Home tests](../../mobile/__tests__/redesignHome.test.tsx) exercise the queue arriving last, delayed analytics, the time limit and a dealership switch.

On opening or stepping to another car, the phone can reuse an inline picture associated with the exact live feed row. The gallery keeps the thumbnail through early taps and then shows the last decoded image with its own number until the selection loads. Both the detail view and enlarged view show a separate loading cue after 700 ms. Moving on, closing the view, success or failure clears the cue. It starts one adjacent display copy alongside the first unless data saver or a 2G connection prevents warming. If the browser omits image dimensions the phone fits the picture inside the frame without another size request. A failed transfer still exposes the retry control.

## Loading cards and market results (#1304)

Give Cover and Home ask for 40 cards per list. Mounted cards request authorised images in groups of up to twelve with two active batches. More extends the loaded list. The updated Give Cover API filters and sorts across all eligible cars, including Saved. Text input waits 280 ms. Changing tabs, session or query cancels obsolete reads. Earlier servers retain the loaded-card fallback. A pending market tile or dialog polls only in the foreground, retains a validated site link and cancels on a session change.

## Showing market observation age (#1306)

The comparison dialog uses the original South African date and time of the observation. For results aged at least thirty minutes, it adds a warning about price and availability and the card labels saved figures. There is no guaranteed refresh time. Pending searches still expose a validated link, and compact comparisons retain the original model-year and trim filters.

## Dealer phone navigation, Profile and Help Centre (#1337, #1338)

[Phone Profile](../../mobile/src/redesign/profile/PhoneProfile.tsx) uses the signed-in dealer and current dealership. Contact details are visible immediately. Company, address and banking rows open in place. Add and Edit use the existing invoice form only when the current dealership allows edits. Security and notification controls mount on first use and stay mounted when folded so an in-flight save can finish. Billing and account holds keep their existing visibility rules.

On phones the [Help Centre](../../mobile/src/redesign/support/HelpCentre.tsx) groups the same guides and questions by topic. Search covers both lists. The feedback form stays mounted while the user searches or reads a guide. Privacy opens in the existing sheet.

The [dealer tabs](../../mobile/src/redesign/TabBar.tsx) participate in layout below the scrolling page. The [web styles](../../mobile/src/redesign/fonts.ts) size the root to the dynamic viewport on supported touch WebKit screens under 960 pixels wide while the tabs are present. The iOS bar reserves a 56-point row above the bottom safe area with a 72-point minimum total height. An iPhone icon added while the page asked for the `black-translucent` status bar opens short of the screen by the clock's height (WebKit 313800). There the bars leave no room of their own for the home bar, because the strip below the page already clears it. Check the last scrollable item and all five tabs in Safari and the installed app after rotation and resuming a call.

## Phone contact directories (#1343)

[Recon suppliers](../../mobile/src/redesign/profile/Suppliers.tsx) and [External dealers](../../mobile/src/redesign/ExternalDealers.tsx) use [shared phone controls](../../mobile/src/redesign/PhoneDirectory.tsx) for headings, search, add actions and empty lists. Supplier search and service tags filter the loaded dealership list locally. A manager opens the deleted suppliers with **Show deleted** and restores one there; that list is read only then (#1613). The external dealer list retains server search, pagination and a separate archive. The page says what a supplier is used for today: a quote under Recon costs and a repair invoice after a deal, both for managers (#1499). When Profile cannot load the dealership details, it says so with a Retry button on phones and computers, in place of cards that read Not set (#1499). **Dealer list** opens contacts and **Sales history** opens the monthly outside sales report. Desktop layouts, the buyer picker inside a sale, dealership scoping and edit permissions stay unchanged.

## Dealer phone work and reporting views (#1348)

The [Worklist](../../mobile/src/redesign/home/HomeRedesign.tsx), [Deal outcomes](../../mobile/src/redesign/history/DealOutcomes.tsx) and [History](../../mobile/src/redesign/history/HistoryRedesign.tsx) use [counted filters](../../mobile/src/redesign/PhoneFilters.tsx) on phones. History expands its period choices in place. The existing screen models still control status, visibility, counts, paging and exports. Only answered deals contribute to the outcome split.

[Saved drafts](../../mobile/src/redesign/getcover/SavedDrafts.tsx) maps the last desktop step to the final phone step and keeps deletion behind confirmation. [Expired vehicles](../../mobile/src/redesign/vehicle/CarUnavailable.tsx) retain guarded snapshot download and resubmission. [Reports](../../mobile/src/redesign/vin/VinReportsRedesign.tsx) separates New report and My reports on phones. On the landing screen, My reports stays selected while the initial list is loading; the first-order form opens automatically only after a successful empty read. Explicit tab choices and the new-order route still take precedence. The [order hook](../../mobile/src/redesign/vin/useVinReports.ts) retains input and any unresolved request across tab changes. Success returns to the unfiltered list. Looking at a stored report never orders another.

The desktop Worklist overview still links to Recent activity (`/since`). Received-cover events in the [activity model](../../mobile/src/redesign/home/model.ts) can open `/covers/[id]`. Preserve both routes until their links and outstanding deep links have replacement destinations. Phone changes do not alter the desktop controls, backend contracts or notification destinations.

## Complete dealer lists (#1385)

[useListPages](../../mobile/src/redesign/submissions/useListPages.ts) waits 250 ms after typing. The selected timeframe, query, sort, outcome and offset identify one response. Changing filters starts from the first page. [Previous and Next](../../mobile/src/redesign/submissions/VehiclePager.tsx) replace the displayed page on phone, desktop table and grid. This bounds mounted cards and resets scrolling when the page changes. Returning from a detail retains the mounted screen and its position. Changing account or dealership remounts it. Covers given keeps its own pagination.

[History CSV](../../mobile/src/redesign/history/useHistory.ts) starts at offset zero with the same filters and order. The client verifies count, version, continuation and unique IDs before saving. A shifted page requires a fresh export. A sign-in or dealership change cancels delivery. The CSV still uses formula-safe cells and a temporary share file on phones.

## Read and display performance (#1444)

Dealer web tabs and sidebar links start loading route code on press-down. Dashboard shortcuts also respond to hover. This leaves the router in charge of navigation and waits for the mounted screen to request dealer data. Browser data-saving mode skips this speculative work.

Dealer and admin screens reuse up to 64 explicit date and time formatters by method, locale and options. Only formatter instances are retained. Implicit defaults and the UTC fallback for devices without Johannesburg zone support continue through Date.

On web, Metro resolves app imports of the icon barrel to Ionicons. Import other families through their specific package paths. Home, sign-in, cover and selected NOC deep links start loading screen code while the session resolves.

Web Home loads the admin tiles and their icon set only when rendering the admin panel. Native Home retains a static import. Direct Operations and Backup links start their panel downloads only on NOC-capable displays. Screen focus and role checks still gate data access.

Submitting the sign-in form starts the Home module while authentication runs. Phone Home for cover agents also starts the Give cover module. A direct vehicle link requests its route module alongside session resolution. These imports neither request protected data nor register visits. Optional warming skips data saver and 2G connections.

The browser input root uses React Native Web's View, PanResponder and scroll view. The narrow admin offer page reserves scroll padding for focus. Android and iOS retain the native gesture root and keyboard controller. Keep both InputControls files on the same extension so Metro resolves the web implementation. This keeps the animation runtime in the narrow admin Home chunk, outside the shared startup scripts.

## Vehicle lists and table focus (#1444)

On phones, My Valuations, History’s own vehicles and Deal Outcomes use one FlatList per screen with six initial cards. Filters, search, totals and page controls remain tied to the complete page. The phone's Worklist draws 18 cars and adds 18 as it is scrolled, as the desktop's does with Show more. On desktop, DTable memoises column layout and individual body rows. Focus changes redraw the previously focused row and the new one when row inputs stay stable.

## Sign-in and session restore (#1444)

A local preference without an account identifier offers passkey first on supported browsers after registration or successful use. Only an explicit gesture starts a challenge. Password fallback retains the security check. Signed-in devices are available under profile security.

## Loading and response times (#1444)

Dealer Home can show the exact owner or available count when that particular request completes. Only totals from the same authenticated generation, dealership scope and active load are eligible. Failed loads clear the preview. Drill-downs still require complete lists. The [admin dashboard](../../mobile/src/components/WebAdminDashboard.tsx) defers optional panels until selection, so first opening one may require a network fetch. Overview and the queue remain on the initial path.

## Give Cover search timing (#1444)

The [Give Cover controller](../../mobile/src/redesign/give/useGiveCover.ts) groups typed search changes for 280 ms from the last keystroke. Applying a filter sheet or saved search clears that delay. A later tab change, sort or refresh can start immediately once typing has settled. Requests still belong to the active session, visit and query.

After an owner row is available, [Home](../../mobile/src/redesign/home/HomeRedesign.tsx) can load vehicle route code ahead of the tap. Save Data and slow 2G connections skip this work. The cost for leaving without opening a vehicle was about 79 kB compressed in the test build. Vehicle and gallery requests still follow a tap. Give Cover Next can carry the existing adjacent thumbnail within the same scoped list. A new session, dealership or list discards that association.

## Confirming it's you in the cockpit (#1459)

[useStepUp](../../mobile/src/features/admin-shell/useStepUp.tsx) gives a cockpit screen the passkey or authenticator check that the server asks for before a powerful change. A change with a dialog of its own keeps using [ActionDialog](../../mobile/src/features/admin-shell/ActionDialog.tsx).

- `send` sends the change first. The check opens only when the server asks, above any form already open. Once confirmed, the change goes out once more, under the session the check made and no other. Cancel changes nothing and keeps the form as typed.
- `ready` asks before a form opens. Reset password and Accept application need it, because a new session closes those forms with what was typed in them.

It is on the person page, Edit details (only when the sign-in email changes), Add person, Dealer groups, Applications, Partner API and Trash. Test: [adminStepUp.test.tsx](../../mobile/__tests__/adminStepUp.test.tsx).

The Operations screens use it too since #1499, through [ConfirmAction](../../mobile/src/features/operations/views/ConfirmAction.tsx): the Security actions, blocking an address, and the fixes on Controls and Database. Threshold changes, the ownership history hours and retiring stopped servers on Incidents use `useStepUp` directly. `offered` in [remediation.tsx](../../mobile/src/features/operations/remediation.tsx) decides whether a screen shows its action: yes when the server allows it, and yes when only a recent passkey or code is missing, because the form asks for that. An administrator who isn't a security operator sees no action and reads why.

Running costs ([CostsHost](../../mobile/src/features/operations/costs/CostsHost.tsx)) and the backup console ([BackupHost](../../mobile/src/features/backups/BackupHost.tsx)) use it as well. Their forms are browser dialogs opened with `showModal()`, which cover everything else on the page, the check included. The `asking` flag therefore closes the form's dialog while the check is open and opens it again after a cancel, with everything typed still in it. Test: [consoleStepUp.test.tsx](../../mobile/__tests__/consoleStepUp.test.tsx).

Tests: [operationsSecurity.test.tsx](../../mobile/__tests__/operationsSecurity.test.tsx) and [operationsRemediation.test.tsx](../../mobile/__tests__/operationsRemediation.test.tsx).

## Dates and readings on staff screens

Changed in #1499:

- Audit and logs mark a typed date that isn't a real day and load, run and export nothing until it is a real day or blank ([data.ts](../../mobile/src/features/governance/data.ts)). Typing a date no longer reads at every key.
- Notifications shows when a provider was last checked, with the date when that isn't today, and reads the settings again after a check that failed.
- Incidents shows its green all-clear only on a live reading with its history. Until then the register says that it is loading or could not be read.
- The secrets register shows the later of the day written down and the day the key was installed.
- The backup console takes each source's check times from its 30-second pulse, and a missed reading keeps the alert-limits form with what was typed ([overview.ts](../../mobile/src/features/backups/overview.ts)).

## Ownership service hours (#1449)

Vehicle, Give Cover and standalone Reports screens use the server stage. Scheduled work shows the reopening in SAST. The first read runs five seconds after reopening with one retry 30 seconds later if the same opening is still scheduled. Cover and standalone Reports views keep a delivered report accessible while ownership is still pending. The notice gives a processing start time without predicting delivery. See the [service calendar and checks](../modules/ownership-hours.md).

## Returning to a session (#1444)

On foreground, visible or focus events, a confirmed session outside the idle warning can prepare a short access credential. A simultaneous tap shares the exchange. The keeper checks the selected session before exchanging and leaves idle renewal to activity. Passkey sign-in with a synthetic returning browser is shown on [phone](../evidence/1445/passkey-phone.png) and [desktop](../evidence/1445/passkey-desktop.png).

## Support navigation (#1472)

The Support page offers signed-in dealers their own threads and entry points for a ticket, bug or feature. Signed-out visitors can request help signing in. A support role lands on the dedicated helpdesk with a split queue and detail panel on desktop and a single pane at phone widths. Switching accounts drops the draft and image state. Security operators manage staff separately under platform users. Manager issue drafts start empty and require a separate review. See the [helpdesk reference](../modules/helpdesk.md).

## Verification recovery and monitoring (#1470)

Sign-in, password reset, access requests and both dealer application boundaries share one recovery policy. The UI shows “Verifying your connection…” after 1.5 seconds and during recovery. Retry remains available after the automatic attempts run out. Each retry uses a fresh widget and invalidates callbacks from the previous attempt. Expiry drops the token and requests another. No request carrying a password, draft or application is replayed.

The widget script is shared across mounts. A failed load releases the shared promise and removes its script element so another attempt can start without a page reload. Native clients and the passkey-only view do not mount a widget.

## NOC overview and status page (#1468)

[`app/status.tsx`](../../mobile/app/status.tsx) is a root route for administrators, beside `/operations` and `/backups`. Unlike them it also works on a phone. [`StatusScreen`](../../mobile/src/features/noc-status/StatusScreen.tsx) picks a board (wide screens that may open the consoles) or a list from the same cards. The board's text unit follows the shorter side of the window, so it stays readable on a wall TV. `useInsight` does the polling, so hidden tabs wait and economy mode reads on demand.

- The cockpit sidebar has **NOC overview** and the administrator's phone home has **NOC status**.
- `/operations?panel=billing` opens one panel. `OperationsScreen` remembers that it came from a link, so closing the panel returns there. A panel opened from the console still closes to the console. The panels' close buttons now say **Back**.
- `useAdminFace` in `AdminText.tsx` holds the cockpit's typeface and focus ring, shared by the cockpit bar and this page.
- `useDevicePush` holds the logic of the dealer's **This device** line. `DevicePush.tsx` and the alert settings both use it. The dealer's card looks and behaves as before.

## Report orders on the car page and VIN Reports (#1499)

- **Ownership row.** [useVehicleScreen](../../mobile/src/redesign/vehicle/useVehicleScreen.ts) shows "Order again" once the server answers `can_reorder`, with "The ownership report never arrived. You can order it again." An order that isn't confirmed shows "Your order isn't confirmed yet" and can't be pressed.
- **VIN Reports.** The [list](../../mobile/src/redesign/vin/VinReportsRedesign.tsx), on phone and desktop, shows the same sentence under an unconfirmed ownership order. Any other order that was cut off, or whose answer couldn't be saved, comes from the server as `failed` with its reason. The list, the report sheet and the form therefore show "Failed" and that sentence on both layouts, also in older app versions, and the form keeps what was typed so the report can be ordered again.
- **Accident and claims.** [useVehicleData](../../mobile/src/features/vehicle/hooks/useVehicleData.ts) no longer asks for a fresh lookup when the report is ordered. The server returns what the car already has.
- **Editing.** The notice in [SubmitRedesign](../../mobile/src/redesign/submit/SubmitRedesign.tsx) says that paid reports move with the car unless its VIN changes. If some stayed behind, a message after saving names them ([useSubmitAction](../../mobile/src/features/submit/hooks/useSubmitAction.tsx)).
- **Factory options by make (#1601).** The row shows for the makes listed in [useVehicleIdentity](../../mobile/src/features/vehicle/hooks/useVehicleIdentity.ts), and for any car that already has the report ([availableReportTypes](../../mobile/src/components/vehicle/VinLinkedReportsCard.tsx)). Volkswagen, Audi, Skoda and Seat left the list on 29 December 2026.
- **Operations.** [OwnershipView](../../mobile/src/features/operations/views/OwnershipView.tsx) has the cards for unconfirmed orders and unmatched reports.

Tests: `redesignOwnershipNote`, `redesignMyCarResize`, `redesignVinOrderInput`, `submitDealershipScope`, `ownershipOperations`, `tuLookupModel` and `adminTuLookup`.

## Year-filtered Cars.co.za results (#1677)

Closing the results sheet after a successful or pending read refreshes the matching Cars.co.za tile. The [mounted reader](../../mobile/src/redesign/vehicle/useMarket.ts) checks the session and submission, discards late answers and sends a card request without the paid search flag. Other vehicles and sites are untouched. A daily limit explains when searches resume and keeps the site link without offering an immediate retry.

The Market tile and [results sheet](../../mobile/src/components/vehicle/LiveListingsResults.tsx) share the existing three-source navigation on desktop and phone. [Site naming](../../mobile/src/features/vehicle/liveListingsNames.ts) joins split Range Rover Sport and Discovery Sport badges across all three sites. Only opening the Cars.co.za sheet sends the dealer search flag. The automatic tile request omits it, so it can reuse cached data without buying any searches. The worker integration uses the same cards, thumbnails, original advert links, fuel and gearbox checks, retry path, own-year comparison and nearby-year separation. No external frame or supplier credential is required on the device.

A null `total_on_site` indicates a limited sample. Report the number returned and explain the limitation without claiming an inventory total. Valid site totals retain their usual wording. Main photos and advert links retain the existing provider-specific HTTPS checks. Conditions, roadworthy declarations and notes are unavailable on card-only reads. Tests cover the sample wording and the split badge in [liveListings.test.tsx](../../mobile/__tests__/liveListings.test.tsx).

## Live listings send the car's year (#1483)

[LiveListingsResults](../../mobile/src/components/vehicle/LiveListingsResults.tsx) adds `car_year` to the listings request, so the server searches the car's own year first. A year with 25 adverts or more is the only one offered. With fewer, the server adds 2 years before to 1 year after (#1603): the own year is shown first and at once, and the others follow under "from other years" when they arrive. They never count in the figures at the top or in the car's place among the adverts. When only the other years have an exact advert, the top says there is no figure for this car's year, never another year's price. If they can't be read, the own year stays on screen. The heading gives the years that were read (`criteria`), not the production years. With no exact advert in any of those years, the production years are shown, labelled as before.

[ListingRating](../../mobile/src/redesign/profile/ListingRating.tsx) is the dealer's own AutoTrader rating (#1604), under Profile, Preferences on a computer and in the Account card on a phone. It is saved to the account, not the device. A car open behind the Profile dialog reads its figures again when it changes (`useListingRatingVersion`).

## Advert details on listing cards (#1529, #1540)

[AdvertDetails](../../mobile/src/redesign/vehicle/AdvertDetails.tsx) puts every listing's details on its card: in a row on a desktop, under the photo on a phone. No card has a button to show them (owner, 25 December 2026). On AutoTrader they are the previous owners, the service history and when the advert was last updated, for similar trims as well as exact matches. [useAdvertDetails](../../mobile/src/features/vehicle/advertDetails.ts) asks for the first 8 adverts with the results. When one of the next 4 adverts from a card on screen isn't asked for yet, it asks for the 8 from that card down. A card flicked past in under 0.2 seconds asks for nothing. Each advert shows as soon as it is in, and the app asks again only for the others. **Seller's note** opens the note and appears only when there is one. An amber label at the start of the card's facts repeats what the note says about the car: stolen and recovered, rebuilt or accident damaged. The advert's price still counts in the figures. On WeBuyCars the card shows the condition grade, the category, the service history, the condition note and the last service, and **Roadworthy issues** opens the list of issues. The buttons sit beside the card's link to the advert, not inside it. Another car or site drops the answers and stops their reads. Each request has its own time limit: one that runs out shows **Try again** on its own adverts and leaves the others alone. One press tries every advert that failed. The card no longer names the matching details an advert leaves out (generation, drive, body); the note above the list gives how many leave one out.

Test: `advertDetails`.

## Where a car fits in the market listings (#1532)

The AutoTrader and WeBuyCars listings show where the car on screen would fit among the adverts. Its own dealership sees it on the car page, as "Your car". A dealer giving cover sees it on Give cover, as "This car", to judge what the car could retail for before pricing a cover (owner, 25 December 2026). [CarPlace](../../mobile/src/redesign/vehicle/CarPlace.tsx) draws a dashed row at that place and a note above the listings. Both say it isn't a suggested selling price, and neither shows a price for the car. On Give cover the text adds that it isn't a suggested cover either. Admins and other viewers of the car page see no place.

[placeOf](../../mobile/src/features/vehicle/carPlace.ts) works the place out on the device, from the adverts already on screen. It uses the exact matches of the car's own year that state a price and a mileage. The median price change per kilometre over every pair of those adverts places the car's mileage in the price order. Each advert is then left out and placed the same way, which gives the "give or take" figure. Adverts priced level with the place are counted on their own, as "level with this spot", never as listed for more, and the "give or take" figure is never smaller than that group. When every advert has the same price, the text says there is no one place among them.

| Adverts used | What the dealer sees |
| --- | --- |
| Fewer than 5 | No row. The note says there are too few adverts. |
| 5 to 7 | The row, as a rough guide. |
| 8 or more, and mileage does little better than naming the middle of the list | The row, as a rough guide. |
| 8 or more otherwise | The row, with how many places out it typically is. |

The row appears only in the view it is worked out from: exact matches of the car's own year. Another match or year filter removes it. **Show on the list** moves to the row on the web only; a store build shows the note without the button.

Test: `carPlace`.

## Fewer database round trips (#1444)

The app needs no change. The [trading desk](../../backend/routes/trading_desk.py), the [Deal Log](../../backend/core/deal_log.py) and [Home's figures](../../backend/services/home_analytics.py) answer the same fields in the same order, read in fewer statements. The covers a dealer gave are ordered from the few fields that decide the order, and only the cars on the page are then read in full.

## Photos for the rows on screen (#1444)

Valuation History, covers given, the trading desk, Get cover, Home, cover deadlines, a regional manager's cars and the admin queue now work like My Valuations: rows first, then the photos of the rows on screen. [ListPhoto](../../mobile/src/redesign/ListPhoto.tsx) does it for all of them. A row can name the address its photo comes from (`photo_path`), because another dealership's car, a covered car and a regional manager's car each have their own access check.

- The app draws an https photo link only for the dealership's own cars. For another dealership's car it draws image data only, as before.
- A row that arrives with its photo is drawn as it is, so the app works with an older server.
- A photo is asked for once per visit and kept while `thumbnail_rev` stays the same. Home's worklist rows carry it as well, so a photo that is replaced is read again there and the others are not.

## What the app shows after the cover corrections (#1499)

No app code changed, so app versions already installed show the same. The phone and desktop layouts read the same answers.

- Car pages, lists, cover rows and shared pages show the dealership's present name, and a cover names the branch it was given for.
- A car that the dealer swiped away and later covered comes back to Waiting when that cover is declined or cancelled.
- On a car whose dealership is switched off, the Give cover controls are shut as they are after the last feed day (`can_place_cover` false).
- The [Deal log](../../mobile/src/redesign/vehicle/DealLog.tsx) prints the lines the server sends, so "Closed automatically, no outcome recorded" appears there by TradeAPP.

## The help desk's own app in a browser (#1554)

In a browser [`/helpdesk`](../../mobile/app/helpdesk.tsx) looks after its own sign-in. The [root layout](../../mobile/app/_layout.tsx) treats it like a public page, so it never sends that visitor to `/login`. `deskIsOwnApp()` in [navigation/helpdesk.ts](../../mobile/src/navigation/helpdesk.ts) is the one place that says so; the phone app keeps its single sign-in page.

- Signed out: the normal sign-in form with the help desk's name and icon, fetched only when it is needed.
- Support staff: the ticket queue. Signing out returns to the help desk's sign-in.
- Any other account: a notice naming the account, with **Sign out and switch** and **Open TradeApp**. No dealer or admin page is mounted.

Support staff who sign in on TradeApp's own page still land on the help desk.

A tapped notification puts its ticket in the address with `setParams` (#1562), which keeps the page and any reply being typed; a navigation would start the page again. [The workspace](../../mobile/src/features/helpdesk/DeskWorkspace.tsx) opens the ticket and clears the address, so the same ticket can be tapped again.

## The offer, the later button and the page that completes a car loaded unseen (#1533)

- **Offer.** [useOutcome](../../mobile/src/redesign/vehicle/useOutcome.ts) records outcomes for both the vehicle page and Covers received. When a save turns the deal of an unseen car to done, it asks "Add the condition and recon?" with Skip and Add details ([completeOffer.tsx](../../mobile/src/redesign/vehicle/completeOffer.tsx)). Nothing waits for the answer: the deal is already saved.
- **Later.** Condition & recon keeps an "Add condition and recon" button for the car's own dealership while the car is unseen and its deal is done.
- **Page.** `/vehicle/complete/[id]` ([CompleteVehicle.tsx](../../mobile/src/redesign/vehicle/CompleteVehicle.tsx)) shows Submit's own Recon, Service history & plans and Condition steps with Submit's own checks. It holds the form fields only: no catalogue, draft, vehicle photos or valuation. "Not now" is at the top of every step and asks first once something is entered.
- **Starts from what is saved.** `savedInspection` fills the fields before the first step is drawn. Saved recon lines and photos are marked "Already saved": new photos go on a new line, or in a part's next free place. `keptRecon` keeps every saved line until the dealer removes it, also an older one that is only a name and a photo; `completedLines` sends it by its place with only what changed. An untouched saved line passes the step's checks as it is; a changed one needs a category and an amount, like a new line. The four ratings are asked for, because an unseen car holds only neutral ones.
- **One save.** While it is on its way the steps are hidden with their answers, and the step links, Back and "Not now" do nothing. A failed save brings everything back. A photo still being made ready holds the save until it is in.
- **One mapping.** [inspectionAnswers.ts](../../mobile/src/features/submit/inspectionAnswers.ts) turns the fields into the request for both Submit and this page, so the two can't drift.
- **Code size.** The offer and button are in their own small file, so a car's page does not load Submit's steps. The page's code loads when it is opened; it is in the [page list](../../mobile/src/navigation/pageCode.ts) but is not fetched ahead for everyone.

## Which services a car is due on Submit (#1569)

- **How often.** [serviceIntervals.ts](../../mobile/src/features/submit/serviceIntervals.ts) lists how often a car is serviced, by make, model, engine and year. The [sources](integrations-architecture.md) are listed there under "Service intervals". Nothing is looked up, so the blocks are there as soon as the step opens.
- **Blocks.** [StepService](../../mobile/src/redesign/submit/StepService.tsx) shows one block for each service due by the mileage: 15 000, 30 000 and 45 000 km at 45 000 km. The dealer ticks the ones in the service book, selects **All 3 done**, or selects **Skip**. Nothing ticked is the same as skipped, and the step never requires an answer. There are no blocks before the first service. From 10 000 km the step then says that none is due yet and still offers **Change**, because the service book may follow a shorter interval. Nothing shows below that, above 1 000 000 km (the most the server takes), or when the history is "No Service History".
- **Change.** BMW, Mercedes-Benz, Audi, Mini and Land Rover cars work out their own next service, so their figure is a guide and reads "about every 15 000 km" (owner, 25 December 2026). **Change** offers 10 000 to 30 000 km for every car and redraws the blocks. Ticks that still fall on the new interval stay. A car that isn't in the list asks "How often is this car serviced?" with the same choices.
- **Kept.** Drafts and edited cars keep the ticks with the interval they were ticked on, whatever the list says later. Only the dealer changes it. Choosing another version clears them.
- **Shown.** `serviceRows` in [model.ts](../../mobile/src/redesign/vehicle/model.ts) words the result for every screen: "Services done 2 of 3" and "Not in the book 45 000 km", beside the service history (owner, 25 December 2026). Skipped, nothing shows.

Test: `serviceIntervals`.

## Where a car was loaded (#1563)

[useCarLocation](../../mobile/src/features/submit/carLocation.ts) asks the device once per new car, when the dealer presses Continue. The notice is on the vehicle step, and on whichever step a saved draft opens at, until the device has been asked; a draft that opens on the last step asks at Submit. The answer belongs to the car in the form: Reset, a saved draft, another car's disc and a sent car all forget it, and nothing is read after the car is sent. Submit takes the answer as the request is built, after the checks and photo uploads. It waits for no more than 100 ms counted from when the device was asked, enough for an answer the device already has, and otherwise sends `timeout`. An answer that comes late is used by a later try. A draft sent straight from the last step therefore often sends `timeout`, because the device has only just been asked; the server uses the position its draft kept, and does so before any newer one. Every draft save carries the position once the device has given one (`draftLocation`). A save never waits for it, and its arrival alone never causes a save. When another car's disc is scanned into the same form, the next save sends null, which takes the last car's position off the draft. Everything the form sends for the new car is marked `another_car`, so a failed save can't give it the last car's position; the mark survives a sign-out with the unfinished form. A device call that fails is sent as `unavailable`. An edited car isn't asked for. The [browser version](../../mobile/src/features/submit/deviceLocation.web.ts) uses the browser's own API and adds no library to the web app; the [native version](../../mobile/src/features/submit/deviceLocation.ts) uses `expo-location`, which needs a new iOS and Android build. The admin car page's Summary shows it as "Loaded from", with when it was read and a map link that opens Google Maps only when it is pressed.

Another car typed over the first by hand is noticed at the next press: both VINs whole and different, or without them both registrations, or with neither pair to compare another make and model. Filling in a VIN or registration that was missing is the same car. The notice is shown again, the device is read again and what is sent is marked as a disc of another car's is. The same registration with another VIN is a correction and keeps the position. Until that press, a draft save neither carries nor clears a position. A position that arrives after the last save causes no save by itself; it goes out once as the form is left, or as the app goes to the background, also from a saved draft that was opened and not changed.

## Correcting what was entered (#1613)

- **Saved searches.** Each search has Edit, for its name and its channels, in the phone sheet and the desktop table ([SavedSearches.tsx](../../mobile/src/redesign/give/SavedSearches.tsx)). A search with no channel reads "No messages, only shown in Alerts". WhatsApp is offered only when it can reach the dealer. Otherwise one line says why, and a saved WhatsApp choice can only be taken off. "Preview an alert" shows only when a search matches a car.
- **Profile.** Contact and Company say that TradeApp support changes the name, mobile number, email and VAT number, with a link to Support ([SupportNote.tsx](../../mobile/src/redesign/profile/SupportNote.tsx)). Banking and Address show Edit to managers only. On the invoice details a staff member edits their own fields and sees the manager's fields read-only. The server's rules are unchanged.
- **Security.** The recovery codes line says that Replace gives new codes.
- **Recon invoices.** The form keeps a deleted workshop on the invoice that names it, marked "(deleted)". No other invoice offers it.
- **Outside sale.** The buyer's card on the vehicle has **Remove buyer**. When it isn't possible, a message says what to do first.
- **Submit, Service step.** Tapping the picked warranty or plan answer again clears it. The draft, the new valuation and Edit send it as not answered.
- **Tests.** `savedSearches`, `redesignGive`, `redesignProfileScope`, `profileDetailsRetry`, `devicePush`, `webPushState`, `redesignSuppliers`, `reconManagement`, `outsideDealership`, `serviceIntervals` and `submitNextCar` in `mobile/__tests__/`.

## Advertising in Labs (#216)

The lazy [Advertising screen](../../mobile/src/components/AdminAdvertisingScreen.tsx) opens the campaign planner when the API reports campaign capacity. An older server falls back to legacy slots. [CampaignStudio](../../mobile/src/features/advertising/CampaignStudio.tsx) filters the loaded plans and flags overlapping dates locally. [PlacementPreview](../../mobile/src/features/advertising/PlacementPreview.tsx) renders a non-interactive sponsored card with synthetic surroundings. The admin can check compact and desktop layouts without visiting a dealer page.

[Commercial tools](../../mobile/src/features/advertising/Commercial.tsx) manage advertiser logos, rate cards, inventory and review. [Saved previews](../../mobile/src/features/advertising/SavedPreview.tsx) enable approval and the simulator visibility timer only after each supplied image has loaded. A missing image or logo keeps both blocked. [Simulator and reports](../../mobile/src/features/advertising/Simulation.tsx) cover eight placements with test-only events and local CSV export. The cockpit never follows a campaign link.

[Home](../../mobile/src/features/home/useHomeScreen.tsx) no longer requests the active list and its [tile data](../../mobile/src/features/home/content.ts) no longer bundles sample adverts. The [remaining section](../../mobile/src/features/home/sections/HomeRewardsAndMore.tsx) has no rotating advertising panel. The proposed locations have no dealer-side component, reserved space or tracking.

## A VIN the police assigned (#1632)

A VIN that starts with AAPV was given to the car by the police, because its own was missing or had been tampered with. [PoliceVin](../../mobile/src/redesign/PoliceVin.tsx) shows an amber **Police Assigned VIN** badge and a note that reports on this VIN may miss history recorded under the original one. It draws nothing for any other VIN, and never says the car was stolen, because the VIN alone does not prove that. The rule is `policeVin` in [vin.ts](../../mobile/src/utils/vin.ts), read from the VIN already on the page, so there is no extra request.

It is always in view: under the VIN on the owner's page (phone and computer), under Vehicle details on the desktop Give cover page, above the trade values on the phone's Give cover page, and at the top of a shared car's details. The help pages explain it.

## Revision history

| Date | Version | Change |
| --- | --- | --- |
| 2026-12-17 | #1284 | A screen whose code belongs to an older web version reloads once onto the current one. |
| 2026-12-17 | #1290 | Made Applications and Performance tabs of Accounts beside Dealer network. |
| 2026-12-17 | #1280 | Added make collections, profile feedback and the Waiting make menu. |
| 2026-12-17 | #1274 | Separated ranking from capped recommendation badges for Waiting. |
| 2026-12-16 | #1262 | Recorded the shared Meiya badge and how to keep the web index aligned. |
| 2026-12-16 | #1270 | Kept twelve makes per full page and reserved space for balloon movement. |
| 2026-12-16 | #1262 | Documented bubble layout, gesture handling and image loading. |
| 2026-12-16 | #1159 | Covered catalogue search, labels and optional tap sounds. |
| 2026-12-15 | #1159 | Documented the three-step picker and personalised Waiting order. |
| 2026-12-14 | 3.24.1 | Documented in-memory image reuse on dealer list refreshes (#586). |
| 2026-12-14 | 3.24.2 | Added list pagination, full-window controls and continuation failures (#586). |
| 2026-12-09 | 1.0 | Initial living reference; refresh with relevant changes |
| 2026-12-09 | 2.0 | Added technical implementation, settings, test and maintenance details |
| 2026-12-09 | 3.0 | Source-depth implementation, configuration, sequence/state and failure contracts |
| 2026-12-12 | 3.1 | Described the photo block on the dealer's own vehicle page (#874); only that section was re-verified |
| 2026-12-12 | 3.2 | Added the covers panel on that page (#884); only that section was re-verified |
| 2026-12-12 | 3.3 | Described the Give cover vehicle page on a computer (#877); only that section was re-verified |
| 2026-12-12 | 3.4 | Added the desktop sidebar, Give cover and Get cover tables, and mapped CoverList.tsx (#891); only that section was re-verified |
| 2026-12-12 | 3.5 | Described how a change is read again after a failed read (#914); only that paragraph was re-verified |
| 2026-12-12 | 3.6 | Web security check: hidden until a click is needed, and again after it (#929); only that paragraph was re-verified |
| 2026-12-12 | 3.7 | Documented compact desktop vehicle lists, identifier sorting and phone labels for live feed deadlines and amounts (#939). Verification covered the dealer vehicle lists. |
| 2026-12-12 | 3.8 | Added the owning dealer’s report options and preview flow in review (#940). Only this section was checked. |
| 2026-12-12 | 3.9 | Described how the next photo is fetched and shown (#943); only that paragraph was re-verified |
| 2026-12-12 | 3.10 | Documented the Home activity strip lifecycle and display states (#811) |
| 2026-12-12 | 3.11 | Added the dashboard, shared monthly summary, drill-downs and ticker controls (#941). Only this flow was inspected. |
| 2026-12-12 | 3.12 | Added the rule for a press callback on `<Link asChild>` (#949); only that sentence was re-verified |
| 2026-12-12 | 3.13 | Added Body panel editor and the panel pricing rules (#948). Only this section was checked. |
| 2026-12-12 | 3.14 | Documented the three Home action colours and focus treatment (#953). Only the action cards were checked. |
| 2026-12-12 | 3.15 | Added how a menu link reports its press (#952); only that sentence was re-verified |
| 2026-12-13 | 3.16 | Updated the dealer Home layout, My Covers shortcut, analytics and sidebar (#960). Checks covered Home and dealer navigation. |
| 2026-12-13 | 3.17 | Documented desktop Home spacing and the expanded Analytics fit check (#963). |
| 2026-12-13 | 3.18 | Verified sorting across the five dealer vehicle tables and documented the header controls (#956). |
| 2026-12-13 | 3.19 | Added how the app keeps a session alive and keeps an unfinished valuation (#714). Only that row was checked. |
| 2026-12-13 | 3.20 | Added how a save reports its result (#725). Only that row was checked. |
| 2026-12-13 | 3.21 | Added when the Market summary searches again and when it cancels (#921). Only that section was checked. |
| 2026-12-13 | 3.22 | Updated vehicle condition editor for #965. Review limited to this section. |
| 2026-12-13 | 3.23 | The sidebar lists the same links on Home as on every other page (#969). Only that row was checked. |
| 2026-12-13 | 3.24 | Added dealer sign-in panel (#398). Only this section was checked. |
| 2026-12-14 | 3.24.1 | Covered browser selection and sign-out notices (#71, #320). Source review limited to session handling. |
| 2026-12-14 | 3.24.2 | Described the restricted authenticator QR renderer (#911, #578). Review limited to mobile dependency controls. |
| 2026-12-14 | 3.25 | "Signed in as" and a Sign out icon in the sidebar, VIN reports in Settings (#974); Home keeps its `view` on a direct visit (#978). Only those two sentences were checked. |
| 2026-12-14 | 3.26 | Choosing another dealership clears the My Covers shortcut, and a dealer who gives no covers loses it on the way in (#978). Only those passages were checked. |
| 2026-12-14 | 3.27 | Initial dealership state (#962). Reviewed the changed contract only. |
| 2026-12-14 | 3.28 | Added the keyboard focus ring (#1003). Only this section was checked. |
| 2026-12-14 | 3.29 | Keyboard focus: links inside a sentence, and strips that move to show the focused chip (#1003). Only that section was checked. |
| 2026-12-14 | 3.30 | Trading Desk access on foreground (#990). Reviewed the changed contract only. |
| 2026-12-14 | 3.31 | Deferred administration modules (#989). Reviewed the changed contract only. |
| 2026-12-14 | 3.32 | Recon photos in vehicle details in review for #609. Scope limited to this change. |
| 2026-12-14 | 3.33 | Described client handling of busy responses (#361). Review limited to this section. |
| 2026-12-14 | 3.34 | Updated vehicle condition editor for wheel and mechanical findings (#1012). Only this section was checked. |
| 2026-12-14 | 3.35 | Added what the Vehicle step does when the list can't complete a car (#1019). Only that section was checked. |
| 2026-12-14 | 3.36 | Added “TransUnion logo” (#1025). Only that section was checked. |
| 2026-12-14 | 3.37 | Added “Car names” (#1020). Only this section was checked. |
| 2026-12-14 | 3.38 | The offer button's text (#1028). Only that row was checked. |
| 2026-12-14 | 3.39 | Added “Recon photos while loading a car” (#1029). Only this section was checked. |
| 2026-12-14 | 3.40 | Updated the Deals done filter and shared analytics read (#1017). Reviewed this section only. |
| 2026-12-14 | 3.41 | Cover confirmation in both condition editors (#873). Checked this change only. |
| 2026-12-14 | 3.42 | Documented shared inspection tabs and how marked parts are counted (#1027). Checked this section only. |
| 2026-12-14 | 3.43 | Updated condition confirmation and history wording (#873). Checked this section only. |
| 2026-12-14 | 3.44 | Aligned the report builder with saved offers including R0 (#1024, #1028). Reviewed this section only. |
| 2026-12-14 | 3.45 | Documented Detailing in the vehicle condition section (#1033). Reviewed this section only. |
| 2026-12-14 | 3.46 | Recorded desktop and phone editor layouts and read-only Valet (#1033). Reviewed this section only. |
| 2026-12-13 | 3.47 | Added group removal confirmation (#742). |
| 2026-12-13 | 3.48 | Dealer management centre (#745). |
| 2026-12-13 | 3.49 | Regional invitations and account settings (#748). |
| 2026-12-13 | 3.50 | Regional network performance (#751). |
| 2026-12-14 | 3.51 | Admin console navigation and refresh lifecycle (#1043). Only this change was reviewed. |
| 2026-12-14 | 3.52 | Added the admin-notifications feature and the scrolling cockpit menu (#866). Reviewed these two rows only. |
| 2026-12-14 | 3.53 | Incoming traffic on the service map (#1050). Review limited to this change. |
| 2026-12-14 | 3.54 | Stable wall inputs and webhook inspector (#1050). |
| 2026-12-14 | 3.55 | Security monitoring surface (#1053). Review limited to this change. |
| 2026-12-14 | 3.56 | Area ratings in the condition editor and the deal log (#1037). Only this section was checked. |
| 2026-12-14 | 3.57 | Installed dealer navigation, capture, cover review and outcome screens (#1062). Review limited to this change. |
| 2026-12-14 | 3.58 | Documented Back, draft reopening, queue position, focus changes and inactive cover labels after review of #1064. |
| 2026-12-14 | 3.59 | Checked the scan handoff, submitted valuation return path and filter position for #1064. |
| 2026-12-14 | 3.60 | Added the days in the live feed choice on Submit (#1063). Only this change was reviewed. |
| 2026-12-14 | 3.61 | Billing monitoring surface (#1066). Review limited to this change. |
| 2026-12-14 | 3.62 | Checked the desktop licence disc method picker and action states (#1071). Review limited to this change. |
| 2026-12-14 | 3.63 | Shared the phone dealer screens with installed PWAs and browser tabs. Documented the desktop boundary, hidden detail tabs and nested web dialogs (#1070). |
| 2026-12-15 | 3.64 | Recon part photos offer Take photo and Choose photo tiles on touch screens (#1076). Review limited to this change. |
| 2026-12-15 | 3.65 | Recon part photos: the photo library moved to a round button in the Add photo tile's corner on touch screens, replacing the second tile (#1076). Review limited to this change. |
| 2026-12-15 | 3.66 | Phone Covers received now pairs trade and retail, expands details in place and defers marketplace reads until requested (#1078). Review limited to this change. |
| 2026-12-15 | 3.67 | Title holders shown in the ownership timeline (#1087). Review limited to this change. |
| 2026-12-15 | 3.68 | Dealers can delete a saved draft after confirming (#1098). Review limited to this change. |
| 2026-12-15 | 3.69 | Share button, shared valuation page and the sign-in return to a car (#1092). Only this change was reviewed. |
| 2026-12-15 | 3.70 | Shared page: token after #, status rechecks, ended versus failed reads (#1092 review). Only this change was reviewed. |
| 2026-12-15 | 3.71 | Shared page fails closed: a failed or slow check hides the car, focus covers it until checked (#1092 review 2). Only this change was reviewed. |
| 2026-12-15 | 3.72 | Shared page: details removed, not overlaid, while checking; a focus during a pending check waits for it (#1092 review 3). Only this change was reviewed. |
| 2026-12-15 | 3.73 | My Valuations opens on In Progress (#1093). Review limited to this change. |
| 2026-12-15 | 3.74 | Documented the shared Operations header, wall selection and tab restoration (#1082). Review limited to this change. |
| 2026-12-15 | 3.75 | Phone car page: no Deal log, Share takes its place; Share this car sheet fits narrow phones (#1106, #1107). Only this change was reviewed. |
| 2026-12-15 | 3.76 | Updated the read-only gallery, dealer contact, introduction playback, cover action and WhatsApp invitation (#1109). Review limited to this flow. |
| 2026-12-15 | 3.77 | Share link end taken from the server in WhatsApp and email; content-hashed, year-cached intro media; folded sections keep test IDs (#1109 review notes). Only this change was reviewed. |
| 2026-12-15 | 3.78 | My Valuations Edit and Submit in edit mode with the cover confirmation (#1117). Only this change was reviewed. |
| 2026-12-15 | 3.79 | Delivery log names the cover and feed emails and the dealer-switched-off reason; Profile lists the new feed switch from the server (#1130). Only these rows were reviewed. |
| 2026-12-15 | 3.80 | Notifications Templates tab (#1130). Only this row was reviewed. |
| 2026-12-15 | 3.81 | Profile notification choices per channel (#1130). Only this row was reviewed. |
| 2026-12-15 | 3.82 | Following email switches in Profile (review of PR 1140). Only this row was reviewed. |
| 2026-12-15 | 3.83 | Profile switch replies taken per switch; a failed email change follows push again (re-review of PR 1140). Only this row was reviewed. |
| 2026-12-15 | 3.85 | Admin car page: one page with seven tabs and a values panel, lazy Documents and History (#1126). Only this change was reviewed. |
| 2026-12-15 | 3.86 | Admin car page review round: the dealers' TransUnion rule, Look up again, lookups on demand, cover and panel-photo states, closed feed, panel recon (review of PR 1136). Only the car page section was reviewed. |
| 2026-12-15 | 3.87 | Admin car page second review round: the car read again after Look up again, `no_price`, padded M&M codes (review of PR 1136). Only this paragraph was reviewed. |
| 2026-12-15 | 3.88 | Look up again takes the estimate dealers see from the answer, not a car read (third review of PR 1136). Only this paragraph was reviewed. |
| 2026-12-15 | 3.89 | Focus ring on framed fields (#1132). Only this section was reviewed. |
| 2026-12-15 | 3.90 | Framed-field focus rule added by the app, not the loading page (review of PR 1134). Only this section was reviewed. |
| 2026-12-15 | 3.91 | Cockpit secrets register screen and panel (#1163). Only this section was reviewed. |
| 2026-12-15 | 3.92 | Secrets register panel: drafts pinned to their revision, no retry after a conflict, failed re-read shown, one request per save (review of PR 1165). Only this section was reviewed. |
| 2026-12-15 | 3.93 | Admin backup console (#1168, scoped review). |
| 2026-12-15 | 3.94 | Added “TransUnion lookups by M&M code” (#1120, #1121). Only that section was checked. |
| 2026-12-16 | 3.95 | “TransUnion lookups by M&M code”: the admin card is #1126's `tuCard`; the old right rail is gone (second review of PR 1122). Only that paragraph was checked. |
| 2026-12-16 | 3.96 | “TransUnion lookups by M&M code”: “Found by” from `tu_values_found_by`, unknown for older cars; codes are 6 to 8 digits in the app (third review of PR 1122). Only that paragraph was checked. |
| 2026-12-16 | 3.97 | “TransUnion lookups by M&M code”: the Valuation card and the lookups list never assume the VIN (#1182). Only that paragraph was checked. |
| 2026-12-16 | 3.98 | Desktop admin navigation, queue, month data and read-only rating filters (#1193). |
| 2026-12-16 | 3.99 | Review of #1195. Corrected the register path, breadcrumb, typography and offer aggregate wording in the cockpit sections. |
| 2026-12-16 | 3.100 | Web startup through the bound origin (#1196, scoped review). |
| 2026-12-16 | 3.101 | Bounded desktop badge refresh across navigation (#1199). |
| 2026-12-16 | 3.102 | Market cards and explicit site links (#1203, scoped review). |
| 2026-12-16 | 3.103 | Phone vehicle opening and gallery behaviour (#1230). |
| 2026-12-16 | 3.104 | Preparing the next phone feed car and retaining the selected image (#1237). |
| 2026-12-16 | 3.105 | Idle preparation and session-scoped thumbnail reuse (#1237, #1240). |
| 2026-12-16 | 3.106 | Reserved Waiting capacity and per-list image keys (#1240 review). |
| 2026-12-16 | 3.107 | Backup overview layout (#1243) and phone navigation and direct entry to monitoring consoles (#1244). |
| 2026-12-16 | 3.108 | Updated the web build and media origin (#1174). |
| 2026-12-16 | 3.109 | Phone car page and shared phone pieces: opening sections animate (Reveal), the reference names the page, no Offer history on the phone, status on the photo with four vehicle facts, the TransUnion mark on figures, Home shortcut colours, and WhatsApp contacts (#1214 to #1221), the browser call choice, and the desktop car page columns (#1228); the TransUnion value lookup scans the disc (#1231); the reference is no longer repeated under the photo (#1241), nor mileage and condition in the meta line (#1242). Only those paragraphs were checked. |
| 2026-12-16 | 3.110 | Home worklist error in plain words (#407), not-found page (#415), Scan camera wording (#417). Only that section was checked. |
| 2026-12-16 | 3.111 | Reveal turns back smoothly when reversed (#1214); a partial disc scan never pairs two cars in the TransUnion value lookup (#1231). Only those two paragraphs were checked. |
| 2026-12-14 | 3.112 | Adding a dealership from the directory (#1049). Only this section was checked. |
| 2026-12-14 | 3.113 | Added “Regional reporting in the dealer design (#972)”. Only this section was checked. |
| 2026-12-16 | 3.114 | Added “VIN match warning (#1044)”. Only this section was checked. |
| 2026-12-16 | 3.115 | VIN check sends the selected dealership and the accepted quote (#1044 review). Only this section was checked. |
| 2026-12-16 | 3.116 | One dealership for the lookup, the VIN check and the submit; only a model warning is per quote (#1044 review). Only this section was checked. |
| 2026-12-16 | 3.117 | A VIN check that couldn't answer is told apart from one that found nothing; an accepted warning carries over only for the same evidence (#1044 review). Only this section was checked. |
| 2026-12-14 | 3.118 | Added “A dealership's cars for a regional manager (#1054)”. Only this section was checked. |
| 2026-12-16 | 3.119 | Key-term tooltips on Trade value, Retail value, Valuation, Match, Covers and Leaves feed in (#726). Only this section was checked. |
| 2026-12-16 | 3.120 | Dealer deal outcomes and vehicle screens no longer show or use a buy-in or profit; the Deal outcomes report shows the recorded value (#833). Only this change was checked. |
| 2026-12-16 | 3.121 | Key-term tooltips after the on-screen check: heading tips open over the rows, a phone tap keeps an ⓘ open, no ⓘ on the phone feed card's three figures (#726). Only that section was checked. |
| 2026-12-16 | 3.122 | Admin Submissions queue and Overview by the car's state; old cockpit styles removed (#1126). Contact support from the cover-agent note on Home (#408). Only those sections were checked. |
| 2026-12-16 | 3.123 | Admin queue review: the trade value that stands now, and partial counts said to be partial (#1126). Only that paragraph was checked. |
| 2026-12-16 | 3.124 | Admin queue second review: empty tab or search scoped to the counted cars; old-server trade fallback uses latestNoPrice (#1126). Only that paragraph was checked. |
| 2026-12-16 | 3.125 | Caught errors in the app are reported or explained, with a test (#323). Only this section was checked. |
| 2026-12-17 | 3.126 | Help content row: the help centre covers the features added since 14 Dec (#1278). Only that row was checked. |
| 2026-12-17 | 3.127 | Alert centre and a switch for every push (#449, #1282). Only this section was checked. |

## External dealer confirmations (#991)

Dealer managers reach External dealers through Settings on desktop and More on phones. Both screens use the shared directory and editor in ExternalDealers.tsx, keyed to the signed-in user and current dealership. The outside selection and review live in useOutcome so changing viewport preserves the chosen buyer. The guest page uses a small independent HTML document with no account context.

Under All dealerships the vehicle passes its own dealership to the buyer status card and sale sheet. The directory discards results from a previous dealership on a switch. The standalone directory and report still require a single dealership. [Vehicle scope tests](../../mobile/__tests__/outsideDealership.test.tsx) cover the two reads, sale actions and switching.

Covers received on the vehicle page, desktop and phone, lists external covers among the others, marked External with their status (#1478). useVehicleScreen adds them to that page's count, and a confirmed one to its highest cover. On desktop, Cover history moved from the heading to the panel's foot to make room for Add external cover. [useExternalCovers](../../mobile/src/redesign/vehicle/useExternalCovers.ts) reads them once after the car's covers load, for managers only, and again after a change or a live signal. It never polls. The add and edit sheet reuses the buyer fields of ExternalDealers.tsx, and Deal Done's buyer list offers the same covers.

The covers received are asked for together with the car, from the address, not after it (#1444, [useVehicleData](../../mobile/src/features/vehicle/hooks/useVehicleData.ts)). They belong to that car, user and acting dealership: a change of any of them cancels the read and drops its answer. When the car's own read fails, the covers go with it, and a retry asks for both. Photos, reports and external covers still wait for the car, so a link to a car that is gone costs two refused reads and no more.

See the [outside sales reference](../modules/outside-sales.md) for the state transitions, controls and test evidence.


### Standard vehicle photo quality gate (#1347)

[The shared submission hook](../../mobile/src/features/submit/hooks/usePhotosAndRecon.tsx) resolves the image source once for all six standard views. The [condition step](../../mobile/src/redesign/submit/StepCondition.tsx) offers camera and gallery on phones and a file picker on desktop. Gallery and file uploads go straight to staging after ordinary image processing and session/form checks. Replacing a slot cancels its pending camera check and clears its verdict even for identical bytes. New camera shots require landscape. Native uses picker dimensions and web/PWA [photo quality](../../mobile/src/features/submit/photoQuality.ts) checks displayed dimensions and a bounded canvas sample. Rejected shots get retake advice and leave the previous image in place. Restored and evidence photos remain outside these checks. See [media architecture](media-architecture.md).


### Ava on the Condition step (#1450)

The [shared panel validator](../../mobile/src/features/submit/options.ts) blocks submission while a description or detailing note still contains a numbered reminder (#1556). The tyre editor exposes existing Other descriptions. When a named entry needs clarification, [merging](../../mobile/src/features/submit/guidedInspection.ts) preserves its original amount and lists a conflicting proposal with its own price. A number from a separate recording cannot establish identity.

The browser requests [local speech cues](../../mobile/src/features/submit/inspectionVoice.ts) with the audio session (#1556). It builds a session-only lookup for complete guide statements, tolerating accent marks and punctuation between a prefix and section. A late fragment from an earlier dealer turn leaves an unfinished guide sentence intact. A fresh interruption or missing timing clears the partial cue. Note-Taker receives closing phrases only. The original words remain available for review while English findings populate the form. Numbered descriptions from an earlier dictation cannot identify a new accessory. The section and Finish buttons remain available if a spoken cue is missed.

[GuidedInspection](../../mobile/src/redesign/submit/GuidedInspection.tsx) opens in the dealer’s preferred voice mode. Opening the panel does not start the microphone. The notice before starting explains the private recording. Guided assistance moves through five sections ending in Detailing. Note-Taker lets the dealer dictate freely. A section cue changes progress, and an explicit finish ends the whole conversation. Neither mode opens a camera or waits for a picture.

The browser keeps the conversation in memory and sends it once for extraction when the dealer finishes. [Merge logic](../../mobile/src/features/submit/guidedInspection.ts) rechecks current observations before updating the normal form. A manual price, note or panel photo survives the merge. If a specific accessory has no condition, the dealer can edit a short Other description on its named part or a separate item. An interrupted voice session does not automatically submit the car. The wizard’s ordinary review remains available.

The [recording controller](../../mobile/src/features/submit/useInspectionAudio.ts) keeps encoded audio out of the form payload. Drafts and submissions carry references. [Playback](../../mobile/src/redesign/vehicle/InspectionAudio.tsx) is on demand in Condition and on the owning vehicle’s Recon view. [Private recording lifecycle](../modules/inspection-recordings.md) covers the session boundary, costs and retry rules.

### Camera checks

New camera shots that exactly match another slot are flagged locally before a paid check. Uploaded images can repeat across slots without warnings. Near-duplicate images are not detected. Voice negotiation and cleanup are bounded, but browser audio behavior and sideband supervision during network loss still need device and fault-injection tests.

Both modes share [useStandardPhotoChecks](../../mobile/src/features/submit/hooks/useStandardPhotoChecks.ts). Standard is the existing form; live is optional voice and condition proposals. Candidates remain outside accepted photos and uploads until a one-at-a-time, latest-per-slot view-check queue resolves. Results are fenced by auth generation, form epoch and photo identity. The same slot/image is not automatically retried; bounded attempt history, server cache and quota protect cost. A warning or outage never blocks submission. No desktop/native semantic-check changes. Device timings and review remain outstanding.


[AVA controls](../../mobile/src/features/admin-ava/AdminAvaScreen.tsx) show administrators platform capacity and activity today or over seven or 30 days. The dealer [feature store](../../mobile/src/features/ava/settings.ts) shares one request across subscribers and hides tools while access is unknown. Switching accounts invalidates the current snapshot. The form can check inconsistencies locally, suggest a saved part for a matching Other condition and open searchable bookmarks during authorised recording playback.


CI follow-up: browser autoplay refusal and malformed voice events keep bounded connection/manual fallback; failed optional feature discovery leaves the ordinary form or accepted photo available. The mobile inspection test files import the existing Jest globals explicitly, and the API reference lists the four new signed-in routes. No runtime quota, provider or deployment changes in this CI correction.

Non-phone-web photo controls keep their existing picker argument contract; only phone web passes the explicit semantic-check flag. Capture lifetime tests cover the quality gate and rejected images without changing the real picker or upload behaviour. The dark exposure cutoff is calibrated conservatively against synthetic textured scenes; see media architecture.

Inspection lint follow-up: guide controls are a top-level React component whose event handlers perform session/voice actions only after a press. The photo-check queue synchronizes its current image snapshot in a layout effect after commit, rather than mutating a ref during rendering. The explicit capture path still updates the queued photo immediately. No new requests, changed thresholds, or new permissions.


### Confirmed non-vehicle rejection (#1353, proposed)

On development phone web/PWA, new standard photo candidates stay in the bounded in-memory check queue after local quality validation, outside the accepted draft and upload staging. The dealer can continue condition work and capture other slots. A confirmed `not_vehicle` result rejects the candidate (no slot replacement, no original upload); a prior accepted image stays in place. A repeat of a rejected JPEG digest in the same form is rejected locally without another paid call, even for another slot. Exact duplicate candidates also reject before paid processing. Other angle/framing warnings, uncertain responses and provider outages remain advisory/manual fallback as before; the gate is not proof of vehicle identity and is not a server-side integrity guarantee. The normal validation refuses advancement/submission while a candidate is pending or a required slot remains empty. Draft saving includes accepted photos only. No automatic retries, no analysis of restored photos, and no changes to desktop/native or evidence capture. Device tests and provider accuracy remain unverified.

Review correction (#1353): a superseded request does not create a cached unavailable verdict; a later explicit retake is checked again. A completed verdict may be retained within the same form/auth scope even if the slot was replaced, so a confirmed non-vehicle digest remains blocked. No automatic retries. Each slot retains at most 24 completed distinct decisions; once full, new unverified candidates use the existing manual-review fallback, as do genuine provider outages. This is not fail-closed validation when the service cannot verify a photo. Queue work is serial (each provider request has a 32-second deadline), so rapid captures may wait for earlier candidates; other condition work remains usable. A small copy leaves the device for processing, disclosed before capture.

Confirmed non-vehicle feedback takes precedence over all advisory issues and uses fixed wording that distinguishes the rejected new candidate from any retained accepted photo. Duplicate feedback likewise identifies the rejected replacement (#1353).

### Voice readiness and interruption

The [transport](../../mobile/src/features/submit/inspectionVoice.ts) starts with microphone audio and optionally negotiates a send-only camera track. Camera capture requires a separate tap and current server permission. It distinguishes a blocked microphone, a cancelled connection, an autoplay restriction and an unconfirmed closure. Both modes hold microphone input until the server acknowledges readiness. A silent time-of-day instruction can precede the first turn. The dealer may say “Hi” or start dictating. Profile controls the greeting name, language, pace, confirmation detail and mode through the [account settings](../../mobile/src/redesign/profile/InspectionAssistantSetting.tsx). Recon shows the availability check each time the card appears and offers a mode choice before Start. A slow account refresh leaves the device mode usable. Start remains available during a mode save. Selecting the saved mode again skips the write. The notice keeps the mode chosen at opening, or the first available mode after an availability retry. A failed save keeps the temporary choice across steps and Profile offers a retry if the other settings cannot load (#1634). The pre-recording notice describes shared name and car labels. From the Start tap until the session ends it holds the browser's screen wake lock, so the phone does not lock while Ava listens (#1486). The browser drops the lock when the page is hidden, and the transport asks for it again on return. A refusal is ignored: the session continues and the phone may lock. A microphone grant does not imply that the speaker can play audio. Test both on phones.

The form tracks its own lifetime and the sign-in generation. Leaving the session tears down the connection, while hiding the app stops the microphone. A stale result cannot populate a replacement form. The [inspection reference](../modules/inspection-assistance.md) describes the extraction and retry limits.


### Retired extras entry (#1372)

The shared phone/desktop vehicle-loading step no longer renders Extras Fitted chips or Other extras, and the submission sidebar and recap no longer show the retired entry. Existing extras fields remain in draft hydration and submission compatibility so editing or resubmitting a historical car does not erase its recorded details; server validation is unchanged. No new requests or schema changes.

Since 28 December 2026 (#1586) no car screen shows them either: the dealer's Condition & recon ([ReconTab](../../mobile/src/redesign/vehicle/Tabs.tsx)), Give cover ([DetailSections.tsx](../../mobile/src/redesign/give/DetailSections.tsx)) and the cockpit's Vehicle tab. What older cars recorded stays stored.


### Desktop Give Cover valuation context (#1374)

The full desktop Give Cover detail places the source wordmark or estimate/unavailable indicator, reference update date and new list price in the cover panel above trade and retail values and below the cover input. The gallery footer retains the Reports button. Existing offers and read-only detail states retain the same reference context. Phone and expanded feed-row layouts are unchanged; no pricing, provider or request changes.


### Condition rating blocks (#1375)

The vehicle loading condition step uses four equal non-wrapping blocks for Overall condition and each area, with a mint selected state and a tick. Area ratings support Poor (3), Fair (6), Good (9), and Excellent (10). Stored 7–9 remain Good and 10 is Excellent. Overall Excellent suggests 10 in each area.

### Inspection corrections and phone review (#1385)

[StepCondition](../../mobile/src/redesign/submit/StepCondition.tsx) updates empty areas and suggestions from the current visit only. Tapping a rating protects it even if it matches the suggestion. Reopening the step or loading a draft treats all existing scores as deliberate. Reset all ratings replaces them with the current preset after confirmation. The gallery targets on standard and part photos are 44 pixels across, separate from the camera label.

[Vehicle checks](../../mobile/src/features/submit/vehicleErrors.ts) supply the same ordered errors to the submission guard and [vehicle controls](../../mobile/src/redesign/submit/StepVehicle.tsx). Continue and final submission mark every invalid vehicle field and focus the first. Correcting a value clears its message without moving focus. A typed year needs four digits, registration is limited to 20 characters and the existing VIN and catalogue checks still apply.

Required fields keep a visible asterisk. The browser exposes the required state separately while native controls say “required” in their accessible name. Continue and final submission both wait for [pending checks](../../mobile/__tests__/pwaCameraScope.test.tsx), including retakes where the previous photo remains in the slot.

On a phone, [PhoneReview](../../mobile/src/redesign/submit/Frame.tsx) recaps vehicle identity, mileage, service, ratings and photo count directly on the last step. An unseen vehicle shows inspection pending and the photo count, without hidden answers. Edit returns to the relevant step. The forward button validates that step and returns to review. Submission still checks every step. No new requests, stored fields or dependencies. Regression tests cover [manual and resumed ratings](../../mobile/__tests__/conditionQuestionGrouping.test.tsx), [vehicle feedback](../../mobile/__tests__/redesignVinRaw.test.tsx) and [phone edits](../../mobile/__tests__/nativeCapture.test.tsx).


### Simplified tyre entry (#1377)

In the shared tyre editor, the only new condition choices are No damage and Needs replacing. Tread depth is not an input; recon cost remains optional and tyre/rim amounts remain separate. Rim, mechanical and other part controls are unchanged. Historical detailed tyre findings and measurements still display and survive unrelated or cost-only edits; an explicit condition selection can replace the previous condition. Server validation and stored records retain the legacy vocabulary and measurements. The inspection guide does not ask for tread depth; volunteered observations remain valid. No migration or additional request.


### Swipe-to-dismiss toasts (#1378)

The shared toast views on phones accept deliberate upward swipes on the popup only. A gesture must be predominantly vertical and reach 44 logical pixels before dismissal; a second touch cancels eligibility. The existing tap or close action, timeout and reduced-motion behaviour remain. The timeout pauses while a swipe is captured. The gesture dismisses only that local toast ID, never Alerts history, and makes no requests. Desktop web retains its existing interaction.


### Dealer control design standard (#1381)

The dealer interface shares `CONTROL` in `redesign/tokens.ts` for mint selected states, gunmetal unselected surfaces, contrast text and a 10px corner radius. `Btn`, `Chip`, `Seg`, `Toggle`, `TabsBar`, condition rating blocks, submission checkboxes and phone counted filters use this palette. Existing semantic danger, warning, information and report accents, disabled states, status badges and circular icon-only controls are retained. Single-row segments use equal flexible widths and wrap labels inside blocks instead of clipping text; long or dynamic filter lists can wrap or scroll. Cover duration uses one row with the same option IDs and selection behaviour. Custom report filters, VIN report choices, outside-sales tabs, report inclusion toggles and learning preferences align with the shared controls. Phone and desktop share the standard without new dependencies or requests. The Operations, Security, Billing and Backup NOC controls retain their separate styles; no NOC source or theme changes. Future dealer choice controls should reuse the shared primitives instead of introducing independent pill styling. Runtime visual regression and CI remain required.

### Private TradeApp Cover Certificate (#1379)

The Give Cover mobile/PWA and desktop detail screens use a server-owned `can_download_certificate` flag. The locked certificate button cannot fetch a PDF before cover placement. An eligible explicit download uses authenticated guarded delivery, not the Trust Report preview or a public URL. Native installed app sharing is deliberately disabled for certificates; use the signed-in mobile browser. Owner-side report controls remain unchanged.


### Condition question grouping (#1376)

Each conditional answer in the shared Get Cover condition form stays inside its parent question's grid cell: Paint repair quality immediately follows Evidence of paint work, and Type of damage immediately follows Previous accident damage. The grid stacks those groups on narrow phones and places them side by side on wider mobile and desktop screens. Each follow-up is independently visible only when its own answer is Yes. The vehicle condition detail rows already group their dependent fields; no duplicate implementation is added. This changes rendering only; options, state setters, draft/submission validation and API contracts remain unchanged. Regression coverage checks each combination and both column arrangements; physical-device/browser verification remains pending.

### Home TransUnion lookup mark (#1382)

The mobile Home lookup tile in `DealerDashboard.tsx` reuses the existing monochrome `TransUnionMark` from `TransUnionLogo.tsx`, white on the existing dark gold tile. Its icon occupies the same height as the other two action tiles. The desktop already uses the full wordmark, which is unchanged. No asset fetch, new dependency, paid call or navigation change. The Home regression checks the logo and existing lookup action; CI and device verification remain pending.

## This device push line (#1386)

The dealer Profile's Notifications card (`redesign/profile/cards.tsx`, phone and desktop) opens with a "This device" line from [`DevicePush.tsx`](../../mobile/src/redesign/profile/DevicePush.tsx), on the web only. The per-alert Push switches below it only choose which alerts a dealer wants; they never registered the browser. Before #1386 the only way to register a dealer's browser was the "Get notified on this device" banner (`pwa/PwaBanners.tsx`), which stays hidden while the install banner shows and for 30 days after Not now, so a dealer could see Push switched on while no device was registered. The line reads `webPushState()` when Profile opens and again whenever the page becomes visible (back from the site settings): on (green, which needs a live browser subscription as well as the stored device token), with **Turn off** (#1613), not yet or turned off here (Turn on, which calls `enableWebPush()` from the tap so the browser may ask), blocked (how to allow it in the site settings), or unsupported (on an iPhone or iPad, add TradeAPP to the Home Screen first). When web push is switched off on the server the line is hidden. No server change, no polling; the public key request is the existing cached one. The banner, this line and the staff Profile turn push on through the same `turnOnPush()` (#1499): a failure is reported, the person is told, and Turn on stays. Being turned off here is kept in the browser's own storage. When the browser can't store it, the device is still released and the person is told that notifications may come back at the next start. When it can't be cleared, Turn on fails and says so, rather than being undone at the next start (#1613). Tests: `devicePush.test.tsx`, `webPushState.test.ts`.

### Open-top cars as site models (#1397)

WeBuyCars files open-top cars under models of their own ("E Class Cabriolet", "Cooper Convertible"); its plain "E Class" holds none. `siteNames` in [liveListingsNames.ts](../../mobile/src/features/vehicle/liveListingsNames.ts) first takes the site's own name for the car ("E CLASS" -> "E Class", see [each site's own names](integrations-architecture.md#each-sites-own-names-and-wording-1582)), then, when the derivative says Cabrio, Cabriolet or Convertible, uses "<model> Cabriolet" or "<model> Convertible" if the catalogue has that exact name ("E 220d CABRIOLET" -> "E Class Cabriolet"). Coupe, sedan and estate words (and multi-word bodies such as Gran Coupe) keep the plain model: on 20 Dec 2026 WeBuyCars' "C Class Coupe" and "C Class Sedan" held older cars while current coupes and sedans sat under plain "C Class". It is still one search per site; only the model sent changes. The server reuses the names the app searched with, so its estimate follows.

### Home lookup: mileage and a model when the VIN is unlinked (#1399)

The Home **TransUnion value lookup** ([TuLookupSheet.tsx](../../mobile/src/redesign/home/TuLookupSheet.tsx)) now asks for the mileage with the VIN and plate, as Get Cover does; the values shown are the guide price, not adjusted for the kilometres (#1595); the typed mileage survives a disc scan of the same car, or of a blank form, and is cleared for another car; a scanned VIN that differs from the typed one always means another car, whatever the plate (`afterScan`). When TransUnion can't link the VIN (MSG039, "no vehicle code linked"), the sheet shows year, make, model and derivative from our own catalogue (`/api/vehicles/options`, the lists and cache Get Cover uses, `loadOptions` in `useCatalogue.ts`) and **Look up by model** asks again with the chosen derivative's M&M code. The server already handles a code with the VIN (#1120): it reuses the VIN's stored "no car" for the same VIN, plate and mileage and goes straight to the code, so this is one more TransUnion call, only for an unlinked VIN. The sheet also asks for the year of production (#1499), because most makers' VINs don't say it: the lookup is sent only with a four-digit year, **Look up by model** starts from it, and a disc scan of another car clears it with the mileage. The admin phone's [lookup](../../mobile/src/components/home/TuValuesGuideModal.tsx) asks for the year and the mileage too. A derivative the list gives no single code for (`derivative_mm_codes` leaves out names with several) also asks for fuel and gearbox, which narrow it; if a code still isn't unique the sheet says to load the car through Get Cover, and never guesses one. A list that fails to load shows **Try again**. While the model lookup runs, New lookup is held and the picks stay on screen, so a failed lookup keeps them; a reply that arrives after New lookup or Close is ignored. The model lists are free. Tests: `tuLookupModel.test.tsx`, `redesignHome.test.tsx`.

### Car pages: a bottom action bar on the phone (#1399)

On phones, [ActionBar](../../mobile/src/redesign/TabBar.tsx) replaces the dealer tabs on both vehicle detail pages. [Covers received](../../mobile/src/redesign/vehicle/VehicleMobile.tsx) shows Back, Deal Done, No Deal and More when the owner can record an outcome. [Give cover](../../mobile/src/redesign/give/AppDetail.tsx) shows Back, Decline, Place cover and More when all actions are available. Decline (#1408) acts immediately and appears only when the vehicle is eligible. Place cover scrolls to the price box. Both pages retain Back and More when the other actions are unavailable. The bar reserves space for the home indicator.

More (#1406) uses the same [menu](../../mobile/src/redesign/MoreApp.tsx) as Home. It scrolls above the existing vehicle buttons. The car stays mounted behind the menu to preserve scroll position and unfinished input, with its controls hidden from interaction. Tap More again or Back to return to the car. Other enabled vehicle buttons close the menu and perform their usual action. Give cover checks for pending submissions before navigating away or signing out. The [list](../../mobile/src/redesign/give/GiveMobile.tsx) handles a modal back request by dismissing More first. Desktop is unchanged.

### Trust Report reports to include (#1479)

The [Trust Report builder](../../mobile/src/redesign/vehicle/OwnerTrustReport.tsx) adds a "Reports in this Trust Report" panel after Readiness.

- **Rows.** Accident, Tyres and recall analysis, Ownership, Spec data, Finance history and Service history, each with the shared switch.
  - A report the car can't have is disabled, with its reason in place of its description.
  - A report the car has is ticked, with "Included in this Trust Report". Switched off (#1649), it reads "Left out of this PDF" and its code goes to the PDF route as `leave_out`. The choice lasts while the builder is open and is never stored.
  - One on its way is ticked and locked, with "On its way".
  - **Run all** ticks every open row and switches every report the car has back on.
- **No prices.** The panel shows none.
- **Generate.** With ticks, the button reads "Order and generate PDF". It posts the ticks, refreshes the car and its ownership wait, and opens the preview only once nothing is arriving and nothing failed.
  - A row's error shows under it, in the server's words.
  - While a report is on its way, the builder says so and keeps Generate disabled.
  - An ownership order that isn't confirmed says so in its row (#1499).
- **Reads.** The panel reads `GET …/trust-report/sections` when it opens and when the history wait changes. Opening it never orders anything. While a tyres and recall analysis is being made, it polls that small read every 20 seconds, at most 45 times.
- **Unchanged.** Purchase Offer and Covers Received are unchanged.
- **Test.** `redesignMyCarResize.test.tsx`, "orders the ticked reports (Run all)…".

### Trust Report badge wording (#1403)

The Give cover "Trust Report on file" badge ([TrustReportBadge.tsx](../../mobile/src/redesign/give/TrustReportBadge.tsx)) carries its explanation as the web tooltip and the accessibility label: "The dealership that loaded this car has a full Trust Report for it. Give cover to unlock your private Cover Certificate." It used to say the dealership "generated" the report, which dealer wording may not say.
