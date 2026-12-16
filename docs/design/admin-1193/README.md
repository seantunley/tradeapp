# Desktop administration

Design review for [#1193](https://github.com/seantunley/tradeapp/issues/1193) · 16 December 2026

These 1440 × 900 renders use the PR components with synthetic data. The examples show how the workspace responds to a clear queue, incoming submissions and the two Beta features. No customer data or deployment screenshots are included.

## Overview

![Overview with a clear queue, monthly totals and VIN report mix](overview.webp)

## Pricing queue

The total comes from the full incoming count. Only the four newest cars appear in the preview.

![Six submissions, four previews and their waiting times](queue.webp)

## Dealer rating · Beta

Select a tier to narrow the list. Open the scoring guide for weights, thresholds and coverage rules.

![Private dealer scores and tier filters](dealer-rating.webp)

## Advertising · Beta

The status counters filter the inventory. A live booking missing an image is separate from placements with an image.

![Advertising inventory and controls](advertising.webp)

![Desktop booking editor](booking.webp)

## Light theme and collapsed navigation

![Light theme with collapsed sidebar](light-mode.webp)

## Open submission typography

The same synthetic submission at 1440 × 900, [before the review fix](submission-before.webp) and [after the review fix](submission-after.webp). The header now identifies Submissions. The submission reference and VIN use monospace, and the price panel uses the system number font with tabular digits.

![Submission with restored reference and price typography](submission-after.webp)

## Verification

Rendered the same components first in isolation with supplied screen state, then through AdminShell, WebAdminDashboard and their data hooks with stubbed routes, identity and API responses. Compared the original PNGs before WebP compression. Nine states at each of 1280 × 720, 1440 × 900 and 1920 × 1080 covered the six workspace examples above plus the scoring guide, a zero-activity month and failed reads. The only pixel difference was 127 edge pixels on the 1280 overview, each at most one colour level apart. No layout or copy differences. The separate NOC walls and phone layouts are outside this review.

The open submission was checked separately at all three widths. In Chromium the VIN and reference computed to monospace and prices kept tabular digits. Additional probes using the dashboard style sheet confirmed the same behaviour for rowRef, detailRef, heroOutOf, monoValue, reconAmount and priceBadge. These probes check styles independently of which car tab uses them.
