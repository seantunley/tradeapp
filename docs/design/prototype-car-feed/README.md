# Car Feed prototype: the dealer portal's visual contract

A clickable HTML/CSS/JS prototype of every dealer screen, on sample data. On 7 December 2026 the owner adopted its look and screens for the dealer portal (#474). Engineering re-skins the app to it (#476) and rebuilds the screens to match (#477–#485).

It is a local development reference: it isn't deployed anywhere, and its screens carry no prototype label, so screenshots compare cleanly with the app.

**Two contracts:**
- **Visual (this folder):** layout, type, colour, components, wording and screen flow. `DESIGN.md` is the design system.
- **Behaviour, data, permissions and security (the backend and current app):** the API, auth, roles and every business rule, plus the owner's recorded decisions. Where the prototype and the app disagree on behaviour, the app and those decisions win.

## Run it

From the repository root:

```
cd docs/design/prototype-car-feed
python tools/serve.py . 8765
```

Then open http://127.0.0.1:8765/?demo#home. Any static server works; this one turns caching off and listens on 127.0.0.1 only. Never deploy this folder to a production origin.

- `?demo` opens any screen signed in. The sign-in form accepts anything; it holds sample values only, sends nothing, and opts out of password-manager autofill and saving. Sample addresses use `example.com`.
- **Reset:** the prototype keeps its state in the browser's localStorage under one key, `tradeapp-carfeed-v3`. Remove just that key (DevTools → Application → Local Storage, or `localStorage.removeItem("tradeapp-carfeed-v3")` in the console), then reload.
- **Day mode (#521):** Profile → Appearance switches between Night (the default) and Day. The choice is kept under its own key, `tradeapp-theme`, so a reset keeps it. Add `&theme=light` to the address (for example `?demo&theme=light#home`) to open Day mode for that visit only. Car photos and the camera stay dark in Day mode (DESIGN.md, Day mode).
- **Demo clock:** "now" is fixed at 6 December 2026, 21:00 (`TODAY` in `data.js`), so every "2h ago" and "left in the feed" is reproducible.

Routes: `home`, `since`, `scan`, `submit/<step>` (once a submission is started from Get cover), `submitted`, `give`, `cover/<id>`, `submissions`, `car/<id>`, `history`, `history/given`, `vin`, `profile`, `support`, `more`, `signin`, `request`, `forgot`, `why`, `privacy`.

Sample cars: TA-24817 (ready to sell, 3 covers), TA-24830 (4 covers), TA-24788 (sold), TA-24860/TA-24861 (to give cover on). TA-24849 is a car you covered that has left the live feed, so it's read-only.

## Mock vs real

| In the prototype | Status | In the app |
|---|---|---|
| Cars, plates, VINs, dealers, phone numbers, amounts | Sample data, made up | From the API |
| Support contacts in Help (WhatsApp, phone, email) | **Real TradeAPP support details**, copied from the app | Same |
| Call / WhatsApp / email buttons | Inert: they show a message instead of dialling | Real links |
| Sign-in, passwords, passkeys, password rules | Mock: no authentication anywhere | Real auth; don't copy the mock rules |
| Covers, Sell to, Decline, No deal, buy-in | Mock state in the browser | API, following #454 / #455, #460–#463 and the owner's rules |
| Live feed window (14 days), covers with no timer | Mirrors the owner's rule (#454) | Server decides (`can_place_cover`) |
| TransUnion values, Valuation PDF | Sample figures | From TransUnion via the backend |
| Live listings (AutoTrader, WeBuyCars) | Sample listings; Cars.co.za links out | From the stored listings |
| VIN reports | Sample reports; ordering only adds a row | Real orders (paid suppliers) |
| Recon estimates, recalls, condition text | Illustrative only | From the backend or not shown; don't copy |
| Market and Industry news (Home) | Sample figures and headlines | **No source yet.** The owner decides before they ship (#477) |
| Rewards | Off (#440) | Off unless the server switches it on |
| Photos | Stock (see `ASSETS.md`) | Dealer photos |

## Acceptance checklist for each screen PR (#476–#485)

- [ ] Prototype and app screenshotted side by side at 1440×900, 1280×720 and 390×844. Every difference is listed and fixed.
- [ ] Both themes: the side-by-side screenshots are taken in Night and in Day.
- [ ] Desktop: no page scroll; lists scroll inside their own bordered block; nothing clips from 1000px wide up.
- [ ] Phone: nothing is hidden behind the tab bar or the sticky bars.
- [ ] Keyboard: everything is reachable with Tab; a visible focus ring; the Skip to content link works; dialogs trap focus and close with Esc. Home and Give cover tables also move with J/K and open with Enter.
- [ ] Screen readers: buttons and inputs are labelled; tabs use `role="tab"` and `aria-selected`; toasts and live counts are announced.
- [ ] Reduced motion: the gauge needle and sticky bars don't animate.
- [ ] Copy: no AI wording; no data-source names except TransUnion, AutoTrader, WeBuyCars and Cars.co.za; no fees.
- [ ] Behaviour tested against the real API, auth and permissions, not the prototype's mock state.

## Checks

The checks need Python with Playwright (`pip install playwright` and `playwright install chromium`). Start the server as above, then run them from the same folder (`docs/design/prototype-car-feed`):

```
python tools/flow_test.py http://127.0.0.1:8765/ <screenshot-dir>   # every route and the main flows at 390, 1440 and 1920 wide
python tools/give_tabs_check.py <screenshot-dir>                     # Waiting / Given / Declined, re-pricing a declined cover
python tools/mycar_phone_check.py <screenshot-dir>                   # Decline, the sticky Deal done / No deal bar
python tools/closed_deal_check.py <screenshot-dir>                   # sold car: each cover's result, buy-in locked
python tools/vin_search_check.py <screenshot-dir>                    # VIN reports search
python tools/buyin_check.py                                          # an empty buy-in on a sold car can be added once
python tools/review_check.py                                         # every route loads, off-feed car read-only, contact buttons inert
python tools/day_mode_check.py                                       # Night / Day switch is kept; every route's text readable in Day (AA)
```

Each prints "No problems." and exits 0 when it passes. On any failure it lists the problems and exits 1, so automation can't mistake a failure for a pass. Results on 8 December 2026: all eight pass. The Impeccable design detector (`impeccable detect`) finds nothing on all 18 routes at 1440×900 and 390×844, in Night and in Day (`?demo&theme=light`).

## Files

`index.html`, `app.js` (all screens), `data.js` (sample data and the demo clock), `styles.css` (phone base), `desktop.css` (960px and up), `privacy.js`, `DESIGN.md` + `design.json` (design system), `ASSETS.md` (sources and rights), `assets/` (fonts with their OFL licences, brand, listing-site logos, stock photos), `tools/` (server and checks).
