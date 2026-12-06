/**
 * Barlow and Barlow Condensed, loaded only while the redesign is on. The prototype loads Barlow at 400/500/700 and
 * Barlow Condensed at 400/600, so the browser draws a body weight of 600 in Bold and a heading weight of 500 in
 * Regular (CSS font matching). The same five files and the same mapping here keep the app identical to the screenshots.
 */
import { useEffect } from "react";
import { Platform } from "react-native";
import { useFonts } from "expo-font";
import { Barlow_400Regular } from "@expo-google-fonts/barlow/400Regular";
import { Barlow_500Medium } from "@expo-google-fonts/barlow/500Medium";
import { Barlow_700Bold } from "@expo-google-fonts/barlow/700Bold";
import { BarlowCondensed_400Regular } from "@expo-google-fonts/barlow-condensed/400Regular";
import { BarlowCondensed_600SemiBold } from "@expo-google-fonts/barlow-condensed/600SemiBold";

import { REDESIGN } from "./tokens";

type Weight = 400 | 500 | 600 | 700;

/** Body text (Barlow) at a weight as written in the design. */
export const body = (weight: Weight = 400) => ({
  fontFamily: weight >= 600 ? "Barlow_700Bold" : weight === 500 ? "Barlow_500Medium" : "Barlow_400Regular",
});

/** Headings and big numbers (Barlow Condensed) at a weight as written in the design. */
export const heading = (weight: Weight = 600) => ({
  fontFamily: weight >= 600 ? "BarlowCondensed_600SemiBold" : "BarlowCondensed_400Regular",
});

/** VIN, registration, engine number, M&M code and references. */
export const mono = { fontFamily: Platform.select({ ios: "Menlo", android: "monospace", default: "ui-monospace, Menlo, monospace" }) };

const FONTS = {
  Barlow_400Regular,
  Barlow_500Medium,
  Barlow_700Bold,
  BarlowCondensed_400Regular,
  BarlowCondensed_600SemiBold,
};

/**
 * Loads the fonts and, on the web when `hideScrollbars`, hides scrollbars (README §4: none visible anywhere; scrolling
 * still works). The signed-out pages keep theirs, so a short window shows that the page scrolls (#400).
 * True once the fonts are ready (or failed to load).
 */
export function useRedesignAssets(hideScrollbars: boolean): boolean {
  // Not tied to `hideScrollbars`: useFonts reads its map only on first mount, which comes before the signed-in user is known.
  const [loaded, error] = useFonts(REDESIGN ? FONTS : {});
  useEffect(() => {
    if (!REDESIGN || !hideScrollbars || Platform.OS !== "web" || typeof document === "undefined") return;
    const style = document.createElement("style");
    style.textContent = "*{scrollbar-width:none}*::-webkit-scrollbar{display:none}";
    document.head.appendChild(style);
    return () => style.remove();
  }, [hideScrollbars]);
  return loaded || !!error; // a failed load falls back to the system font rather than a blank screen
}
