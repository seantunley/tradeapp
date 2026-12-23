# Assets: sources and rights

Everything under `assets/` that was not made for TradeAPP, with where it came from and on what terms.

## Fonts (SIL Open Font License 1.1)

| File | Font | Copyright | Source | Licence |
|---|---|---|---|---|
| `fonts/antonio-latin.woff2`, `fonts/antonio-latin-ext.woff2` | Antonio (variable, 100–700) | 2013 The Antonio Project Authors | Google Fonts; upstream https://github.com/vernnobile/antonioFont | `fonts/OFL-Antonio.txt` |
| `fonts/schibsted-grotesk-latin.woff2`, `fonts/schibsted-grotesk-latin-ext.woff2` | Schibsted Grotesk (variable, 400–900) | 2022 The Schibsted Grotesk Project Authors | Google Fonts; upstream https://github.com/schibsted/schibsted-grotesk | `fonts/OFL-SchibstedGrotesk.txt` |

The woff2 files are Google Fonts' latin and latin-ext subsets, unmodified. The OFL lets them be bundled and redistributed with software, with the licence alongside. They may not be sold on their own.

## Stock photos (Unsplash License)

All photos are from Unsplash under the [Unsplash License](https://unsplash.com/license): free to use, commercially too, with no permission or attribution required. They are not to be sold unaltered, or compiled into a competing photo service. They are credited anyway, here and on the prototype's Why TradeAPP page. Some photos show a different model from the car named. They stand in for dealer photos and **do not ship in the app**, except where the app matches a screen that shows them as stock: sign in (`hilux-white`) and Why TradeAPP (`ranger`, `x3`, `polo`, `merc`, `swift`, labelled "Stock photo"), copied to `mobile/assets/images/stock/` at 1400 px wide (#622).

Desktop sign-in (#1480, in review) also uses all six of the stock photos already in the app. The WebP copies in `mobile/assets/images/stock/desktop/` keep the source filenames and credits below. They fit within 1100 × 1500 pixels, with metadata stripped and a 120 KiB budget per file. The phone sign-in image is unchanged.

| File | Photographer | Unsplash |
|---|---|---|
| `photos/hilux-white.jpg` | Ed Wingate | images.unsplash.com/photo-1759213281196-6c5e463b3021 |
| `photos/x3.jpg` | Vladyslav Cherkasenko | images.unsplash.com/photo-1574761489603-c6c98152de56 |
| `photos/merc.jpg` | Artur Kulagin | images.unsplash.com/photo-1592309905620-e5b59f6dcb98 |
| `photos/ranger.jpg` | Cassiano K. Wehr | images.unsplash.com/photo-1641437638621-1de977395a9c |
| `photos/polo.jpg` | Tiger Ellis Oatley-Summers | images.unsplash.com/photo-1624543367162-5a067d572c02 |
| `photos/swift.jpg` | Vignesh Rajendran | images.unsplash.com/photo-1663852408695-f57f4d75a536 |
| `photos/hilux-rear.jpg` | Sorin Basangeac | unsplash.com/photos/xYqvKSMgo-M |
| `photos/hilux-int.jpg` | Russel Bailo | unsplash.com/photos/y8tcFI4OWlY |
| `photos/x3-rear.jpg` | Maurice Schindler | unsplash.com/photos/KQw547bR_oE |
| `photos/x3-int.jpg` | Maurice Schindler | unsplash.com/photos/B736XIEeWDs |
| `photos/merc-rear.jpg` | Freddy Kearney | unsplash.com/photos/7qLnzmfBjW0 |
| `photos/merc-int.jpg` | Benjamin Zhao | unsplash.com/photos/5DremXTTKE0 |
| `photos/ranger-rear.jpg` | Janusz Walczak | unsplash.com/photos/JzArwS66rSg |
| `photos/ranger-int.jpg` | Michael Odida | unsplash.com/photos/AQUyDOgPrQ4 |
| `photos/polo-side.jpg` | proudlyswazi | unsplash.com/photos/VT2UGUFUDXU |
| `photos/polo-rear.jpg` | Ashish Ahlawat | unsplash.com/photos/pw-NzFDzCns |
| `photos/swift-side.jpg` | Angelo Moleele | unsplash.com/photos/1LridMk6ZEo |
| `photos/swift-park.jpg` | Václav Pechar | unsplash.com/photos/UIy-w9xMtLE |

## TradeAPP brand (`brand/`)

The Option 1 logo, icon, favicon and touch icon are TradeAPP's own, taken from the owner's brand kit.

## Listing-site logos (`brands/`)

`autotrader.png`, `webuycars.png` and `carscoza_appicon.png` are trademarks of AutoTrader, WeBuyCars and Cars.co.za. They label links to each site's own listings, the use the app already makes of the same files (`mobile/assets/brands`). **Rights confirmed:** on 7 December 2026 the owner confirmed that TradeAPP may use all three marks this way (PR #486). Use them only to label links to each site's own listings, as here and in the app.

## TransUnion

The TransUnion logo is drawn inline in `app.js` (`TU_LOGO`), from the app's `mobile/src/redesign/TransUnionLogo.tsx`. Its use follows TradeAPP's TransUnion agreement, as in the app.
