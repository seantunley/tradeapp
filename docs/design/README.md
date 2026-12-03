# Handoff: TradeApp trade-flow redesign

## Overview
A redesign of the TradeApp dealer app (`seantunley/tradeapp`, `mobile/`, Expo Router, React Native + RN Web) focused on the **car trade flow**:

1. A dealer submits a car (licence disc scan, then a 4-step form).
2. TradeAPP **values** it. TradeAPP never buys cars.
3. Other verified dealers place **blind covers** (purchase offers). Dealers never see each other's numbers.
4. The submitting dealer **accepts a cover** or declines all, and the outcome (deal done / no deal) is recorded.

The handoff also covers Home, the Submissions pipeline, Give cover, and the account screens (sign in, history, VIN reports, billing, rewards, profile, support, privacy, why TradeApp). Every screen has a desktop-web layout (≥1024px) and a phone layout.

## About the design files
The `.dc.html` files in `design/` are **HTML design references**. They are interactive prototypes showing the intended look and behaviour. They are **not production code**. Rebuild them inside the existing Expo app, using its patterns:
- `StyleSheet`
- `useThemeColors()` / `ThemeProvider` from `src/theme/ThemeContext`
- `HapticButtons`
- `@expo/vector-icons`
- the hooks under `src/features/*`

Open the files in a browser to click through them. Every option shares one state, so actions in one screen show up in the others.

## Fidelity
**High fidelity for layout, hierarchy, copy, states and interactions.** Exceptions:
- **Typography:** keep the app's current fonts. The mocks use Barlow / Barlow Condensed; map them onto `fonts` and `type` in `src/theme.ts` (System font, mono for VIN/reference). Use these mappings:
  - mock condensed headings → `type.hero` / `type.h1`
  - mock condensed big numbers → System 800 with `numberStyle` (tabular-nums)
  - mock uppercase labels → `type.eyebrow`
- **Square "+" corner marks:** these come from the mock design system. **Do not implement them.** Use plain hairline borders with `radius.md` (10) for cards and `radius.md` / `radius.pill` for buttons.
- **Images:** photo placeholders are hatched boxes. Use the real submission photos.
- **Sample data:** all names, prices, VINs and phone numbers are invented.

## Chosen options (built from these)
| Area | Use option | File / anchor |
|---|---|---|
| Vehicle detail (owner view), desktop | **1a – ranked covers + outcome rail + tabbed modules** | `Car Trade.dc.html#1a` |
| Vehicle detail, phone | **1d – decision-first + step-by-step outcome sheet** | `#1d` |
| Submissions | **1e – pipeline board** (desktop), **1f** (phone) | `#1e`, `#1f` |
| Give cover | **1g** (desktop queue + focus panel), **1h** (phone) | `#1g`, `#1h` |
| Home | **3a – two doors + two counters** (desktop), **3c** (phone) | `#3a`, `#3c` |
| Get cover | **4a** hub, **4b** covers received + accept, **4c** phone | `#4a`–`#4c` |
| Submit vehicle | **5a** stepper (desktop), **5b** disc scan (phone) | `#5a`, `#5b` |
| Account screens | all of `TradeApp Screens.dc.html` | `#1a`–`#3d` |

Not chosen; ignore for the build: 1b, 1c, 2a–2c, 3b.

