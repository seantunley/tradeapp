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

## Verification

Rendered the same components first in isolation with supplied screen state, then through AdminShell, WebAdminDashboard and their data hooks with stubbed routes, identity and API responses. Compared the original PNGs before WebP compression. Nine states at each of 1280 × 720, 1440 × 900 and 1920 × 1080 covered the six examples above plus the scoring guide, a zero-activity month and failed reads. The only pixel difference was 108 edge pixels on the 1280 overview, each at most one colour level apart. No layout or copy differences. The separate NOC walls and phone layouts are outside this review.
