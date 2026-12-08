---
name: TradeAPP Car Feed
description: The dealer portal's design system (adopted 7 December 2026, #474). Each car fills the screen, and the next car is one flick away. Visual contract only; behaviour follows the backend and current app.
world: "pop-culture-shelf-vertical-video-feed-surface"
colors:
  void: "#0A0A0A"
  ink: "#121316"
  slate: "#1E2026"
  mist: "#2A2F39"
  fog: "#5A6472"
  dusk: "#8B857E"
  sand: "#C7B9A6"
  paper: "#E9E4DC"
  white: "#FFFFFF"
  amber: "#FFB86B"
  red: "#FF6B6B"
  green: "#7FD8A4"
typography:
  text-xs:
    fontFamily: "Schibsted Grotesk, system-ui, sans-serif"
    fontSize: "12px"
    fontWeight: 600
    lineHeight: 1.5
  text-sm:
    fontFamily: "Schibsted Grotesk, system-ui, sans-serif"
    fontSize: "14px"
    fontWeight: 400
    lineHeight: 1.5
  text-md:
    fontFamily: "Schibsted Grotesk, system-ui, sans-serif"
    fontSize: "16px"
    fontWeight: 400
    lineHeight: 1.5
  text-lg:
    fontFamily: "Schibsted Grotesk, system-ui, sans-serif"
    fontSize: "18px"
    fontWeight: 400
    lineHeight: 1.5
  display-sm:
    fontFamily: "Antonio, Arial Narrow, sans-serif"
    fontSize: "24px"
    fontWeight: 600
    lineHeight: 1.1
  display-md:
    fontFamily: "Antonio, Arial Narrow, sans-serif"
    fontSize: "40px"
    fontWeight: 700
    lineHeight: 0.98
  display-lg:
    fontFamily: "Antonio, Arial Narrow, sans-serif"
    fontSize: "64px"
    fontWeight: 700
    lineHeight: 0.98
  display-xl:
    fontFamily: "Antonio, Arial Narrow, sans-serif"
    fontSize: "96px"
    fontWeight: 700
    lineHeight: 0.95
rounded:
  bar: "2px"
  bar-thick: "3px"
  plate: "5px"
  focus: "6px"
  nav: "8px"
  thumb: "10px"
  thumb-lg: "12px"
  field: "14px"
  tile: "20px"
  panel: "24px"
  pill: "999px"
  circle: "50%"
spacing:
  xxs: "4px"
  xs: "6px"
  sm: "8px"
  md: "10px"
  lg: "14px"
  xl: "16px"
  xxl: "20px"
  section: "22px"
  gutter: "18px"
  gutter-desktop: "40px"
  stage-desktop: "48px"
