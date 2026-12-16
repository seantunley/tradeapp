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

/** Desktop admin surfaces. Keep native colours and status semantics independent. */
export const cockpitDark: CockpitPalette = {
  ...darkPalette,
  bg: "#0B1018",
  background: "#0B1018",
  paper: "#101722",
  paperElevated: "#1D2938",
  surface: "#131C29",
  card: "#131C29",
  cardElev: "#1D2938",
  border: "#263344",
  borderLight: "#39495D",
  primary: "#69E6BA",
  primaryDark: "#58D9AD",
  neon: "#6AE5B7",
  glow: "#F2F6FC",
  accent: "#60A5FA",
  warning: "#FBBF24",
  success: "#6AE5B7",
  danger: "#F87171",
  text: "#F2F6FC",
  textSecondary: "#ACBACD",
  textDisabled: "#8799B2",
  inputBg: "#0B1018",
  onPrimary: "#101722",
  onDanger: "#101722",
  overlay: "rgba(0,0,0,0.55)",
  ...STATUS.dark,
  ok: "#69E6BA",
  okBg: "rgba(80,220,169,0.12)",
  info: "#8DBDFF",
};

/** Paper surfaces: white cards on a light grey desk. */
export const cockpitLight: CockpitPalette = {
  ...lightPalette,
  bg: "#F2F6FA",
  background: "#F2F6FA",
  paper: "#FFFFFF",
  paperElevated: "#FFFFFF",
  surface: "#FFFFFF",
  card: "#FFFFFF",
  cardElev: "#EBF1F7",
  border: "#D9E2EC",
  borderLight: "#C3D0DE",
  primary: "#066B57",
  primaryDark: "#2B2B2B",
  neon: "#15803D",
  glow: "#111111",
  accent: "#1D4ED8",
  warning: "#B45309",
  success: "#15803D",
  danger: "#B91C1C",
  text: "#111111",
  textSecondary: "#50617A",
  textDisabled: "#63758D",
  inputBg: "#FFFFFF",
  onPrimary: "#FFFFFF",
  onDanger: "#FFFFFF",
  overlay: "rgba(0,0,0,0.4)",
  ...STATUS.light,
  ok: "#066B57",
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
