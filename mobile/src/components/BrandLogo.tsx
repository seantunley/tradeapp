import { useMemo } from "react";
import { TouchableOpacity } from "@/src/components/HapticButtons";
import { StyleSheet, View, StyleProp, ViewStyle, ImageStyle } from "react-native";
import { Wordmark } from "@/src/components/brand/Wordmark";
import { useRouter } from "expo-router";
import { useTheme, type Palette } from "@/src/theme/ThemeContext";
import { reportCaught } from "@/src/utils/reportError";

type Props = {
  /**
   * Preset visual sizes: xs (24), sm (32), md (48), lg (72), xl (120).
   * Falls back to `md` when not provided. You can override with `style`.
   */
  size?: "xs" | "sm" | "md" | "lg" | "xl";
  style?: StyleProp<ImageStyle>;
  containerStyle?: StyleProp<ViewStyle>;
  testID?: string;
  /**
   * Override the automatic light/dark variant. Set `variant="dark"` on a
   * screen that's locked to a dark background regardless of the app's
   * theme mode (e.g. the login / register hero splash). Defaults to
   * following the active theme via `useTheme()`.
   */
  variant?: "auto" | "dark" | "light";
  /**
   * When true, wraps the wordmark in a touchable that navigates back to
   * the app's Home landing page. Use this on every in-app header logo
   * so the logo functions as a universal "Home" affordance (matches the
   * behaviour of a website's top-left logo).
   */
  linkToHome?: boolean;
};

const HEIGHTS: Record<NonNullable<Props["size"]>, number> = {
  // Height-driven sizing for the landscape wordmark. Values chosen so the
  // logo reads comfortably at each callsite without dominating the layout.
  xs: 32,
  sm: 40,
  md: 52,
  lg: 72,
  xl: 96,
};

// Brand kit wordmark (docs/design/TradeApp-Brand-Kit): the letters and emblem fill 70% of the slot's height.
const MARK_SHARE = 0.9; // owner, 8 Dec 2026: bigger (the green logo)

// Single source of truth for rendering the TradeAPP wordmark. Keep every logo
// insertion in the app routed through this component so a future rebrand is
// a one-file change.
export default function BrandLogo({ size = "md", style, containerStyle, testID, variant = "auto", linkToHome = false }: Props) {
  const { colors, mode } = useTheme();
  const router = useRouter();
  const styles = useMemo(() => makeStyles(colors), [colors]);
  const h = HEIGHTS[size];
  // Use the dark-on-white wordmark in day mode so it reads cleanly against
  // the light background. Dark mode stays with the white wordmark on black.
  // Callers can force a specific variant (e.g. `variant="dark"` on screens
  // that are always dark, like the login/register hero) to override the
  // automatic theme-driven choice.
  const effectiveMode = variant === "auto" ? mode : variant;
  // Brand kit (3 Dec 2026): the vector wordmark, sharp at every size. It is a wide lockup, so the preset is the
  // slot's height and the letters take MARK_SHARE of it.
  const inner = (
    <View style={[{ height: h, justifyContent: "center" }, style as StyleProp<ViewStyle>]}>
      <Wordmark height={h * MARK_SHARE} tone={effectiveMode === "light" ? "onLight" : "onDark"} />
    </View>
  );
  if (linkToHome) {
    return (
      <TouchableOpacity
        onPress={() => {
          try {
            router.push("/(app)" as any);
          } catch (caught) { reportCaught("open home from the logo")(caught); }
        }}
        activeOpacity={0.75}
        accessibilityRole="link"
        accessibilityLabel="Go to TradeAPP home"
        style={[styles.wrap, containerStyle]}
        testID={testID ?? "brand-logo-home-link"}
        hitSlop={{ top: 8, bottom: 8, left: 12, right: 12 }}
      >
        {inner}
      </TouchableOpacity>
    );
  }
  return (
    <View style={[styles.wrap, containerStyle]} testID={testID ?? "brand-logo"}>
      {inner}
    </View>
  );
}

const makeStyles = (colors: Palette) => StyleSheet.create({
  wrap: { alignItems: "center", justifyContent: "center" },
});
