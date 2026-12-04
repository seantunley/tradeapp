/**
 * Dealer portal redesign (#211): design tokens from docs/design/design_handoff_trade_flow_redesign (README §4),
 * checked against the prototype's own theme values. Dark is the default.
 */
import { useThemeMode, type ThemeMode } from "@/src/theme/ThemeContext";

/** On while the redesign is built step by step; off in every hosted build until the owner switches it on. */
export const REDESIGN = process.env.EXPO_PUBLIC_DEALER_REDESIGN === "true";

const DARK = {
  bg: "#0A0A0A",
  surface: "#161616",
  text: "#F4F4F2",
  /** Text at 70%, 65% and 60%: the prototype's three muted steps. */
  text70: "rgba(244,244,242,0.7)",
  text65: "rgba(244,244,242,0.65)",
  muted: "rgba(244,244,242,0.6)",
  divider: "rgba(244,244,242,0.15)",
  accent: "#C9D6A3",
  accentPressed: "#B8C78E",
  onAccent: "#0A0A0A",
  accentTint: "#C9D6A3",
  accentTagText: "#0A0A0A",
  accentLink: "#DBE3C4",
  /** Selected row: accent at 12%. */
  selected: "rgba(201,214,163,0.12)",
  /** Accent at 8%: the "Licence disc decoded" banner. */
  accentWash: "rgba(201,214,163,0.08)",
  /** Neutral tag (terms, badges). */
  neutralTint: "#232323",
  neutralText: "#D6D6D4",
  /** Table row lines: text at 8%. */
  rowLine: "rgba(244,244,242,0.08)",
};

const LIGHT: typeof DARK = {
  bg: "#F5F5F3",
  surface: "#EAEAE8",
  text: "#0C0C0C",
  text70: "rgba(12,12,12,0.7)",
  text65: "rgba(12,12,12,0.65)",
  muted: "rgba(12,12,12,0.6)",
  divider: "rgba(12,12,12,0.15)",
  accent: "#56643A",
  accentPressed: "#47532F",
  onAccent: "#F5F5F3",
  accentTint: "#E6EAD9",
  accentTagText: "#2E3519",
  accentLink: "#0C0C0C",
  selected: "rgba(86,100,58,0.12)",
  accentWash: "rgba(86,100,58,0.08)",
  neutralTint: "#E4E4E1",
  neutralText: "#2A2A2A",
  rowLine: "rgba(12,12,12,0.08)",
};

const SHARED = {
  warning: "#E2B33C",
  danger: "#E04A5F",
  /** Mileage bands: very low, low, average, high, very high. */
  mileage: ["#3BA3D4", "#4FC3A1", "#E2B33C", "#E57A3B", "#E04A5F"] as const,
};

export type Tokens = typeof DARK & typeof SHARED & { mode: ThemeMode };

export const tokens = (mode: ThemeMode): Tokens => ({ ...(mode === "light" ? LIGHT : DARK), ...SHARED, mode });

export function useTokens(): Tokens {
  return tokens(useThemeMode());
}

/** Radii (README §4 Shape). */
export const radius = { button: 10, input: 8, card: 12, pill: 999 } as const;

/**
 * Desktop layout: the bar and every page sit in one centred column, 1600 wide (the design's 1280, widened twice at the
 * owner's request on 3 December 2026: smaller side margins, until Give cover shows four cards across). The bar's side padding is the 1180
 * frames' 28; each page keeps its own desktop padding from its frame (owner's decision, 3 December 2026).
 */
export const COLUMN = { maxWidth: 1600, barPadX: 28, wideFrom: 1024 } as const;
