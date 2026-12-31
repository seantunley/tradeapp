# Public website

The marketing site for tradeapp.co.za (#1617). It shows dealers what a bad trade-in costs them and how to compare covers before committing, and gets them to request access. It also links to sign-in, support and the legal pages. It is separate from the app.

**Public interim site, 31 December 2026 (#1628, implementation in review).** The owner approved switching tradeapp.co.za and www to AWS and retiring the old apex app routes. Cloudflare supplies DNS. The [AWS template](../../infrastructure/website-aws/staging.json) serves the public site through CloudFront and WAF from a private S3 bucket. AWS is primary and Railway is reserved for recovery. The AWS site offers the recorded example and a 60-second live Ava preview with [20 starts across the site per day](ava-voice-demo.md#aws-handover-1628). At the limit the panel gives the next opening time, midnight South African time. The legacy voice service expired and the temporary site is owner-only.

## When the live demo is full

Opening the [voice panel](../../infrastructure/ava-demo/demo.js) checks availability before offering microphone access. A reservation consumes one start, even if the browser disconnects during setup. If the network address has started a call within ten minutes or another call is active, the panel shows a temporary busy message. Exhausting the site allowance shows the midnight reset message. The example on the homepage remains usable.

To verify without spending a start, simulate a 429 response with `{"dailyLimit":true}` from `/ava/available`. Confirm the panel gives the South African reset time without opening a microphone prompt. The next line tells the visitor to close the panel for the example. Repeat with a successful initial check and a refusal after permission. Confirm that the browser releases the audio track and the visitor can close the dialog without leaving the page.

When a prior call passes the closing grace period without confirmation, the site reports that Ava is unavailable. The recorded sample remains accessible. Follow [AWS reservation recovery](ava-voice-demo.md#aws-reservation-recovery) to investigate the alarm and preserve the count. Simulate a 503 at the first check to verify that the page neither blames the visitor’s limit nor asks for microphone access.

## When the browser cannot connect

The [live preview](ava-voice-demo.md#browser-audio-diagnostics) distinguishes the browser check, microphone permission, audio setup and connecting to Ava. If the browser check fails, reload the page. For a microphone problem, check permission and close other calls. For an audio setup problem, try a different browser or network. The recorded example remains available throughout.

If audio setup stalls for eight seconds on the AWS site, the panel tries once more in the browser. This uses the same muted microphone and ticket. Verify that closing the panel during either attempt releases the microphone and that a late completion event cannot start a call. A failed connection after the server reserves a call still counts against the daily allowance. The page never submits another start automatically.

## What it is

The recorded-only homepage serves static files without a database or tracking cookies. [The build](../../website/build.mjs) uses Node 22.18 or newer and nothing from npm.

```mermaid
flowchart LR
  App[App source files] --> Build[website/build.mjs]
  Pages[website/src] --> Build
  Build --> Dist[website/dist]
  Dist --> Visitor[Visitor's browser]
  Dist -->|Interim| Bucket[Private versioned S3 bucket]
  Bucket --> Edge[CloudFront and AWS WAF]
  Edge -->|No indexing| Visitor
  Visitor -->|Interim links| Dev[Development login and full onboarding]
  Dist -->|After indexing approval| Search[Search engines and assistants]
  Visitor -->|Sign in, Request access| Web[TradeApp web app]
  Visitor -->|Opt-in preview only| Voice[Live Ava dialog on homepage]
  Visitor -->|Try a trade| Demo[Examples in page memory]
  Visitor -->|Expand Trust Report| Sample[Static Hilux example]
  Sample -->|Report options| Features[Features page]
  Visitor -->|Book a demo| Chat[WhatsApp message draft]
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

1. **Hilux offer** (`#top`). The slider changes the windscreen price and the example throughout the page. The two main actions lead to registration and the example.
2. **Dealer messages** (`#why`). Five chats include the highest price in a voice note transcript. The visitor can replay or skip the sequence. The result compares their actual slider value to the highest cover, including when the offer is lower or equal.
3. **Get cover** (`#get-cover`). The same four prices appear in the app screenshot. A positive overpayment is converted to whole months of subscription cost, rounded down.
4. **Trading desk** (`#trading-desk`). Each example car retains its own replies and sale status until reload. The visitor can reveal another price, choose any responding dealer with Sell to, or restart. The chosen dealer is highlighted even if a different dealer offered more.
5. **TradeApp Trust Report** (`#trust-report`). The fictional rear-wheel-drive 2.4 L Hilux matches the car screen and reuses the opening photograph. The Trust Report has a [once-per-car fee](../../backend/billing/items.py) in addition to any separately ordered reports. Native disclosure controls show factory spec first and let the visitor expand ownership history and tyre and recall guidance together. There is no VIN lookup, report order or PDF generation on the website. The [report section rules](../../backend/core/trust_sections.py) distinguish existing photos and condition from optional reports. The [factory options](../../backend/pdf_valuation/factory_options.py) and [recall guidance](../../backend/pdf_valuation/market.py) explain what can be shown. The visitor should check recall status with the manufacturer using the VIN.
6. **Ava** (`#ava`). The recording, sample phrases, text entry, panel picker and drawing work on small and large screens. The page recognises a limited vocabulary in English, Afrikaans and isiZulu. The practice input distinguishes damage counts from prices, handles negative descriptions such as “no scratches” and reports a missing or blocked microphone or silence. The repair estimate comes off a fixed R 467 000 example cover, independently of the visitor’s opening offer.
7. **Give cover** (`#give-cover`). The Swift slider compares the visitor’s price to TransUnion trade and retail. The full feature list lives on the Features page.
8. **Price** (`#price`). The comparison shows the difference between hypothetical monthly overpayments and the subscription. Vehicle reports are separate. Booking a demo opens a prefilled WhatsApp message for the visitor to send. No booking is created on the site.


The page scrolls normally. Mobile uses shorter messages and a closer crop of the cover list. With reduced motion the result appears immediately. Without scripts visitors can still read the original example and follow the links.

`MONTHLY` in `website/build.mjs` is the only place the subscription price is written. The owner confirmed the monthly price applies per dealership and includes VAT. The home page, cover guide, discovery text and structured price data use the same terms. The rule that the app shows no prices outside billing hasn't changed.

**Live voice preview.** `node website/build.mjs --ava-demo` adds the [voice controls](../../website/src/ava-live.html) to a native dialog in Meet Ava. Opening the dialog stops the recorded sample and practice dictation and loads the [development call](ava-voice-demo.md) in this page. The browser check runs before Start. Calls last up to 60 seconds including connection setup. Starting requires microphone access. Say “Hi” after the ready signal. Closing releases the microphone and returns focus to the trigger. The local practice form and scroll position remain in place. Production and default builds omit the dialog, call styles and voice client. The standalone preview build targets the legacy host. For the public site, combine the flag with `--aws-interim` to use the protected same-origin routes.

**Local practice.** The microphone button uses the browser's own speech recognition, and only after the visitor taps it and allows the microphone. The browser maker may process the sound on its servers; TradeApp receives nothing. The page and the Cookies page say so. Where a browser has no speech recognition, the button is hidden and typing remains. If the microphone is blocked, missing or hears nothing, the page says which.

## The other pages

- **Everything TradeApp does** (`/features/`): the walk-through on pictures of the real app, with the buttons a dealer would tap laid over them (six steps to get cover, four to give it), the Trading desk, and the full list. The screens and tap positions are the `screens` table in `website/src/site.js`.
- **What is cover** (`/what-is-cover/`): the word explained, with an example and the questions dealers ask. Its answers repeat the app's rules by hand (14 days or 1 to 30, any cover can be accepted, who sees a cover, the languages Ava speaks). When one of those rules changes, change this page too.
- Support, Contact, Privacy policy, Terms and conditions, Trust Report terms, Cookies, Access to information, Photo and font credits, and a not-found page.

Every page has Sign in at the top. The shared footer offers a WhatsApp demo request and a phone link over a lazy-loaded coastal photograph. Trading hours, email, legal links and a return link follow. Book a demo in the mobile menu jumps directly to the contact area.

Terms and conditions, Cookies and Access to information are new wording. Each has a `draft:` line at the top of its source file. When the owner approves a page, delete that line. Still missing: the registered name, registration number and physical address, and the PAIA manual.

## Security

The local server applies `website/src/_headers`. AWS uses the response policies in the CloudFront template.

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
| Computer, 1440 × 900 | 158 kB | 651 kB | 1 003 kB |
| Phone, 390 × 844 at 3× | 158 kB | 567 kB | 1 051 kB |

These totals use decoded document and resource sizes, excluding audio. The static check counts only assets directly linked in HTML and omits the marker font referenced by CSS. Each further screen of the walk-through on the Features page is 35 to 70 kB, and loads only when the visitor moves on. Files under `/assets/` are named by their content and may be cached for good. The check fails when the page, style, script and fonts pass 200 kB together. There is no cost per visit beyond the host's.

### Checking the examples

Run `node website/check.mjs` and `node website/serve.mjs`. Repeat these checks at 390 and 1440 pixels wide. The local Chromium run also exercised the controls at 320 and 768 pixels.

- Move the Hilux price to R 420 000, R 467 000 and R 485 000. Expect R 47 000 up, break even and R 18 000 down respectively.
- Reveal two more Hilux covers, accept Coastline Auto, switch to the Swift, then return. The Hilux remains sold until restarted.
- Follow Trust Report from the navigation. Expand ownership history and tyre and recall analysis while leaving Spec data open. Follow the link to `/features/#trust-report` and return to the example.
- Mark scratches on the left front door of the original Ava example. The total becomes R 4 350 and the remaining amount becomes R 462 650.
- Set monthly cars to zero and then ten at R 60 000 each. The difference moves from R 3 995 below the subscription to R 596 005 above it.

## Final public release after the interim period

Keep indexing disabled while dealer login and onboarding use development. A dealer who submits an application today sends it to development. Obtain the final app address, approved legal text and missing company details before publishing an indexed site. Use the production build with the approved app address and update the CloudFront redirects and headers together. Verify the actual login and onboarding screens, canonical URLs, sitemap and crawler access before submitting the sitemap.

## AWS interim release (#1628)

Run `node website/check.mjs` first. Build with `node website/build.mjs --aws-interim`, then run `node infrastructure/website-aws/check.mjs`. This mode pins Sign in to [development login](https://dev.tradeapp.co.za/login) and Request access to [full onboarding](https://dev.tradeapp.co.za/onboarding), removes draft pages and links, and keeps indexing off. The edge redirects for login, registration and onboarding use the same development host. It cannot be combined with production. The ordinary production guard still requires approved legal pages.

The CloudFormation template expects an issued certificate covering the apex and www in us-east-1. Validate with CloudFormation before applying. Use only the dedicated website distribution and bucket. Publish the contents of `website/dist` excluding `_headers`, preserving MIME types. Upload hashed assets first with one year immutable caching. HTML should revalidate in browsers and stay at the edge for at most 60 seconds. Keep browser checks uncached. The response policy adds framing, content, permissions and indexing restrictions. Only the isolated challenge path allows same-origin frames. The WAF screens malicious requests and limits repeated traffic. The public cache key excludes cookies and query strings. No authenticated API belongs in the bucket.

The interim build without the voice flag offers the recorded example. The published build also uses `--ava-demo` after the [voice migration](ava-voice-demo.md#aws-handover-1628). The [edge template](../../infrastructure/website-aws/staging.json) routes only the two voice operations to the supervisor. Cookies and viewer credentials stay out of the Lambda request.

```mermaid
flowchart LR
  Visitor --> Edge[CloudFront and WAF]
  Edge -->|Public files| Site[Private S3]
  Edge -->|Login or onboarding| Dev[Development app]
  Edge -->|Browser check| Frame[Isolated challenge page]
  Edge -->|Uncached voice requests| Supervisor[Signed Lambda origin]
```

### Cutover and rollback

The owner approved the DNS switch separately from merging the code. Both names passed TLS checks. The website replaces the old apex app. Old API calls, dashboard, submissions and password-reset links on that host no longer work. Do not send old session credentials or reset tokens to development. The www redirect preserves query values, including `?source=pwa`. The apex routes that launch to development login without forwarding the query. The retired app's service worker and manifest are absent. Withheld legal paths resolve through the site's branded 404, with a link home.

Publish hashed assets before the HTML files. Verify status, visible content, noindex, the login and onboarding destinations, both hostnames, the PWA redirect and the three withheld paths. GitHub checks do not publish files. Restore prior versioned HTML and the previous distribution configuration to roll back a release. A domain rollback requires the saved DNS and proxy settings and confirmation the old service is safe to reopen.

### Speed and cost

At [AWS WAF list prices](https://aws.amazon.com/waf/pricing/), one ACL plus three managed groups and three custom rules costs about $11 per full month through January 2027, plus $0.60 per million requests and $0.40 per million challenge responses. From 1 February 2027 one protected distribution is $0.01 per hour (about $7.30 for 730 hours), plus request charges. [Secrets Manager](https://aws.amazon.com/secrets-manager/pricing/) adds $0.40 per secret per month plus API calls. These are estimates before discounts, hosting, transfer, compute, storage and provider usage. Caching static files keeps page requests off the app. Only voice needs an uncached round trip and a conditional database write.

## Known gaps

- New and returning users may need to sign in again. Existing sessions, physical installed apps, account recovery and the disaster recovery procedure still need end-to-end checks.
- The site is in English only.

## Revision history

| Date | Version | Change |
| --- | --- | --- |
| 2026-12-30 | 1.0 | Original site and build documented in #1621 at c76df0513 (#1617). |