## Screen map → repo
| Screen | Repo files to change |
|---|---|
| Home 3a / 3c | `app/(app)/index.tsx`, `src/features/home/*` (replace flip tiles / hero with two doors + counters) |
| Vehicle detail 1a / 1d | `app/(app)/vehicle/[id].tsx`, `src/features/vehicle/VehicleDetailDesktop.tsx`, `VehicleDetailMobile.tsx`, `desktop/*`, `mobile/*`, `hooks/useVehicleDeal.ts` |
| Submissions board 1e / 1f | `app/(app)/submissions.tsx`, `app/(app)/deal-outcomes.tsx` (merged into the board), `src/features/submissions/*` |
| Give cover 1g / 1h | `app/(app)/cover.tsx`, `app/(app)/cover/[id].tsx`, `src/features/cover/*` |
| Get cover 4a–4c | new route, or extend `app/(app)/submit.tsx` entry + the vehicle "covers" view |
| Submit 5a / 5b | `app/(app)/submit.tsx`, `app/(app)/scan.tsx`, `src/features/submit/*` (sections already map 1:1 to steps) |
| History | `app/(app)/history.tsx` |
| VIN reports | `app/(app)/vin-reports/index.tsx`, `new.tsx` (merge into one screen on desktop) |
| Billing | `app/(app)/billing.tsx` |
| Rewards | `app/(app)/rewards.tsx` |
| Profile | `app/(app)/profile.tsx`, `src/features/profile/*` |
| Support / Privacy / Why | `app/support.tsx`, `app/privacy.tsx` |
| Sign in / Request access | `app/(auth)/*` |
| Web top nav | `app/(app)/_layout.tsx` (`webChromeStyles`, `navItems`) |

## Domain rules the UI must follow
- **TradeAPP gives a valuation, not an offer.** Label it "TradeAPP valuation". It is never a selectable buyer. Show it as a reference row or cell only.
- **Buyers are cover dealers.** The "who bought it" options are the covers on that car, plus *A dealer outside TradeAPP* and *Kept for my stock*.
- **Cover identity:** the owning dealer sees each cover's name, dealership, province and phone, with Call and WhatsApp buttons.
- **Blind:** cover givers never see other covers.
- **Do not show dealer margin anywhere.** "My buy-in price" is private and shown only as a reference.
- **Expiry:** covers stay open **72 hours**. Show "Expires in Xd Yh" per cover, in amber when under 24h. A banner names the soonest-expiring cover and when the highest cover expires.
- **No-deal reasons:** Kept it for stock · Sold to a dealer elsewhere · Covers too low · Trade-in fell through · Other.
- **Stages** (drive the 1e board columns):
  - `await` = no valuation yet
  - `decide` = valued or covers in, outcome pending
  - `done` = `deal.done === true`
  - `nodeal` = `deal.done === false`

  `computeDealBucket()` in `submissions/model.ts` already covers done / nodeal / pending.

## Screens

### Web chrome (all desktop screens)
- **Top bar:** height ~60, padding 14×28, bottom hairline.
  - Left: logo (`assets/tradeapp-logo-dark.png` / `-light.png`, height 26).
  - Nav, uppercase 12/600, letter-spacing .08em: Home · Get cover · Give cover · Submissions · History · VIN reports · Rewards · Billing.
  - Active item: text colour plus a 2px lime underline. Inactive: text at 60%.
  - Right: avatar, 32 circle, initials; links to Profile.
- **Content widths:** 1180 canvas, 28–40 side padding.

### Home (3a desktop / 3c phone)
- **Eyebrow:** dealership name.
- **H1:** "Get cover. Give cover."
- **Desktop doors:** two equal cards (32 padding, min-height 240):
  - **Get cover:** "Scan the licence disc. TradeAPP values the car and dealers place blind covers." Primary button "Scan licence disc" → Get cover hub.
  - **Give cover:** "See cars waiting for cover and place your blind number." Secondary button "Open cover queue" → Give cover.
- **Desktop counters:** a two-cell strip below the doors, each a big number plus a sentence plus a chevron:
  - "N cars need an outcome" → Submissions board
  - "N cars waiting for your cover" → Give cover
- **Phone:** three 96px-tall buttons — Get cover (primary, scan icon), Give cover (count), My submissions (count) — then the bottom tab bar.

### Vehicle detail (1a desktop)
- **Header:**
  - stage tag
  - reference (eyebrow)
  - H2 "{year} {make} {model} {derivative}"
  - meta line "{km} · {condition} · {province} · Submitted {date}"
  - on the right, a 4-step status track: Submitted · Valued · Covers (N received) · Outcome. Each step is an 11px square, filled lime when done.
