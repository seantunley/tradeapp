# Submission vehicle detail

The owner's submission route `/vehicle/[id]` is rebuilt around the supplied reference. Desktop dealer pages now use the 208px left sidebar; existing routes, feature flags, group switching and the phone navigation are retained.

## Visual target

![Supplied vehicle detail reference](reference.webp)

The desktop layout uses a full-width workspace with the title and four tabs above a gallery, vertical submission timeline, vehicle facts, current trade/retail values, open-cover outcome panel, gauge and compact cover comparison table. It stacks the main columns below 1440px so prices and actions remain readable. The phone route retains its existing mobile layout.

All production content comes from the existing authenticated vehicle view model. No example dealers, amounts, photos or timestamps are embedded in application code. The image crops in `fixtures/` are test-only crops of the supplied reference.

## Working controls

- Navigation and Back to Submissions use the existing routes. The active navigation state follows the route, with Rewards following its feature flag.
- Thumbnail selection and previous/next arrows change the hero image; enlarge opens a keyboard-dismissable photo dialog.
- Market, Recon, Reports and History show the existing data and report actions.
- Deal done and No deal use the existing outcome sheets, permission checks, validation and API. Reopening an outcome remains available.
- Contact opens the actual dealer's phone and WhatsApp options; it is disabled when no phone is available.
- Trust Report invokes the existing PDF download action.
- VIN, M&M code, private purchase offer and market listing links remain below the primary workspace.

## Data semantics

The gauge calculates the mean of open covers against the current trade value. The reference's sample amounts calculate to **+0.8%**, rather than its illustrated +0.9%; the UI shows the correct calculation. The needle maps -10% to +10% and clamps visually while the label keeps the real percentage. Missing or nonpositive trade values show an unavailable gauge. Estimated prices keep their estimate label; prior TransUnion values never become the current value.

Times display in SAST. The timer uses the actual feed expiry and says when the feed has ended or its time is unavailable. Timeline steps reflect submission/valuation/outcome fields; “Checks completed” refers to the submission valuation step, not optional purchased reports.

## Repeatable browser verification

Install the frontend dependencies and Python Playwright with Chromium. Start Expo in `mobile/`:

```sh
EXPO_UNSTABLE_BONJOUR=0 EXPO_PUBLIC_WEB_SESSION_COOKIE=true EXPO_PUBLIC_BACKEND_URL=http://localhost:8081 npx expo start --web --no-dev --localhost --port 8081
```

From the repository root:

```sh
python scripts/check_vehicle_detail_mockup.py http://localhost:8081
```

Set `CHROMIUM_PATH` if using an existing Chromium executable. The script intercepts the API in the browser using deterministic fixtures and does not write to a real account. It checks gallery interaction, contact dialog, tabs, outcome validation and saves, PDF request, read-only/empty states, desktop and phone containment. Screenshots are renders of the actual Expo route, not a separate HTML mockup. This verifies frontend behavior; it does not replace live-backend integration checks.
