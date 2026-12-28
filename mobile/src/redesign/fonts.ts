/**
 * Antonio (display: car names, headings, plates, money; always uppercase, tabular figures) and Schibsted Grotesk
 * (everything you read), the Car Feed's fonts (#476); always loaded, as sign in uses them for everyone (#622). The
 * web uses one variable Schibsted file. Native uses static weights for both families.
 */
import { useEffect } from "react";
import { Platform, type TextStyle } from "react-native";
import { useFonts } from "expo-font";
import { Asset } from "expo-asset";
import { Antonio_400Regular } from "@expo-google-fonts/antonio/400Regular";
import { Antonio_600SemiBold } from "@expo-google-fonts/antonio/600SemiBold";
import { Antonio_700Bold } from "@expo-google-fonts/antonio/700Bold";
import { SchibstedGrotesk_400Regular } from "@expo-google-fonts/schibsted-grotesk/400Regular";
import { SchibstedGrotesk_500Medium } from "@expo-google-fonts/schibsted-grotesk/500Medium";
import { SchibstedGrotesk_600SemiBold } from "@expo-google-fonts/schibsted-grotesk/600SemiBold";
import { SchibstedGrotesk_700Bold } from "@expo-google-fonts/schibsted-grotesk/700Bold";

import { C } from "./tokens";

type Weight = 400 | 500 | 600 | 700;

/** Schibsted Grotesk at a weight as written in the prototype's CSS (`<b>` is 700). */
export const body = (weight: Weight = 400): TextStyle => Platform.OS === "web" ? {
  fontFamily: "TradeBody, system-ui, sans-serif", fontWeight: weight,
} : ({
  fontFamily: weight >= 700 ? "SchibstedGrotesk_700Bold" : weight === 600 ? "SchibstedGrotesk_600SemiBold" : weight === 500 ? "SchibstedGrotesk_500Medium" : "SchibstedGrotesk_400Regular",
});

// Keep headings and identifiers sans-serif while the web fonts load or their stylesheet is absent.
function displayFamily(weight: Weight) {
  const face = weight >= 700 ? "Antonio_700Bold" : weight >= 600 ? "Antonio_600SemiBold" : "Antonio_400Regular";
  return Platform.OS === "web" ? `${face}, "Arial Narrow", sans-serif` : face;
}

/** Antonio, uppercase, with tabular figures (The Caps Are for Cars and Money Rule). */
export const heading = (weight: Weight = 600): TextStyle => ({
  fontFamily: displayFamily(weight),
  textTransform: "uppercase",
  fontVariant: ["tabular-nums"],
});

/** VIN, registration, engine number and references: Antonio tracked 0.06em (`.kv dd.mono`), size from the caller. */
export const mono: TextStyle = { fontFamily: displayFamily(600), letterSpacing: 1, fontVariant: ["tabular-nums"] };

/** Every number that can change. */
export const tabular: TextStyle = { fontVariant: ["tabular-nums"] };

/**
 * The Eight Sizes Rule: Schibsted text at 12, 14, 16, 18; Antonio display at 24, 40, 64, 96. A new element takes the
 * nearest step. Colours are left to the caller (white by default on the void ground).
 */
export const TYPE = {
  /** Tags, tab-bar and rail captions, provenance labels, meter scales. */
  textXs: { ...body(600), fontSize: 12, lineHeight: 18 },
  /** Labels, hints, meta lines, chips, in-page tabs, toasts, table text. */
  textSm: { ...body(400), fontSize: 14, lineHeight: 21 },
  /** Base body, buttons, input values, menu rows. */
  textMd: { ...body(400), fontSize: 16, lineHeight: 24 },
  /** Lead paragraphs (paper colour, at most 56ch) and story text. */
  textLg: { ...body(400), fontSize: 18, lineHeight: 27 },
  /** Panel and section heads, row names, figures, cover amounts. Desktop panel heads step down to 18. */
  displaySm: { ...heading(600), fontSize: 24, lineHeight: 26 },
  /** Phone page titles and car names, sheet titles, big figures; desktop page titles. */
  displayMd: { ...heading(700), fontSize: 40, lineHeight: 39 },
  /** Desktop feed names, phone story hero. */
  displayLg: { ...heading(700), fontSize: 64, lineHeight: 63 },
  /** Desktop sign-in and story headlines only. */
  displayXl: { ...heading(700), fontSize: 96, lineHeight: 91 },
} satisfies Record<string, TextStyle>;

const DISPLAY_FONTS = {
  Antonio_400Regular,
  Antonio_600SemiBold,
  Antonio_700Bold,
};
const FONTS = {
  ...DISPLAY_FONTS,
  SchibstedGrotesk_400Regular,
  SchibstedGrotesk_500Medium,
  SchibstedGrotesk_600SemiBold,
  SchibstedGrotesk_700Bold,
};

/** One face for all body weights. The browser only requests the display weights actually on screen. */
function webFaces() {
  const bodyUrl = Asset.fromModule(require("@/assets/fonts/schibsted-grotesk-latin.woff2")).uri;
  const display = Object.entries(DISPLAY_FONTS).map(([name, asset]) =>
    `@font-face{font-family:${name};src:url("${Asset.fromModule(asset).uri}") format("truetype");font-display:swap}`,
  );
  return `@font-face{font-family:TradeBody;src:url("${bodyUrl}") format("woff2");font-weight:400 900;font-display:swap}` + display.join("\n");
}

/** The prototype's page-wide CSS that React Native has no style for: thin mist scrollbars, sand text selection
 * and font smoothing. The keyboard focus ring is in public/index.html, for every screen (framed fields: utils/focusFrame). */
const PAGE_CSS = `*{scrollbar-width:thin;scrollbar-color:${C.mist} transparent}
/* iPhone web: the installed app can inherit a shorter percentage height after a
   viewport change. Resize the entire navigation frame so scrolling still ends above the tabs. */
@supports (-webkit-touch-callout:none) and (height:100dvh) {
  @media (max-width:959px) and (pointer:coarse) {
    #root:has(#dealer-phone-tabs) { height:100dvh; }
    #dealer-phone-tabs:not([data-short]) {
      padding-bottom:env(safe-area-inset-bottom,0px)!important;
      height:max(72px,calc(56px + env(safe-area-inset-bottom,0px)))!important;
    }
  }
}
*::-webkit-scrollbar{width:8px;height:8px}*::-webkit-scrollbar-thumb{background:${C.mist};border-radius:8px}
[data-testid="dealer-sidebar"] a[data-testid^="web-nav-"]:hover:not([aria-current="page"]){background:${C.wash}}
[data-testid="enter-it"] input:focus-visible{caret-color:${C.void}}
[data-focus-room="inline"]:focus-visible::after{inset:7px -5px!important}
::selection{background:${C.sand};color:${C.void}}
body{background:${C.void};-webkit-font-smoothing:antialiased;caret-color:${C.white}}`;

/** Loads the fonts and, on the web, adds the page CSS. True once the fonts are ready (or failed to load). */
export function useRedesignAssets(enabled: boolean): boolean {
  // Not tied to `enabled`: useFonts reads its map only on first mount, which comes before the signed-in user is known.
  const [loaded, error] = useFonts(Platform.OS === "web" ? {} : FONTS);
  useEffect(() => {
    if (!enabled || Platform.OS !== "web" || typeof document === "undefined") return;
    const style = document.createElement("style");
    style.textContent = webFaces() + PAGE_CSS;
    document.head.appendChild(style);
    return () => style.remove();
  }, [enabled]);
  return Platform.OS === "web" || loaded || !!error;
}
