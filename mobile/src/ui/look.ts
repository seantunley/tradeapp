/**
 * The UI refresh look (docs/design/ui-refresh.md; the canvas): black, white and grey with one accent, the logo's lime.
 * Depth comes from raised cards, lit top edges and deep shadows. Gradients and shadows are CSS strings: React Native
 * 0.86 draws them natively (experimental_backgroundImage, boxShadow) and react-native-web passes them to the browser.
 * The refreshed dealer screens are dark by design, so these values don't follow the light theme.
 */
import { Platform, type ViewStyle } from "react-native";

export const LOOK = {
  bg: "#000000",
  ink: "#F5F5F5",
  muted: "#8E8E93",
  lime: "#ABFB0A",
  line: "rgba(255,255,255,0.09)",
  divider: "#222222",
  chipLine: "#3A3A3C",
  inputBg: "#0A0A0B",
  inputLine: "#2C2C2C",
  maxWidth: 1120,
} as const;

/** A CSS gradient as a background, over a solid fallback colour. */
export function gradient(css: string, fallback: string): ViewStyle {
  const key = Platform.OS === "web" ? "backgroundImage" : "experimental_backgroundImage";
  return { backgroundColor: fallback, [key]: css } as ViewStyle;
}

/** The page: a soft spotlight from the top fading to black. */
export const SPOTLIGHT = gradient("radial-gradient(130% 520px at 50% -80px, #2c2c2f 0%, #0b0b0c 60%, #000000 100%)", "#000000");

/** A raised card: dark gradient, hairline edge, lit top edge, deep shadow. */
export const CARD: ViewStyle = {
  ...gradient("linear-gradient(180deg, #1e1e20 0%, #0d0d0e 100%)", "#141415"),
  borderWidth: 1,
  borderColor: LOOK.line,
  borderRadius: 20,
  boxShadow: "inset 0 1px 0 rgba(255,255,255,0.17), 0 22px 44px rgba(0,0,0,0.7)",
} as ViewStyle;

/** The filled call to action: lime with a darker lip and a soft glow. */
export const LIME_BUTTON: ViewStyle = {
  ...gradient("linear-gradient(180deg, #c9ff5c 0%, #9be800 100%)", LOOK.lime),
  boxShadow: "inset 0 1px 0 #e8ffb5, 0 3px 0 #5c8a00, 0 16px 30px rgba(171,251,10,0.2)",
} as ViewStyle;

/** The secondary button: a glassy outline. */
export const GHOST_BUTTON: ViewStyle = {
  ...gradient("linear-gradient(180deg, rgba(255,255,255,0.09), rgba(255,255,255,0))", "transparent"),
  borderWidth: 1,
  borderColor: "rgba(255,255,255,0.34)",
};

/** The metallic orb behind icons and initials; `lime` for the raised Submit button. */
export function orb(lime = false): ViewStyle {
  const css = lime
    ? "radial-gradient(circle at 32% 26%, #f1ffc9 0%, #abfb0a 42%, #5c8a00 100%)"
    : "radial-gradient(circle at 32% 26%, #ffffff 0%, #c9c9cd 34%, #6b6b70 72%, #2a2a2c 100%)";
  return {
    ...gradient(css, lime ? LOOK.lime : "#9a9a9f"),
    boxShadow: "0 12px 22px rgba(0,0,0,0.7), inset 0 -3px 6px rgba(0,0,0,0.35)",
  } as ViewStyle;
}

/** A text input sunk into the surface. */
export const INPUT: ViewStyle = {
  height: 54,
  backgroundColor: LOOK.inputBg,
  borderWidth: 1,
  borderColor: LOOK.inputLine,
  borderRadius: 12,
  paddingHorizontal: 16,
  boxShadow: "inset 0 2px 6px rgba(0,0,0,0.85)",
} as ViewStyle;