- **Body:** grid `1fr 340px`, gap 28.
- **Left column:**
  - Line "N covers from dealers, highest first", with "TradeAPP valuation R… · trade R…–R… · retail R…" on the right.
  - Cover rows. Grid: rank (22 heading, 40% text) | name 18/600 + "Highest" tag + terms tag ("Firm" / "Subject to view") | dealership · province · age | Call {phone} + WhatsApp (ghost buttons) | price 30/600 | "+R x vs valuation" | **Sell to** button. When selected, the row gets a text-colour border, an 11% lime tint, and the button turns to lime "Selected".
  - Dashed row "My buy-in price": input + Save, with "Private to your dealership".
  - Tabs: Market · Condition & recon · Photos · VIN reports · Offer history.
- **Right rail, "Close the trade":**
  - "Valuation valid N more days"
  - segmented control Deal done | No deal
  - **Deal done:** "Who bought it?" list of radio rows (covers, A dealer outside TradeAPP, Kept for my stock), each showing its price.
  - **No deal:** reason chips.
  - Primary "Save: sold to {name}", disabled until valid.
  - After saving, the rail shows "Deal done · R x / Sold to …" with **Change outcome**.
- **Below the rail:** spec grid (8 cells) and a "Download valuation PDF" button.

### Vehicle detail (1d phone)
- **Header:** back button, title, reference, stage tag.
- **Scroll:** photo, meta, cover list, then module rows (TradeAPP valuation, My buy-in, Market, Condition & recon, VIN reports, Offer history, Valuation PDF).
- **Sticky bottom:** validity line and primary "Record outcome" (min-height 48).
- **Outcome sheet steps:**
  1. "How did it end?" — two large cards: Deal done ("Sold to a dealer. Tell us which one.") / No deal.
  2. Deal done → "Who bought it?" — tap a row to advance. No deal → "What happened?" — reason list and "Save: no deal".
  3. "Agreed price" — input pre-filled with the cover price, then "Save: deal done".

