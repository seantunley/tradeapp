# Public website

The marketing site for tradeapp.co.za (#1617). It shows dealers what a bad trade-in costs them and how TradeApp prevents it, and gets them to request access. It also links to sign-in, support and the legal pages. It is separate from the app.

**Status, 31 December 2026:** built and checked on a local server. The owner has a temporary copy on here.now for viewing, which expires on 6 January 2027 and is hidden from search engines. That host doesn't apply our `_headers`. Nothing is deployed from this branch. tradeapp.co.za no longer opens the app: on 31 December 2026 it serves a later version of this site, the interim build of #1628 (in review), and sends sign-in and access requests to the development app. Whether that switch was meant is still with the owner.

## What it is

Static files with no server, database, cookies, trackers or requests to other sites. [The build](../../website/build.mjs) uses Node 22.18 or newer and nothing from npm.

```mermaid
flowchart LR
  App[App source files] --> Build[website/build.mjs]
  Pages[website/src] --> Build
  Build --> Dist[website/dist]
  Dist --> Visitor[Visitor's browser]
  Dist --> Search[Search engines and assistants]
  Visitor -->|Sign in, Request access| Web[TradeApp web app]
```

| Command | What it does |
| --- | --- |
| `node website/build.mjs` | Preview build into `website/dist`: hidden from search engines, drafts marked on the page |
| `node website/serve.mjs` | Serves `website/dist` at `http://127.0.0.1:4173` with the real security headers. It reads the headers once, at start |
| `node website/check.mjs` | Builds, then checks links, ids, pictures, legal links, Sign in, forbidden wording, page weight, titles, structured data, sitemap and security headers |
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
| Inspection panels | `mobile/assets/images/body-panels.json` |

The inspection drawing is a copy at 1080 px, because the app's own is too heavy for a web page (277 kB against 165 kB). The build stops if the app's drawing changes, and says what to do.

The support page leaves out questions about credits, which only matter to managers inside the app, and those that name a listing site. The cover offer terms are left out until #517 is settled, because they contradict how covers work now.

If one of these files changes shape, the build stops with an error. [The workflow](../../.github/workflows/website.yml) runs the check when any of them changes.

## The home page

It follows one trade, in the order a dealer lives it: the problem, what it costs, then the way out. Everything runs in the browser on made-up cars, dealers and prices, and the page says so. Nothing is sent to TradeApp or stored.

1. **The home screen.** The slogan, one sentence that says what TradeApp is and who it is for, Request access and See how it works, with a Hilux that has a price written on its windscreen like on a dealer's floor.
2. **The WhatsApps** (`#why`). "What did your last bad trade-in cost you?" Five chats cover the bakkie: mileage, photos, service history, and the best price buried in a voice note. The strip below shows what the day cost: from 09:12 to 16:20, and R 18 000 down. A phone shows four of the chats and only their main messages.
3. **All in one place** (`#get-cover`). The same four prices in the app's own screen, with the loss set against the monthly price.
4. **Ava** (`#ava`). A recorded inspection to hear, a drawing of the car to mark by hand, and a line to tell Ava what is wrong with the car by voice or by typing. The page knows a small list of words in English, Afrikaans and isiZulu; it is a demonstration and isn't connected to the real Ava. It takes the first number of 100 or more as the price ("2 dents, 4.5k" is R 4 500) and understands "no scratches"; the check runs a list of such sentences.
5. **Give cover** (`#give-cover`). The visitor prices a Swift against TransUnion trade and retail.
6. **The price** (`#price`). The visitor enters how many cars they pay too much for and what they lose on each. The page compares that with the subscription.

It is an ordinary page that scrolls. Nothing has to be pressed to follow it, and no part changes into another: the owner found an earlier version, which swapped screens when a button was pressed, confusing on a phone (30 December 2026). On a computer the Hilux stays in place while the chats roll over it, and the messages arrive one after the other. Without scripts or with reduced motion everything is there at once.

`MONTHLY` in `website/build.mjs` is the only place the subscription price is written. The owner gave it for the website on 30 December 2026. The rule that the app shows no prices outside billing hasn't changed.

**Voice.** The microphone button uses the browser's own speech recognition, and only after the visitor taps it and allows the microphone. The browser maker may process the sound on its servers; TradeApp receives nothing. The page and the Cookies page say so. Where a browser has no speech recognition, the button is hidden and typing remains. If the microphone is blocked, missing or hears nothing, the page says which.

## The other pages

- **Everything TradeApp does** (`/features/`): the walk-through on pictures of the real app, with the buttons a dealer would tap laid over them (six steps to get cover, four to give it), the Trading desk, and the full list. The screens and tap positions are the `screens` table in `website/src/site.js`.
- **What is cover** (`/what-is-cover/`): the word explained, with an example and the questions dealers ask. Its answers repeat the app's rules by hand (14 days or 1 to 30, any cover can be accepted, who sees a cover, the languages Ava speaks). When one of those rules changes, change this page too.
- Support, Contact, Privacy policy, Terms and conditions, Trust Report terms, Cookies, Access to information, Photo and font credits, and a not-found page.

Every page has Sign in at the top and the legal links in its footer.

Terms and conditions, Cookies and Access to information are new wording. Each has a `draft:` line at the top of its source file. When the owner approves a page, delete that line. Still missing: the registered name, registration number and physical address, and the PAIA manual.

## Security

`website/src/_headers` is applied by the host (Cloudflare Workers Static Assets does this) and by the local server.

| Risk | What stops it |
| --- | --- |
| Injected scripts | The content security policy allows scripts, styles, fonts, pictures and sound from the site only, with nothing inline. Trusted Types blocks code that writes HTML from text |
| The site shown inside another page to trick a visitor | `frame-ancestors 'none'` and `X-Frame-Options` |
| Forms that send data elsewhere | `form-action 'none'`. The site has no form that sends anything |
| Another window reaching into the page | `Cross-Origin-Opener-Policy` |
| Device access | Everything is switched off except the microphone, for this site only and with the visitor's permission |
| Unencrypted visits | `Strict-Transport-Security` for a year. It leaves out subdomains until the owner confirms that all of them use HTTPS |
| A hole somebody else finds | `/.well-known/security.txt` says where to report it. It must be renewed every year: the check fails a month before it runs out |

There is no server, database, sign-in or secret on the site, so there is nothing of a dealer's to steal from it. Sign-in happens on the app's own address.

## Search engines and assistants

- **Reading it.** Every word is in the page itself, without scripts. The live build lets every crawler in, including those of the AI assistants that answer questions. A preview build tells them not to list it.
- **Finding it.** Each page has its own title, description and one permanent address. `sitemap.xml` lists them, with the date from the `updated:` line in the page's source. Change that date when the content changes.
- **Understanding it.** Structured data names TradeApp, its contact details, slogan and monthly price, each page's place in the site, and the questions with their answers. The check fails if the structured data says something the page doesn't. No ratings or reviews are claimed, because there are none.
- **Being quoted.** `/what-is-cover/` gives short, complete answers that stand on their own. Nobody else explains the trade's meaning of the word plainly.
- **Sharing it.** `share.jpg` is what WhatsApp and other apps show with the link.
- `llms.txt` lists the pages for assistants that read it. Google says it doesn't use the file.

Google stopped showing question lists under its search results on 7 May 2026. The question data stays because it is still valid and other readers use it. No markup can promise a place in the results or in an assistant's answer.

## Pictures of the app

`get-*.webp`, `give-*.webp`, `car.webp` and `desk-*.webp` in `website/src/assets` are photographs of the app at 390 x 844 and 1440 x 810, taken on 30 December 2026 against a local server. The answers were replaced in the browser with made-up dealers and the stock photos, so no real dealer, car or price is in them. They don't follow the app by themselves: when a screen on the site changes in the app, photograph it again and check the tap positions.

## Photos and fonts

Stock photos of real cars from Unsplash, with number plates blurred. `website/src/pages/credits.html` names each photographer. Some of the cars appear only inside the pictures of the app. The typeface is Schibsted Grotesk; the windscreen prices are in Caveat Brush, cut down to the characters they need (`marker.woff2`). Both are under the SIL Open Font License and served from the site.

## Speed and cost

Measured on 30 December 2026 in Chromium against the local server, uncompressed:

| | Before pictures | On opening | Whole home page |
| --- | ---: | ---: | ---: |
| Computer, 1440 × 900 | 124 kB | 799 kB | 910 kB |
| Phone, 390 × 844 at 3× | 124 kB | 539 kB | 782 kB |

The largest picture is up in about half a second and nothing jumps while the page loads. Each further screen of the walk-through on the Features page is 35 to 70 kB, and loads only when the visitor moves on. Files under `/assets/` are named by their content and may be cached for good. The check fails when the page, style, script and fonts pass 200 kB together. There is no cost per visit beyond the host's.

## Going live

1. The owner and an attorney approve the draft pages, and the missing company details are filled in.
2. The app gets its own address, because the website takes over tradeapp.co.za. Until then the interim build sends dealers to the development app.
3. `APP_URL=<that address> node website/build.mjs --production`, then `website/dist` is uploaded. The build also writes `_redirects`, so that `/login` and `/register` on the old address go to the app.
4. On Cloudflare: send `www` and `http` to `https://tradeapp.co.za`. Under Security, make sure crawlers used for search and assistants are allowed, and that the managed robots.txt is off, because it would add its own rules to ours.
5. The owner approves the change of address. To go back, point the address at the app again.
6. After the change: the owner adds tradeapp.co.za to Google Search Console and Bing Webmaster Tools and submits `https://tradeapp.co.za/sitemap.xml`. Test the home page in Google's Rich Results Test, and send the link to somebody on WhatsApp to see the picture.

## Known gaps

- No deployment is set up from this branch. The interim one belongs to #1628.
- Besides `/login` and `/register`, old links to app pages at tradeapp.co.za will need redirects to the app's new address. Which ones is not worked out yet.
- Whether the monthly price includes VAT, and whether it is per dealership, isn't stated on the page. The owner has to confirm it.
- The site is in English only.
