# Phone browser comparisons for #1070

All captures use Chromium, synthetic dealer records, stock vehicle photos and local API responses. The phone reference is the #1064 component set on `d98fc578` rendered through React Native Web. An isolated build selected the native branches for the phone screens and imported the two native screen files. The PR column uses the normal production web export. These are browser renders. Device checks remain open.

## Phone screens at 390 × 844

The Get cover hub, Give cover feed, Covers received, More and Submit captures matched the reference byte for byte. The filter and detail layouts match visually. The web detail uses the browser dialog stack so the report and confirmation can receive focus above it.

| Screen | #1064 reference | #1073 phone web |
| --- | --- | --- |
| Get cover | ![Get cover reference](ref-get.jpg) | ![Get cover on phone web](fix-get.jpg) |
| Give cover | ![Give cover reference](ref-give.jpg) | ![Give cover on phone web](fix-give.jpg) |
| Filters with one match | ![Filters with one match reference](ref-filters.jpg) | ![Filters with one match on phone web](fix-filters.jpg) |
| Vehicle detail | ![Vehicle detail reference](ref-detail.jpg) | ![Vehicle detail on phone web](fix-detail.jpg) |
| Covers received | ![Covers received reference](ref-owner.jpg) | ![Covers received on phone web](fix-owner.jpg) |
| More | ![More reference](ref-more.jpg) | ![More on phone web](fix-more.jpg) |
| Submit step 1 | ![Submit step 1 reference](ref-submit.jpg) | ![Submit step 1 on phone web](fix-submit.jpg) |

## Browser dialogs at 390 × 844

The previous browser price sheet went directly to confirmation. The shared flow now shows the amount against trade before the final button. Closing the confirmation kept the entered amount. No cover was submitted.

The native modal in the reference harness intercepted browser input over the report. In the PR the report sits on top. Chromium offered its external PDF viewer fallback for the sample PDF. Escape returned to the same car, then to the filtered feed.

| Check | Comparison | #1073 phone web |
| --- | --- | --- |
| Price | ![Previous web price sheet](base-price.jpg) | ![Price review before submission](fix-price.jpg) |
| Trust Report | ![Vehicle before opening report](fix-detail.jpg) | ![Report above vehicle detail](fix-report.jpg) |

## Get cover at the desktop breakpoint

At 959 × 844 the [phone hub](fix-959.jpg) still has the bottom tabs. At 960 the desktop sidebar and method picker appear. Each desktop capture matched its baseline JPEG byte for byte.

| Viewport | Main at d98fc578 | #1073 |
| --- | --- | --- |
| 960 × 844 | ![Main at 960](base-960.jpg) | ![PR at 960](fix-960.jpg) |
| 1280 × 720 | ![Main at 1280](base-1280.jpg) | ![PR at 1280](fix-1280.jpg) |
| 1440 × 900 | ![Main at 1440](base-1440.jpg) | ![PR at 1440](fix-1440.jpg) |

## Interaction checks

- In a phone tab and with standalone display mode simulated, the chooser opened from the upload tap. Selecting a stock image routed to Scan with a gallery key. Back returned to the hub. Previous and Next changed cars.
- With emulated touch at 390 × 600, swiping left moved to car two and a vertical drag scrolled the page without changing cars. Applying the Trust Report filter reduced two cars to one.
- Browser Back from the in-feed detail returned to the previously visited page. The detail has no separate history entry. Use its own Back control to return to the feed.
- Before testing with dealers, check iOS and Android browser tabs and installed PWAs on dev for camera and chooser permissions, cancellation, Back gestures, swipe versus scroll, safe areas, the soft keyboard and PDF viewing.