components:
  button-primary:
    backgroundColor: "{colors.white}"
    textColor: "{colors.void}"
    typography: "{typography.text-md}"
    rounded: "{rounded.pill}"
    padding: "0 22px"
    height: "52px"
  button-primary-hover:
    backgroundColor: "{colors.sand}"
  button-ghost:
    backgroundColor: "transparent"
    textColor: "{colors.white}"
    typography: "{typography.text-md}"
    rounded: "{rounded.pill}"
    padding: "0 22px"
    height: "52px"
  button-danger:
    backgroundColor: "transparent"
    textColor: "{colors.red}"
    rounded: "{rounded.pill}"
    padding: "0 22px"
    height: "52px"
  button-sm:
    typography: "{typography.text-sm}"
    rounded: "{rounded.pill}"
    padding: "0 16px"
    height: "40px"
  chip:
    backgroundColor: "transparent"
    textColor: "{colors.sand}"
    typography: "{typography.text-sm}"
    rounded: "{rounded.pill}"
    padding: "0 18px"
    height: "44px"
  chip-selected:
    backgroundColor: "{colors.white}"
    textColor: "{colors.void}"
  input:
    backgroundColor: "{colors.ink}"
    textColor: "{colors.white}"
    typography: "{typography.text-md}"
    rounded: "{rounded.field}"
    padding: "0 14px"
    height: "52px"
  panel:
    backgroundColor: "transparent"
    textColor: "{colors.white}"
    padding: "20px 0 6px"
  callout:
    backgroundColor: "rgba(255,184,107,.12)"
    textColor: "{colors.white}"
    rounded: "{rounded.field}"
    padding: "14px 16px"
  callout-ok:
    backgroundColor: "rgba(127,216,164,.12)"
  callout-dim:
    backgroundColor: "{colors.ink}"
  tag:
    backgroundColor: "{colors.white}"
    textColor: "{colors.void}"
    typography: "{typography.text-xs}"
    rounded: "{rounded.pill}"
    padding: "0 10px"
    height: "26px"
  tag-amber:
    backgroundColor: "{colors.amber}"
  tag-green:
    backgroundColor: "{colors.green}"
  tag-red:
    backgroundColor: "{colors.red}"
  tag-dim:
    backgroundColor: "{colors.mist}"
    textColor: "{colors.white}"
  plate:
    backgroundColor: "transparent"
    textColor: "{colors.white}"
    rounded: "{rounded.plate}"
    padding: "0 9px"
    height: "26px"
  glyph:
    backgroundColor: "rgba(10,10,10,.55)"
    textColor: "{colors.white}"
    rounded: "{rounded.circle}"
    size: "52px"
  glyph-engaged:
    backgroundColor: "{colors.white}"
    textColor: "{colors.void}"
  glyph-place:
    backgroundColor: "{colors.white}"
    textColor: "{colors.void}"
    rounded: "{rounded.circle}"
    size: "66px"
  glyph-place-done:
    backgroundColor: "{colors.green}"
  toggle:
    backgroundColor: "{colors.mist}"
    rounded: "{rounded.pill}"
    width: "52px"
    height: "30px"
  toggle-on:
    backgroundColor: "{colors.white}"
  sheet:
    backgroundColor: "{colors.ink}"
    textColor: "{colors.white}"
    rounded: "{rounded.panel}"
    padding: "10px 22px 24px"
  tile:
    backgroundColor: "{colors.slate}"
    textColor: "{colors.white}"
    rounded: "{rounded.tile}"
    height: "200px"
---