### Submissions board (1e desktop / 1f phone)
- **Header:** H2 "My submissions" + "N vehicles need your answer"; search input; primary "New submission".
- **Board:** four columns — Awaiting valuation | Your call (lime 11% tint) | Deal done | No deal. Each column shows title + count + hint.
- **Cards:**
  - thumbnail, title, derivative · reference
  - "Top cover: {name}" with price
  - context line (e.g. "Valuation R 330 000 · 3 covers" / "Sold to {name} · R x" / reason)
  - in the "Your call" column only: Deal done / No deal quick buttons (Deal done uses the top cover's buyer and price)
- Clicking a card opens vehicle detail.
- **Phone:** segmented Your call · N | Valuing | Closed; each card has a 3-cell strip (Valuation | Top cover | Covers) and the quick buttons.

### Give cover (1g desktop / 1h phone)
- **Desktop grid:** `300px 1fr`.
- **Left queue:**
  - Tabs: Waiting · N | Given · N | Declined · N.
  - Rows: title, closes-in, meta, "Trade R…k–R…k" (or "Your cover R x").
- **Focus panel:**
  - Header: reference · closes, title, meta, status tag.
  - 6 photo thumbnails.
  - Then grid `1fr 320px`.
- **Left sections** (each a bordered card with a Lucide icon + title):
  1. **Identity & licence** (tag "From licence disc"): Registration, VIN, Engine no, Licence disc expiry, Colour, Gearbox · fuel. Values in mono.
  2. **Mileage indicator:**
     - km 28/600, "on a {year} model · {km/yr} km/yr".
     - 5-band bar, 8px tall: Very low `#3ba3d4` · Low `#4fc3a1` · Average `#e2b33c` · High `#e57a3b` · Very high `#e04a5f`. Inactive bands at 28% opacity; the active band solid. The marker is a 16px ring at the interpolated position.
     - Labels under the bar; the active one coloured and bold.
     - "Typical for a {age}-year-old car: {age×15 000}–{age×20 000} km".
     - Corner badge in the band colour.
     - Band thresholds per year of age: <10k Very low, 10–15k Low, 15–20k Average, 20–25k High, >25k Very high.
  3. **Condition & service:**
     - Overall-condition row with a text-colour border: label, value (Excellent / Very good / Good / Fair), description, and a 4-step lime scale.
     - Then 4 rating cells (Cosmetic, Interior, Mechanical, General).
     - Then rows for Service history, Last service, and Warranty · plans.
  4. **Recalls & known issues:** collapsible; **Check now** → loading → Published recalls / Common failure modes / Pre-purchase checklist. Wire it to the existing AI endpoint.
  5. **Reconditioning estimate:** line items + total in the header.
  6. **VIN-linked reports:** Accident & claim history (R100), CarTrust ownership (R150), Valuation PDF.
- **Right column (sticky):**
  - **Your cover:**
    - range band (trade lo–hi, dashed retail tick, diamond at your number)
    - hint text ("Inside the trade range" / "Below…" / "Above retail. Double-check.")
    - big input (32/600)
    - −5k −1k +1k +5k
    - primary "Give cover · R x"
    - secondary "Decline this car"
    - footnote "Blind: the submitting dealer sees your number; other dealers never do."

    Giving or declining a cover moves the car to the matching tab and auto-selects the next waiting car.
  - **TransUnion vehicle values:**
    - TransUnion logo + "Vehicle values" + a **Refresh** button aligned top-right
    - rows: M&M code (mono), New list price, Trade value, Retail value
    - "Last updated {date · time}"
    - then the TradeAPP trade range + recon estimate
    - then live listings (AutoTrader / Cars.co.za / WeBuyCars, with price and "N listings →").

    Data comes from `/api/kredo/tu-values` (cached on the submission).
- **Phone (1h):** one car at a time — photo, title, Trade range / Recon cells, a −/+ R1 000 stepper around a 38px number, sticky Decline / "Give cover · R xk". Empty state "All caught up".

### Get cover (4a hub, 4b covers + accept, 4c phone)
- **4a:** H1 "Get cover".
  - Step strip: Scan licence disc · Vehicle & service · Condition & photos · Submit · R50.
  - Left: "Scan with your phone" (texts a scan link) + "upload a photo of the disc".
  - Right: "Enter it yourself" (Registration, VIN) → Continue; draft resume link.
  - Right column "Collecting covers": your cars in `await` / `decide`, with cover count and top cover.
- **4b:**
  - Back link, vehicle header card.
  - **Expiry banner** (amber border, 12% amber tint, clock icon).
  - "N covers from dealers, highest first · Covers stay open 72 hours".
  - Radio rows (radius 10): name 20/600; dealership · province · terms · age; "Expires in …"; price 32/600.
  - Primary "Accept cover · R x" (2/3 width) + secondary "Decline all".
  - Footnote: "Dealers never see each other's numbers. Accepting confirms the cover with that dealer and closes the others."
  - Accept → **confirm dialog** (440 wide): name, dealership, price, explainer, Cancel / Confirm cover.
  - After confirming → a "Deal done" panel with Call / WhatsApp / Undo.
  - Decline all → "All covers declined", with Undo.
- **4c:** the same flow on the phone, with a sticky Accept / Decline bar and a bottom-sheet confirm.

### Submit vehicle (5a desktop / 5b phone)
- **Desktop grid:** `240 | 1fr | 260`.
- **Left rail:** back link; 4 clickable steps, each a numbered circle (current = lime fill, done = ✓ on a text-colour fill); Save draft; Reset.
- **Centre:** "Step N of 4" + H2, then the step content. Footer: Back / Continue, or on step 4 "Submit for valuation" (disabled until the fee checkbox is ticked).
  1. **Vehicle:** "Licence disc decoded" banner (lime border) + Re-scan; identity fields (registration, VIN, engine, register no., disc expiry, M&M); spec selects (years, make, model, derivative, colour, fuel, transmission, province); mileage.
  2. **Service history & plans:** 4 pill chips (single select), last service date / mileage, and Active / Expired pills for factory warranty, maintenance plan and service plan.
  3. **Condition & photos:**
     - 4 overall-condition cards with descriptions
     - Poor / Fair / Good pills for cosmetic, interior, mechanical, general
     - 6 dashed photo slots (Front quarter, Front, Driver's side, Passenger side, Rear, Interior) with an "N of 6" count
     - paint work Yes/No (Yes reveals paint quality)
     - accident damage Yes/No (Yes reveals multi-select damage types)
  4. **Recon & submit:** recon line rows (category select from `RECON_CATEGORIES` · area · estimate · remove), "+ Add recon line", live total; fee card "Submission fee R50.00" + checkbox + "Charged when you submit, whether or not dealers place cover."
- **Right rail:** live summary — photo, title, VIN, then Mileage, Service, Overall, Photos N/6, Recon est.
- **Success state:** lime check circle, "Submitted for valuation", explainer, "Back to Get cover" / "Submit another".
- **5b phone scan:**
  - Full-bleed dark camera view with a 250px circular cut-out and lime ring, "Fit the disc inside the circle".
  - Capture → bottom sheet "Disc decoded" (title, registration, disc expiry, VIN) → "Continue · step 1 of 4" / Re-scan.
  - Fallback: "Enter details manually".

### Account screens (`TradeApp Screens.dc.html`)
- **Sign in (1a / 1c):**
  - Left: logo, "Dealer portal", H1, tagline.
  - Right card: Email, Password, primary Sign in, secondary "Sign in with a passkey", Forgot password? / Request dealer access.
  - After password, a 6-digit code step (six 56px boxes) → Verify and continue.
- **Request access (1b):** 3-step explainer on the left; on the right a form (first name, surname, dealership, work email, mobile, province, role, referral code) → "Request received" confirmation.
- **History (2a):** search; pill filters with counts (All, Pending, Valued, Closed, No valuation); table (thumbnail, vehicle + km, reference mono, submitted, valuation, top cover, status pill); Export CSV.
- **VIN reports (2b):**
  - Left: report list (title, VIN mono, type, date, Ready/Processing pill, Download PDF).
  - Right: New VIN report form — VIN, Scan disc, plate, mileage, make, report-type radio rows (Accident & claim R100 / CarTrust R150), cost, Order report.
  - Ordering adds a Processing row.
- **Billing (2c):**
  - Total-due card: amount 56/600, debit-order line, Download statement, Invoice details.
  - "This month so far" lines.
  - Past months as an accordion (lines + Download PDF + Paid pill).
- **Rewards (2d):** metallic balance card; Earned / Spent / Refunded; referral code + Share; voucher tiles (single select) + delivery email + "Redeem · N pts" (balance drops); Points activity / Redemptions lists.
- **Profile (3a):**
  - Left nav + identity block + Sign out.
  - Cards: Contact, Company invoice details, Business address, Banking, Sign-in security (change password, passkeys, authenticator app), Notifications (4 toggles), Appearance (Night / Day pills — drive `ThemeContext`), Referral code.
  - Danger zone with a red border (`#e04a5f`).
- **Support (3b):** search, FAQ accordion (5 entries — copy is in the file), "Talk to us" (WhatsApp / Call / Email), Send feedback, links to Privacy and Why.
- **Privacy (3c):** sticky section index on the left (active = lime left border); content on the right. **The copy is a placeholder — use `docs/privacy-policy.md`.**
- **Why TradeApp (3d):** H1 "Trade with confidence.", 4 numbered cells (Verified dealers / TradeAPP valuation / Blind cover / Know the vehicle), Sign in / Request access buttons.

## Interactions & behaviour
- **Transitions:** 150ms ease-out on colour, border and background (per `design_guidelines.json`). No `transition: all`.
- **Press states:** primary buttons go one step darker (`#a3dc1e`); secondary buttons get a 7% text tint on hover; ghost buttons are text with a lime underline. Focus ring 2px lime, offset 2.
- **Optimistic outcomes:** saving an outcome updates the board, Home counters and detail immediately (`setDealOutcomeOptimistic` already exists).
- **Loading:**
  - TransUnion Refresh → "Refreshing" and "Fetching from TransUnion…" (keep the existing 502 / poll logic).
  - Recalls → "Checking…".
- **Validation:**
  - Give cover disabled until a number is entered.
  - Outcome save disabled until a buyer is chosen (done) or a reason is chosen (no deal), and a price exists.
  - Submit disabled until the fee checkbox is ticked.
- **Touch targets** ≥ 44px on phone (48 for primary).

## State (per screen)
- **Vehicle detail:**
  - `draft {outcome: 'done'|'nodeal'|null, buyer: coverId|'other'|'stock', final: number|null, reason}`
  - committed outcome on `sub.deal`
  - tab, sheet step (`outcome|buyer|price|reason`), `acceptOpen`
- **Give cover:** per-car `{val, status: waiting|given|declined}`; selected car; tab.
- **Submit:** step 1–4, form object (svc, warranty, maint, plan, overall, cos/int/mech/gen, photos{}, paint, paintQ, acc, dmg[], recon[], agree), submitted.
- **Theme:** dark / light via `ThemeContext`.

## Design tokens (monochrome + lime)
| Token | Dark | Light |
|---|---|---|
| bg | `#0A0A0A` | `#F5F5F3` |
| surface | `#161616` | `#EAEAE8` |
| text | `#F4F4F2` | `#0C0C0C` |
| text-muted | text @ 60% | text @ 60% |
| divider | text @ 15% | text @ 15% |
| accent (lime) | `#B6F22A` | `#B6F22A` |
| accent-pressed | `#A3DC1E` | `#A3DC1E` |
| on-accent | `#0A0A0A` | `#0C0C0C` |
| selected tint | lime @ 11–12% | lime @ 11–12% |
| warning (expiry) | `#E2B33C` | `#E2B33C` |
| danger | `#E04A5F` | `#E04A5F` |

**Lime usage:** fills, underlines and markers only. **Never use lime as text on the light ground** (about 1.3:1 contrast).

**Mileage hues:** `#3BA3D4`, `#4FC3A1`, `#E2B33C`, `#E57A3B`, `#E04A5F`.

**Other tokens:**
- **Radius:** buttons and inputs 8; cards 10–14; pills 999; avatar 50%. The repo's `radius` {sm 6, md 10, lg 16, pill 999} is a close fit.
- **Spacing:** use the repo's `spacing` {4, 8, 16, 24, 32, 48}.
- **Type:** keep `src/theme.ts` `type` and `fonts` (System + mono). Big money figures: System 800, tabular-nums, 28–56px depending on prominence.
- **Shadows:** `shadows.soft` for dialogs and sheets only.

## Assets
- `assets/tradeapp-logo-dark.png` / `tradeapp-logo-light.png`: italic lime wordmark, **cropped from a screenshot (low-res)**. Replace with the master SVG.
- `assets/transunion-on-dark.svg` / `-on-light.svg`: recoloured from `mobile/assets/transunion-logo.svg`.
- Icons: Lucide-style outlines at 1.5 stroke (Ionicons outline equivalents are fine).

## Files
- `design/Car Trade.dc.html` — trade flow: vehicle detail, submissions, give cover, home, get cover, submit.
- `design/TradeApp Screens.dc.html` — account, records and support screens.
- `design/support.js`, `design/_ds/…`, `design/assets/…` — needed to open the HTML locally (serve the folder, e.g. `npx serve design`).

## Suggested build order
1. **Tokens:** add lime accent, warning and selected tint to `ThemeContext` (both palettes).
2. **Vehicle detail 1a / 1d + outcome sheet:** the highest-value change.
3. **Get cover 4b / 4c:** accept flow + expiry.
4. **Give cover 1g / 1h:** focus panel + sticky cover box.
5. **Submissions board 1e / 1f:** retire `deal-outcomes.tsx` into it.
6. **Home 3a / 3c.**
7. **Submit stepper 5a / 5b.**
8. **Account screens.**

Ship behind a feature flag. Test locally with `npm run dev` (API on :8001, web on :3000), then on a device via Expo Go.
