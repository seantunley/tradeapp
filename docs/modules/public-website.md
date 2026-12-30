# Public website

The marketing site for tradeapp.co.za (#1617). It shows dealers what TradeApp does, lets them tap through a made-up trade on TradeApp's own screens, and links to sign-in, access requests and the legal pages. It is separate from the app.

**Status, 30 December 2026:** built and checked on a local server. Not deployed anywhere. tradeapp.co.za still serves the live app, and no build may replace it without the owner's word.

## What it is

Static files with no server, database, cookies, trackers or requests to other sites. [The build](../../website/build.mjs) uses Node 22.18 or newer and nothing from npm.

```mermaid
flowchart LR
  App[App source files] --> Build[website/build.mjs]
  Pages[website/src] --> Build
  Build --> Dist[website/dist]
  Dist --> Visitor[Visitor's browser]
  Visitor -->|Sign in, Request access| Web[TradeApp web app]
```

| Command | What it does |
| --- | --- |
| `node website/build.mjs` | Preview build into `website/dist`: hidden from search engines, drafts marked on the page |
| `node website/serve.mjs` | Serves `website/dist` at `http://127.0.0.1:4173` with the real security headers |
| `node website/check.mjs` | Builds, then checks links, ids, pictures, legal links, Sign in, forbidden wording and page weight |
| `node website/build.mjs --production` | Live build. Needs `APP_URL` and refuses while any page is a draft |

`APP_URL` is the web address of the app, without a slash at the end. Sign in opens `/login` and Request access opens `/register` there. A preview uses the development web app.

## What it takes from the app

The build reads these, so the website follows the app without a copy to maintain:

| Website | Source |
| --- | --- |
| Logo | `mobile/src/components/brand/Wordmark.tsx` |
| Privacy policy | `mobile/src/features/legal/privacyPolicy.ts` |
| Guides, questions and contact details | `mobile/src/redesign/support/content.ts` |
| Trust Report terms | `backend/pdf_valuation/terms.py` |
| Icons | `mobile/public/icons` |
| Font and its licence | `backend/routes/outside_fonts` |
| Inspection drawing | `mobile/assets/images/body-panels.json` and `body-panels.webp` |

The support page leaves out questions about credits (prices stay off the site) and those that name a listing site. The cover offer terms are left out until #517 is settled, because they contradict how covers work now.

If one of these files changes shape, the build stops with an error. [The workflow](../../.github/workflows/website.yml) runs the check when any of them changes.

## Pages

Home, Everything TradeApp does, Support, Contact, Privacy policy, Terms and conditions, Trust Report terms, Cookies, Access to information, Photo and font credits, and a not-found page. Every page has Sign in at the top and the legal links in its footer.

Terms and conditions, Cookies and Access to information are new wording. Each has a `draft:` line at the top of its source file. When the owner approves a page, delete that line. Still missing: the registered name, registration number and physical address, and the PAIA manual.

The home page has two things to try. Both run in the browser on made-up cars, dealers and prices, and say so. Nothing is sent or stored.

- **The walk-through** (`#tour`): pictures of the real app, with the buttons a dealer would tap laid over them. Get cover has six steps and any of the four dealers can be the buyer. Give cover has four. Back, Next and the list of steps do the same by keyboard. The screens and tap positions are the `screens` table in `website/src/site.js`.
- **Ava** (`#ava`): a short recorded inspection, and a drawing of the car to mark by hand.

## Pictures of the app

`get-*.webp`, `give-*.webp`, `car.webp` and `desk-*.webp` in `website/src/assets` are photographs of the app at 390 x 844 and 1440 x 810, taken on 30 December 2026 against a local server. The answers were replaced in the browser with made-up dealers and the stock photos, so no real dealer, car or price is in them. They don't follow the app by themselves: when a screen on the site changes in the app, photograph it again and check the tap positions.

## Photos

Stock photos of real cars from Unsplash, with number plates blurred. `website/src/pages/credits.html` names each photographer. Some of the cars appear only inside the pictures of the app. The typeface is Schibsted Grotesk under the SIL Open Font License, served from the site.

## Speed and cost

Measured on 30 December 2026 in Chromium against the local server, uncompressed:

| | Before pictures | Whole home page |
| --- | ---: | ---: |
| Computer, 1440 × 900 | 96 kB | 1 014 kB |
| Phone, 390 × 844 at 3× | 96 kB | 1 000 kB |

Pictures below the first screen load as the visitor reaches them. Each further screen of the walk-through is 35 to 70 kB, and loads only when the visitor moves on. Files under `/assets/` are named by their content and may be cached for good. The check fails when the page, style, script and fonts pass 200 kB together. There is no cost per visit beyond the host's.

## Security

`website/src/_headers` sets a strict content security policy: scripts, styles, fonts, pictures and sound come only from the site, with no inline script or style, no forms and no framing. The host must apply this file (Cloudflare Workers Static Assets does).

## Going live

1. The owner and an attorney approve the draft pages, and the missing company details are filled in.
2. The app gets its own address, because the website takes over tradeapp.co.za.
3. `APP_URL=<that address> node website/build.mjs --production`, then `website/dist` is uploaded.
4. The owner approves the change of address. To go back, point the address at the app again.

## Known gaps

- No deployment is set up.
- Old links to app pages at tradeapp.co.za will need redirects to the app's new address. Which ones is not worked out yet.
- The site is in English only.
