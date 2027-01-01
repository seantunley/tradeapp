# Dealer vehicle lists

[PR #942](https://github.com/seantunley/tradeapp/pull/942) links the initial study comparisons and the wide-screen correction. The screenshots use synthetic vehicles and stock photos. Phone captures use a narrow browser viewport. Home and History are scrolled to the list.

The Vehicle column in My Valuations occupies 376 px including padding on wide screens and 292 px on laptops. The six data columns share the remaining space, with a smaller share for Covers. Highest cover is right-aligned. List view offers TA number, plate and mileage under More sorts. Blocks offers all sort options.

All five desktop vehicle lists show paired chevrons on sortable headings and a single arrow for the selected direction. Click anywhere in a heading or focus it and press Enter or Space. Select the same heading again to reverse the order.

## Differences from the study

- Phone countdowns identify the live feed, with stronger amber in the last hour. The app retains the dealer sidebar, navigation, controls, layout preference, action labels and filter counts. The study’s screen selector and label comparison controls are excluded. Table height follows the available space. Long lists scroll below the fixed heading.
- My Valuations keeps the existing status labels, including Off feed for a closed valuation. The phone labels the amount Sold for when a completed sale has a price and Highest cover otherwise. Desktop shows the highest cover. Earlier years show a date with the year. All times use SAST.
- At laptop widths the photos and text shrink. Home and My Valuations omit the plate from compact rows unless sorting by plate. Search still matches plates. The sort menu keeps TA number, mileage and plate available.
- Home keeps the activity panel and worklist priority. The sample includes both owned and cover-queue vehicles. Phone cards retain cover activity and the relevant next action.
- Get cover keeps the scan and manual entry controls above the current valuations. Phone users still go straight to the scanner. Give cover kept its one-car view on phones until #1673 made it a scrolling list. The phone comparison shows the Given list with the agent's cover and province. Give cover can expand inline on desktop.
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
