/**
 * Colours for the admin cockpit. On web the cockpit has its own charcoal (dark) and paper (light) surfaces; on
 * native the admin screens keep the app theme, as they always have. Both add status colours, readable on the
 * surface they sit on, so a "Paid" or "Overdue" label works in either mode.
 */
import { Platform } from "react-native";
import { darkPalette, lightPalette, useThemeColors, useThemeMode, type Palette, type ThemeMode } from "./ThemeContext";

export type CockpitPalette = Palette & {
  /** Aliases some screens read. */
  background: string;
  surface: string;
  paperElevated: string;
  /** Status: text colour and a quiet fill behind it. */
  ok: string;
  okBg: string;
  warn: string;
  warnBg: string;
  info: string;
  infoBg: string;
  dangerBg: string;
};

const STATUS: Record<
  ThemeMode,
  Pick<CockpitPalette, "ok" | "okBg" | "warn" | "warnBg" | "info" | "infoBg" | "dangerBg">
> = {
  dark: {
    ok: "#4ADE80",
    okBg: "rgba(74,222,128,0.12)",
    warn: "#FBBF24",
    warnBg: "rgba(251,191,36,0.12)",
    info: "#60A5FA",
    infoBg: "rgba(96,165,250,0.12)",
    dangerBg: "rgba(248,113,113,0.12)",
  },
  light: {
    ok: "#15803D",
    okBg: "rgba(21,128,61,0.10)",
    warn: "#B45309",
    warnBg: "rgba(180,83,9,0.10)",
    info: "#1D4ED8",
    infoBg: "rgba(29,78,216,0.08)",
    dangerBg: "rgba(185,28,28,0.08)",
  },
};

/** Charcoal surfaces, the cockpit's long-standing dark look. */
export const cockpitDark: CockpitPalette = {
  ...darkPalette,
  bg: "#151515",
  background: "#151515",
  paper: "#111111",
  paperElevated: "#242424",
  surface: "#202020",
  card: "#202020",
  cardElev: "#242424",
  border: "#3E3E3E",
  borderLight: "#4A4A4A",
  primary: "#F6F6F4",
  primaryDark: "#D9D9D6",
  neon: "#4ADE80",
  glow: "#F6F6F4",
  accent: "#60A5FA",
  warning: "#FBBF24",
  success: "#4ADE80",
  danger: "#F87171",
  text: "#F6F6F4",
  textSecondary: "#B9B9B9",
  textDisabled: "#8A8A8A",
  inputBg: "#151515",
  onPrimary: "#111111",
  onDanger: "#111111",
  overlay: "rgba(0,0,0,0.55)",
  ...STATUS.dark,
};

/** Paper surfaces: white cards on a light grey desk. */
export const cockpitLight: CockpitPalette = {
  ...lightPalette,
  bg: "#F3F3F2",
  background: "#F3F3F2",
  paper: "#FAFAF9",
  paperElevated: "#FFFFFF",
  surface: "#FFFFFF",
  card: "#FFFFFF",
  cardElev: "#F7F7F6",
  border: "#E1E1DF",
  borderLight: "#CFCFCC",
  primary: "#111111",
  primaryDark: "#2B2B2B",
  neon: "#15803D",
  glow: "#111111",
  accent: "#1D4ED8",
  warning: "#B45309",
  success: "#15803D",
  danger: "#B91C1C",
  text: "#111111",
  textSecondary: "#55555A",
  textDisabled: "#85858A",
  inputBg: "#FFFFFF",
  onPrimary: "#FFFFFF",
  onDanger: "#FFFFFF",
  overlay: "rgba(0,0,0,0.4)",
  ...STATUS.light,
};

export function cockpitPalette(mode: ThemeMode): CockpitPalette {
  return mode === "light" ? cockpitLight : cockpitDark;
}

/** The cockpit's colours for the current theme. Native keeps the app theme, plus the status colours. */
export function useCockpitColors(): CockpitPalette {
  const theme = useThemeColors();
  const mode = useThemeMode();
  if (Platform.OS === "web") return cockpitPalette(mode);
  return { ...theme, background: theme.bg, surface: theme.card, paperElevated: theme.cardElev, ...STATUS[mode] };
}