<!-- Two contracts: this file is the visual contract for the dealer portal (adopted by the owner on 7 December 2026, #474). Behaviour, data, permissions and security follow the backend and the current app, plus the owner's recorded rules; where the prototype disagrees on behaviour, they win. The earlier dealer redesign handoff and its Barlow fonts are superseded for visuals. The prototype (index.html, styles.css, desktop.css, app.js, data.js, privacy.js) runs on sample data in the browser only; see README.md for what is mock and what is real. -->

# Design System: TradeAPP Car Feed (adopted for the dealer portal, 7 December 2026)

## Overview

**Creative North Star: "One Car Owns the Screen"**

The owner adopted this design for the dealer portal on 7 December 2026: the app is re-skinned to it and its screens are built to match. It is a working prototype of every dealer screen in the catalog's full-screen vertical-feed world (world `pop-culture-shelf-vertical-video-feed-surface`, seed `fa178cf936fd3710`). Its centre is the Give cover feed. Each waiting car fills the screen edge to edge, and the next car is one flick away. A dealer places a blind cover with a thumb on the right-hand rail. Everything else follows the feed's look: near-black grounds, car photos under dark gradients, white type and white controls. Colour is kept for status.

Density is low and the type is loud. Car names, headings and money are set in tall condensed capitals (Antonio). Everything you read is in Schibsted Grotesk. On the phone there are no boxes: sections are split by hairline rules, lists are rows on hairlines, and choices are rows of pills. Depth comes from the photos and their gradients, never from cards, shadows or blur. The world is phone-first. On desktop it becomes a top bar with left-aligned layouts that fill the window: a filmstrip plus stage for the feed, and split columns for detail, wizard, profile and policy pages.

**Key Characteristics:**
- Full-bleed car photography under a void gradient scrim; white type set straight onto it.
- A vertical scroll-snap feed with one card per viewport, a right rail of circular glyph buttons and position dots.
- Exactly eight type sizes: Schibsted Grotesk text at 12, 14, 16 and 18px; Antonio display at 24, 40, 64 and 96px.
- Hairline-split sections, hairline row lists and pill rows on the phone. On desktop, each block (table, panel, rail block) has its own bordered surface so blocks never fade into each other (owner request, 7 December 2026). No icon rows.
- White is the interface colour. Amber, green and red appear only as status, either as tinted blocks or as solid tags.
- Left-aligned layouts with 18px (phone) and 40px (desktop) gutters, never a centred column.

## Colors

A near-black, slightly cool ladder of grounds, a warm sand for secondary text, white as the only interactive colour, and three status hues.

### Primary
- **Interface White** (white): every interactive fill and stroke. That covers primary buttons, selected chips, engaged glyphs, switches that are on, licence plates, the focus ring and primary text.

### Secondary
- **Dune Sand** (sand): secondary text, which covers labels, hints, meta lines, figure captions and unselected chips. It's also the hover fill for the primary button and the text-selection colour.
- **Warm Paper** (paper): long-form reading text. It's used for the lead paragraph style (18px, at most 56ch) on the Submitted confirmation, for the Why TradeAPP story and for the privacy policy. It's softer than white for running paragraphs.

### Tertiary (status only)
- **Closing Amber** (amber): a decision is due within hours. It's used when a car you can give cover on leaves the live feed within 24 hours (covers themselves never close on a timer, #454), urgent times and the default callout tint (12% alpha).
- **Placed Green** (green): something done or accepted. It's used on the confirmed Place cover glyph, the green tag and the ok callout tint (12% alpha).
- **Lapse Red** (red): errors and destructive actions. It's used on field errors and invalid-field strokes, the danger button outline, the red tag and danger section headings.

### Neutral
- **Void** (void): the page ground, the tab bar and top bar, and the end colour of every photo scrim.
- **Ink** (ink): fields, the bottom sheet, the dim callout and the hover fill on desktop navigation.
- **Slate** (slate): placeholders behind photos, the current wizard step and the current filmstrip row.
- **Mist** (mist): every hairline, every resting stroke on chips, pills and fields, the dim tag, switches that are off, and the empty segments of progress bars.
- **Fog** (fog): link underlines, the dashed borders on empty photo slots and the wizard step dots.
- **Dusk** (dusk): inactive tab and top-bar labels, and placeholders.

### Named Rules
**The White Is the Interface Rule.** Every control strokes or fills in white. Status hues mark state, never a primary action. One exception: a destructive action uses a red outline.

**The Tint, Not the Box Rule.** A status message is a block tinted at 12% (amber, green or ink) with a coloured bold lead line. It has no icon, no side bar and no border.

### Day mode (#521)
Night is the default. Day is the dealer's choice under Profile → Appearance (Night / Day), as in the app's own Appearance setting, and it is kept on the device. Day mode gives each token a second value and keeps its role, so no screen changes. In Day mode "white" means the ink that controls are drawn in.

| Token | Night | Day | Day contrast |
|---|---|---|---|
| void (ground) | #0A0A0A | #F4F1EB | |
| ink (fields, blocks, sheet) | #121316 | #FFFFFF | |
| slate (selected, hover, photo placeholder) | #1E2026 | #E8E3DA | |
| mist (hairlines, resting strokes) | #2A2F39 | #D8D1C5 | |
| fog (link underline, dashed slots) | #5A6472 | #A0978A | |
| dusk (inactive nav, placeholders) | #8B857E | #6E665C | 5.0:1 on void |
| sand (secondary text) | #C7B9A6 | #675A4A | 5.9:1 on void |
| paper (reading text) | #E9E4DC | #2A2621 | 13.3:1 on void |
| white (controls, primary text) | #FFFFFF | #101214 | 16.7:1 on void |
| amber / green / red (status) | #FFB86B / #7FD8A4 / #FF6B6B | #9A5000 / #17723F / #B8322A | 5.3:1 on void, each |
| head (desktop table heads) | #0F1013 | #F7F4EF | |
| deep (open table row, gauge face) | #16181D | #FAF8F4 | |
| amber and green tints | 12% of the Night hue | 10% of the Day hue | |

**The Photos Stay Night Rule.** Anything set on a car photo or on the camera keeps the Night palette in Day mode, with white type on a dark scrim. That covers the phone feed card and its header, the car hero, the phone's photo tiles on Home, the sign-in photo, the Why TradeAPP story, the camera and its desktop stage, and the labels on photo thumbnails. The rest of the screen goes light around them. In Day mode the Give cover list tabs (Given, Declined) have no photo behind them, so they take the Day palette.

**The Charcoal Logo Rule.** On a Day ground the logo is all charcoal (#101214), with APP knocked out in white (`assets/brand/TradeApp-Primary-Charcoal.svg`). The brand kit says never to put white-and-lime on white. On a photo the logo stays white and lime.

## Typography

**Display Font:** Antonio (fallback Arial Narrow), self-hosted variable woff2, weights 100 to 700
**Body Font:** Schibsted Grotesk (fallback system-ui), self-hosted variable woff2, weights 400 to 900

**Character:** Antonio is a tall, narrow face in capitals that turns car names and rand amounts into a scoreboard. Schibsted Grotesk is a sturdy, slightly editorial grotesk that carries all the reading.

### Hierarchy
- **Display XL** (Antonio 700, 96px, 0.95): desktop sign-in and story headlines only.
- **Display LG** (Antonio 700, 64px, 0.95 to 0.98): desktop page titles, desktop feed card names and the phone story hero.
- **Display MD** (Antonio 600 to 700, 40px, 0.98 to 1.15): phone page titles, feed and hero car names, sheet titles, the leading amount on the top cover and on tiles, and big figures.
- **Display SM** (Antonio 600, 24px, 1.05 to 1.15): panel and section heads, list and row names, figures, cover amounts, the input "R" prefix, the logo and accordion rows.
- **Text LG** (Schibsted 400, 18px): the lead paragraph style (paper colour, at most 56ch) and story paragraphs, wizard step names on desktop (in Antonio), and monospaced-style values such as VINs.
- **Text MD** (Schibsted 400 to 600, 16px): the base body size. It's also used for buttons, input values, menu rows and definition values.
- **Text SM** (Schibsted 400 to 600, 14px): labels, hints, meta lines, chips, pills, tabs inside pages, toasts and table text.
- **Text XS** (Schibsted 600, 12px): tags, tab-bar captions, rail captions, photo provenance labels, timeline captions and meter scales.

### Named Rules
**The Eight Sizes Rule.** Only 12, 14, 16, 18, 24, 40, 64 and 96px exist. A new element takes the nearest step; it never adds a size.

**The Caps Are for Cars and Money Rule.** Antonio is always uppercase. It's used for names, headings, plates and figures, never for sentences. Every number that can change uses tabular figures.

## Layout

The layout is phone-first, with one main breakpoint at 960px. Form grids also split into two columns from 600px.

- **Phone:** content sits in an 18px gutter, left-aligned. A fixed 72px tab bar runs along the bottom, including the safe-area inset (Home, Submissions, Give cover, History, More). The feed fills the viewport above the tab bar. Each card is 100% of the feed's height, card text sits bottom-left with a 92px right margin kept free for the rail, the rail sits 12px from the right edge, and the dots sit 6px from it.
- **Desktop (960px and up):** a 64px sticky top bar replaces the tab bar, and the gutter grows to 40px. Feed: a 320px filmstrip plus a stage that fills the rest of the window, with 48px stage insets. Detail pages split 1.25fr to 1fr, and the right column is sticky. Wizard: 260px step list, form, 320px summary. Profile: 240px nav plus content. Policy: 260px nav plus text. Home: a to-do table as the main column (cars ready to sell and cars to give cover on, with filter chips, J/K row keys and a "Time left" column), plus a rail of bordered blocks for This month, Recent activity, Market and News. The page fills the window and the to-do list scrolls inside its own block. Every desktop table follows the same fit-to-window rule. Sign-in: photo and form split 1.4 to 1. The form's fields are 440px wide and anchored to the left of their half.
- **Measure:** content may stop short of the right edge, as in reading text (52 to 72ch) and short forms (360 to 640px), but it stays anchored left at the gutter.
- **Rhythm:** sections are hairline panels, 20px above and 6px below, with 14px between their children. Detail columns stack at 16px. Section heads sit 30px above their content and 12px below their header.

### Named Rules
**The Left Edge Rule.** Every screen fills the window from its left gutter. Narrow content stops short on the right. Nothing is centred in a column with wide margins on both sides.

## Elevation & Depth

The world is flat. Depth comes only from the photography and from void gradient scrims. The bottom scrim covers 75% of the photo's height and fades from transparent to 72% void at the 45% mark, then to solid void. The top scrim is 140px and fades to 75% void at the very top. Surfaces step up the neutral ladder from void to ink to slate. Controls over photos use a flat translucent void fill (55 to 60%) and no blur. A round control placed on a photo, such as the scanner's close button, softens its stroke to 40% white.

### Shadow Vocabulary
- **Toast lift** (`box-shadow: 0 8px 24px rgba(0,0,0,.35)`): the white status toast only.
- **Over-photo caption** (`text-shadow: 0 1px 2px rgba(0,0,0,.6)`): the 12px rail captions only.
- **Scanner mask** (`box-shadow: 0 0 0 2000px rgba(10,10,10,.45)`): darkens the camera view outside the disc guide. While a scan is reading, it pulses to 60%.

### Named Rules
**The No Glass Rule.** Nothing uses backdrop blur. To make text legible over a photo, put a void gradient or a flat translucent void behind it.

## Shapes

The shapes are round for controls and soft for media. Buttons, chips, pills, tags, contact links, switches and the toast are full pills (999px). Glyph buttons, the shutter, avatars and the disc guide are circles. Media and containers grow softer with size: 10 to 12px for thumbnails, 14px for fields, callouts and photo slots, 20px for photo tiles and the queue card, and 24px for the sheet and the desktop hero. The plate is the one nearly square shape (5px), outlined in white like a real plate. Thin bars are half-height capsules: 2px for the feed dots, wizard steps and band tracks, 3px for meter segments and the sheet handle. The focus ring rounds to 6px, and desktop nav rows to 8px. Strokes are 1.5px on controls and 1px on hairlines.

## Components

### Buttons
- **Shape:** full pill, 52px tall, padded 0 22px, Schibsted 600 at 16px, 10px between icon and label. The small size is 40px tall, padded 0 16px, at 14px.
- **Primary:** solid white with void text. On hover it turns sand, stroke included.
- **Ghost:** a 1.5px white outline. On hover it takes a white wash at 8%.
- **Danger:** a red outline with red text.
- **Press and disabled:** pressing scales to 0.98. Disabled buttons drop to 40% opacity.
- **Text link:** white with a fog underline offset 4px. The underline turns white on hover.

### Chips (choices)
- **Style:** 44px pills with a 1.5px mist stroke and sand text at 14px/600. When selected (`aria-pressed`) they fill white with void text.
- **Use:** every single choice (filters, condition, body type, service history) is a row of chips. It wraps by default, scrolls sideways when marked as a scroll row, and becomes an equal 2- or 3-column grid where sizes should match.

### Panels and rows
- **Panel:** a section opened by a 1px mist rule along its top, with no box, fill or radius. The heading is Display SM. Children sit 14px apart.
- **Rows:** lists of key and value pairs, covers, submissions, reports and menu items sit on 1px mist hairlines. Key and value grids are two columns: a 14px sand key over a 16px value.

### Status callouts
- Tinted at 12% amber (default) or 12% green (ok), or ink (dim). They have a 14px radius, 14px by 16px padding, a bold lead line in the status colour, and sand body text at 14px. They carry no icon and no border.

### Inputs / Fields
- **Style:** 52px tall, ink fill, 1.5px mist stroke, 14px radius. The label sits above in sand at 14px. Values are 16px. A select gets a sand chevron.
- **Focus:** the stroke turns white. Every other control gets a 2px white outline offset 3px.
- **Error:** the stroke turns red and the hint turns red.
- **Money:** an Antonio "R" prefix at 24px, with values grouped with spaces.
- **Switch:** a 52 by 30px pill track in mist with a sand knob. When on, the track turns white and the knob turns void.

### Glyph rail (signature)
- **Glyph:** a 52px circle with a 1.5px white stroke and a flat 55% void fill. The icon is a 22px line icon at a 1.75 stroke. On hover it gets a 14% white wash. When toggled on (`aria-pressed`), it fills white.
- **Place cover:** a 66px solid white circle with a plus icon. When the cover is confirmed it turns green with a check icon, and its caption shows the amount.
- **Caption:** Schibsted 600 at 12px under each button.

### Feed card (signature)
- A 100%-height snap card with the photo set to cover, both scrims and a "Stock photo" provenance label.
- Info sits bottom-left: car name (Display MD, or LG on desktop), a sand meta line with the plate, the TransUnion trade and retail values and cover figures, and the closing time in amber or sand.
- Arrow keys and j/k step between cars. The filmstrip, the dots and the count follow the card in view.

### Tags and plate
- **Tag:** a 26px solid pill at 12px/600. Variants: white, amber, green, red, mist (dim), and an outlined line variant.
- **Plate:** a 26px box (22px small), 5px radius, 1.5px white stroke, Antonio 600, tracked 0.08em.

### Progress
- **Wizard steps (phone):** equal 4px segment bars in mist, with completed steps in white. On desktop, a sticky step list in Antonio at 18px; the current step is on slate with a white dot.
- **Meter, band and timeline:** thin mist tracks with white or sand fills, and 12px sand scale captions. No numbered circles.

### Navigation
- **Phone tab bar:** fixed to the bottom, 72px, void with a mist top rule. Each tab has a 22px icon over a 12px caption. Inactive tabs are dusk; the active tab is white at weight 600.
- **Desktop top bar:** 64px, sticky, void with a mist bottom rule. Each link has a 17px icon and 14px text in dusk. Hover turns links white, and the active link is white with a 2px white underline.
- **In-page tabs:** 14px/600 sand text with a 2px white underline on the selected tab, on a mist hairline.

### Bottom sheet and toast
- **Sheet:** ink, 24px top radius, mist top rule and a 44 by 5px handle. It slides up over 0.35s over a 60% void veil and is limited to 88% of the viewport's height. On desktop it docks bottom-right as a 440px card.
- **Toast:** a white pill at 14px/600, dropping from the top.

### Motion
- Easing is `cubic-bezier(.16,1,.3,1)` throughout. Durations: 0.15s for the shutter press, 0.2s for state changes, 0.25s for the veil and switches, 0.35s for the sheet and toast, 0.6s for the tile photo zoom. Reduced motion disables all of them and makes the feed scroll instantly.

## Do's and Don'ts

### Do:
- **Do** give each car the whole viewport in the feed: one snap card at a time, photo full bleed, text bottom-left, rail right.
- **Do** use only the eight type sizes (12, 14, 16, 18, 24, 40, 64, 96px).
- **Do** split sections with a top hairline, and list things as rows on hairlines.
- **Do** offer choices as rows of pills that fill white when selected.
- **Do** show status as a tinted block with a coloured lead line, or as a solid tag.
- **Do** anchor every layout at the 18px or 40px left gutter and let it fill the window.
- **Do** let the dealer accept any cover, not only the highest. Every cover row carries its own sell action.
- **Do** label stock photos and credit them. Mark sample data as sample data.

### Don't:
- **Don't** copy the prototype's behaviour into the app where it is mock (sample data, demo clock, password rules, generated estimates and recalls, inert contact buttons). Take the look from here and the behaviour from the backend and current app (README.md lists which is which).
- **Don't** centre content in a column with wide margins on both sides.
- **Don't** use numbered step circles, tracked-caps kickers or micro-labels, boxed card grids, rows of cards made of an icon, a heading and text, hero-metric or stat tiles, success screens with a tick in a circle, alert boxes with icons, glass blur, or unicode arrows and ticks as icons.
- **Don't** show any fee, price or charge for using TradeAPP (billing is undecided).
- **Don't** use AI wording, and don't name a vehicle data source. TransUnion may be named. Listing marketplaces (AutoTrader, WeBuyCars) may also be named on dealer screens (owner, 7 Dec 2026).
- **Don't** add a colour accent for actions. White is the action colour.
