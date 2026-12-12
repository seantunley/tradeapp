# Dealer vehicle lists

The left side of each comparison shows the approved study. The right side shows the web export with synthetic vehicles and stock photos. The phone captures use a narrow browser viewport. Home and History are scrolled to the list.

| Screen | 1440 × 900 | 1280 × 720 | 390 × 844 |
| --- | --- | --- | --- |
| My Valuations | [Desktop](mine-1440.webp) | [Laptop](mine-1280.webp) | [Phone](mine-390.webp) |
| Get cover | [Desktop](get-1440.webp) | [Laptop](get-1280.webp) | Scanner unchanged |
| Give cover | [Desktop](give-1440.webp) | [Laptop](give-1280.webp) | [Phone](give-390.webp) |
| History, My cars | [Desktop](past-1440.webp) | [Laptop](past-1280.webp) | [Phone](past-390.webp) |
| Home worklist | [Desktop](home-1440.webp) | [Laptop](home-1280.webp) | [Phone](home-390.webp) |

### My Valuations on wide screens

The [2160 px comparison](mine-wide.webp) shows the original pull request above the corrected table. The Vehicle column previously took all spare width. It now occupies 377 px including padding on wide screens and 293 px on laptops. The six data columns share the remaining space, with a smaller share for Covers. Open keeps its existing width.

## Differences from the study

- The app retains the dealer sidebar, navigation, controls, layout preference, action labels and filter counts. The study’s screen selector and label comparison controls are excluded. Table height follows the available space. Long lists scroll below the fixed heading.
- My Valuations keeps the existing status labels, including Off feed for a closed valuation. The phone amount remains the sale price for a completed sale when available. Desktop shows the highest cover. Earlier years show a date with the year. All times use SAST.
- At laptop widths the photos and text shrink. Home and My Valuations omit the plate from compact rows unless sorting by plate. Search still matches plates. The sort menu keeps TA number, mileage and plate available.
- Home keeps the activity panel and worklist priority. The sample includes both owned and cover-queue vehicles. Phone cards retain cover activity and the relevant next action.
- Get cover keeps the scan and manual entry controls above the current valuations. Phone users still go straight to the scanner. Give cover keeps its Waiting swipe feed on phones. The phone comparison shows the Given list with the agent's cover and province. Give cover can expand inline on desktop.
- History retains timeframes, export and the separate Covers given tab. My cars uses the compact layout. A source is shown on the phone only when supplied by the existing record.

## Local verification

Chromium checks used an offline Expo web export, intercepted API responses and the same fixtures on both builds. Both desktop widths fit all five tables without horizontal scrolling. Checks covered changing layouts, selecting a row with the keyboard, opening with Enter, expanding and closing a cover, searching and filtering valuations, and ordering by price, reference, mileage and plate.

For the timing check at `4180c219`, each new browser page received the same 100 valuations with five repeated thumbnail URLs. After one warm-up per build and width, five runs alternated order. The metric measures navigation through two animation frames after all 100 row elements appear. It includes application startup. These local measurements do not establish production latency or native performance.

| My Valuations | Main at `72f766b7` | Updated |
| --- | ---: | ---: |
| Desktop median, 1440 px | 1,045 ms | 965 ms |
| Phone web median, 390 px | 948 ms | 925 ms |
| Valuations requests per load | 1 | 1 |
| Web JavaScript, raw bytes | 5,330,816 | 5,332,024 |
| Web JavaScript, gzip level 6 bytes | 1,367,314 | 1,368,213 |

The card layout adds elements on phones. The desktop rows use fewer elements. The list uses the existing thumbnail and data responses, with no new supplier calls or database requests.
