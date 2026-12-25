# Submission vehicle detail

The owner's submission route `/vehicle/[id]` is rebuilt around the supplied reference. Desktop dealer pages now use the 208px left sidebar; existing routes, feature flags, group switching and the phone navigation are retained.

## Visual target

![Supplied vehicle detail reference](reference.webp)

The reference is where the page started. Since 25 December 2026 (#1530) the desktop page follows the owner's approved cover detail mockup instead: a values row, a large photo beside the covers, then details, timeline, listings, condition and reports, all in view with no tabs. It is one arrangement scaled to the window, the same on a laptop and a wide screen. The phone route retains its existing mobile layout.

All production content comes from the existing authenticated vehicle view model. No example dealers, amounts, photos or timestamps are embedded in application code. The image crops in `fixtures/` are test-only crops of the supplied reference.

## Implemented screen

![Actual Expo screen at the reference dimensions](rendered-1536x459.webp)

[Full desktop workspace](rendered-1536x900.webp) · [1280px layout](rendered-1280x720.webp) · [1024px layout](rendered-1024x768.webp) · [Phone](mobile-390x844.webp) · [Read-only and empty state](empty-readonly.webp)

These are lossless captures of the app with browser-intercepted fixtures. Real vehicles retain their own photos and values, and the app uses its existing vector brand marks.

## Working controls

- Navigation and Back to Submissions use the existing routes. The active navigation state follows the route, with Rewards following its feature flag.
- Thumbnail selection and previous/next arrows change the hero image; enlarge opens a keyboard-dismissable photo dialog.
- Live market listings, Condition & recon and Reports show the existing data and report actions.
- Deal done and No deal use the existing outcome sheets, permission checks, validation and API. Reopening an outcome remains available.
- Contact opens the actual dealer's phone and WhatsApp options; it is disabled when no phone is available.
- Trust Report opens its options; the PDF is asked for only from there.
- VIN and M&M code are in Vehicle details.

## Data semantics

The gauge calculates the mean of open covers against the current trade value. The reference's sample amounts calculate to **+0.8%**, rather than its illustrated +0.9%; the UI shows the correct calculation. The needle maps -10% to +10% and clamps visually while the label keeps the real percentage. Missing or nonpositive trade values show an unavailable gauge. Estimated prices keep their estimate label; prior TransUnion values never become the current value.

Times display in SAST. The timer uses the actual feed expiry and says when the feed has ended or its time is unavailable. Timeline steps reflect submission/valuation/outcome fields; “Checks completed” refers to the submission valuation step, not optional purchased reports.

## Repeatable browser verification

Install the frontend dependencies and Python Playwright and Pillow with Chromium. Start Expo in `mobile/`:

```sh
EXPO_UNSTABLE_BONJOUR=0 EXPO_PUBLIC_WEB_SESSION_COOKIE=true EXPO_PUBLIC_BACKEND_URL=http://localhost:8081 npx expo start --web --no-dev --localhost --port 8081
```

From the repository root:

```sh
python scripts/check_vehicle_detail_mockup.py http://localhost:8081
```

Set `CHROMIUM_PATH` if using an existing Chromium executable. The script intercepts the API in the browser using deterministic fixtures and does not write to a real account. It checks gallery interaction, contact dialog, the same layout at four window widths, outcome validation and saves, PDF request, read-only/empty states, desktop and phone containment. Screenshots are renders of the actual Expo route, not a separate HTML mockup. This verifies frontend behavior; it does not replace live-backend integration checks.

## Validation — 10 December 2026

- Full frontend suite: **114 suites passed; 900 tests passed, 1 skipped**.
- TypeScript: no errors.
- Targeted lint: no errors in the changed implementation and new tests. The existing layout test retains its six pre-existing `require` warnings.
- Production Expo web export: passed.
- Browser interaction and screenshots: passed at 1536×459, 1536×900, 1280×720, 1024×768 and 390×844, including permission-restricted and empty states.
- The regression suite also verifies that outcome drafts survive desktop/phone resizing and that open covers remain selectable after the feed ends.

Backend responses and PDF bytes are fixtures in the browser check. The tests verify that the existing action requests are made correctly; they do not claim a live backend or real PDF-content audit.
