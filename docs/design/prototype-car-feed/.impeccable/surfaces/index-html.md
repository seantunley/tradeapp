---
version: 1
slug: "index-html"
primary_target: "index.html"
related_targets: []
---

## Surface

Prototype of the whole dealer app, adopted by the owner on 7 December 2026 as the dealer portal's visual contract (#474). Behaviour, data and security follow the backend and current app (mobile/). Mode: Operate. Phone first, desktop adapted.

Screens (all dealer screens, owner 6 Dec 2026): Sign in, Request access, Forgot password, Why TradeAPP, Privacy, Home, Get cover / Scan, Submit steps 1-4 and Submitted, Give cover feed, Give cover car detail, Submissions, My car (covers, sell to any cover, outcome, buy-in), History (CSV export), VIN reports, Rewards, Profile, Support, More. Fully working on sample data kept in the browser; stock photos credited. Files: index.html, styles.css, data.js, privacy.js, app.js.

## Direction contract

THESIS: Give cover is a full-screen car feed: one car owns the screen, the next is one flick away, and placing a blind cover is a thumb on the right rail. Refuses the category default of a table of cars with a modal form.

OWN-WORLD: Void #0A0A0A and ink #121316 grounds, slate #1E2026 surfaces, fog #5A6472 lines, sand #C7B9A6 secondary text, white as the only interface colour; amber #FFB86B for a car leaving the live feed within a day (covers have no timer, #454), red #FF6B6B for errors and destructive actions. Antonio condensed caps for display and figures; Schibsted Grotesk for body (replaced Inter on the owner's 6 Dec 2026 no-AI-slop directive). Type scale: text 12/14/16/18, display 24/40/64/96. Glyph buttons are 52px outlined circles; engaged fills white.

STORY: The dealer sees at once which of their cars need a decision, scans a disc in one tap, and flicks through cars waiting for cover, placing a blind number without leaving the feed. They trust the numbers because TransUnion trade and retail sit beside every car.

FIRST VIEWPORT: Phone Give cover: photo full bleed; top bar with count "1 of 5 waiting"; lower-left plate, car name in 40px Antonio, TU trade, TU retail, covers, closing time; right rail Place cover (66px, white), Save, Details, Skip; tab bar at the bottom. Desktop: the queue as a vertical filmstrip at left and the stage filling the rest of the window, rail at right.

FORM: Full-screen vertical feed (catalog challenger, competitive; chosen over the assigned direction by the owner). seed:fa178cf936fd3710

FINISH: unreviewed and undocumented is unfinished; this build ends with the finish review, the verdict, DESIGN.md, and every shipping raster carrying its provenance

## Constraints

- No AI wording; never name a vehicle data source (TransUnion may be named). Listing marketplaces (AutoTrader, WeBuyCars) may be named (owner, 7 Dec 2026).
- No prices or charges (billing undecided).
- A car is in the live feed for 14 days from loading; covers have no timer and stay open until the outcome is recorded (#454). After the feed window nothing can be given or changed. The car's owner can contact the covering dealer.
- Design record for this world lives beside the prototype, not as the project DESIGN.md.
- The dealer may accept ANY cover, not only the highest (owner, 6 Dec 2026).
- No stock "AI design" patterns anywhere (owner, 6 Dec 2026): no numbered step circles, no tracked-caps kickers or micro-labels, no boxed card grids, no icon+heading+text card rows, no hero-metric or stat tiles, no tick-in-a-circle success screens, no icon alert boxes, no glass blur, no unicode arrows or ticks as icons.
- Never a centred column with big side margins; content may stop short of the right edge, left-aligned (owner, 6 Dec 2026).
