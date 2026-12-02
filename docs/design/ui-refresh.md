# UI refresh (December 2026)

The redesign keeps every dealer function of the current app and changes how it looks and is laid out. The screens are
drawn on a design canvas: desktop and phone versions of each screen, plus pop-ups and empty states.

Canvas: https://claude.ai/artifact/YFTAsnx6dLsfnH3yuDhk5i (private to its owner until shared)

Admin screens are out of scope for now.

## Principles

- Two jobs first: **Get cover** and **Give cover**. Home shows only those two; everything else is one tap away.
- Trade only. Nothing is addressed to the public.
- Black, white and grey, with one accent: the lime from the logo (`#ABFB0A`).
- Depth from raised cards, lit top edges and deep shadows, not from colour.
- Pop-ups are centred cards, never sheets sliding up from the bottom (owner decision, 2 December 2026).

## Tokens

| Token | Dark | Light | Use |
| --- | --- | --- | --- |
| `cta` | `#ABFB0A` | `#000000` | Filled primary buttons and selected fills |
| `onPrimary` | `#000000` | `#FFFFFF` | Text and icons on `cta` |
| `primary` | `#FFFFFF` | `#000000` | Text, icons and outlines in the primary colour |
| `card` | `#111111` | `#FFFFFF` | Card surface |
| `border` | `#222222` | `#E2E2E2` | Card and input edges |
| `textSecondary` | `#8E8E93` | `#5A5A5F` | Labels and supporting text |

Radius: 10 (inputs), 16 to 20 (cards), pill (buttons). Labels are 11 px, bold, uppercase, 1.2 letter spacing.

## Screens on the canvas and their routes

| Canvas screen | Route | Notes |
| --- | --- | --- |
| Home | `(app)/index` | Get cover and Give cover only; links to submissions, deal outcomes and Why TradeApp |
| Scan licence disc | `(app)/scan` | Camera, upload, enter VIN or plate |
| Submit vehicle | `(app)/submit` | All current fields; ratings are buttons, not a sliding scale |
| Vehicle | `(app)/vehicle/[id]` | Offer, cover, my offer, deal outcome, market comparison, details, history, recon, photos, reports |
| Your cover | `(app)/vehicle/[id]` (cover panel) | Blind offers received |
| Give cover | `(app)/cover` | Waiting, cover given, declined |
| My submissions | `(app)/submissions` | Counts, search, filters |
| Deal outcomes | `(app)/deal-outcomes` | Pending, deal done, no deal |
| History | `(app)/history` | Search and status filters |
| Billing | `(app)/billing` | Total due, this month, past months |
| VIN reports, New VIN report | `(app)/vin-reports` | Order and view reports |
| Rewards | `(app)/rewards` | Balance, referral, redeem, activity, redemptions |
| Profile | `(app)/profile` | Contact, invoice details, address, banking, security, notifications, appearance |
| Support, Privacy policy | `support`, `privacy` | |
| Why TradeApp | new | The home tiles and featured partners move here |
| Sign in, Request access, Forgot, Reset | `(auth)/*` | |

Pop-ups drawn: choose make, confirm submission, vehicle submitted, reset submission, offer terms, camera access,
no scan detected, redeem voucher, delete account, company invoice details.

Empty states drawn: no submissions, no matches, nothing waiting for cover, no cover offers yet, no reports ordered,
nothing billable, submission expired, no offer made, report failed.

## Additions that are not in the current app

These need a product decision and, for the first two, backend data before they are built:

- A trade and retail **range** with a dial, beside the single TradeApp offer.
- "What moved the value" (the factors behind the offer).
- A **Province** field on submission.
- One overall condition choice (Excellent, Very good, Good, Fair) above the four ratings.

## Rollout

The app is about 74,000 lines of TypeScript with separate native and wide-web layouts, so the redesign lands in
reviewable steps. Each step keeps every function working and can be checked on a device before the next.

1. **Brand foundation** (this change): new logo, the `cta` token, lime filled buttons in the dark theme.
2. Shared surfaces: card, button, input and pop-up styles to match the canvas.
3. Home: Get cover and Give cover only; tiles and partners move to Why TradeApp.
4. Submit: section layout, button ratings, confirm step.
5. Vehicle: offer, cover and market layout.
6. Cover, submissions, deal outcomes, history.
7. Billing, VIN reports, rewards, profile, support, sign-in.
8. Empty states and pop-ups not covered above.
