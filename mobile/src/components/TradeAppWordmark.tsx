/**
 * TradeAppWordmark — the brand lockup for hero panels (sign-in, home).
 *
 * Dec 2026 rebrand: renders the TA mark with the TRADEAPP wordmark from the shared brand image (`BRAND.logo`), so
 * the hero lockup and `BrandLogo` always show the same logo. The image has a transparent background, so there is no
 * dark rectangle behind it on light surfaces.
 *
 * `size` keeps its old meaning (the height the previous text lockup occupied), so callsites lay out as before: the
 * new lockup is wider than it is tall, and is drawn at about the same width as the old one.
 */
import React from "react";
import { Image, StyleSheet, View } from "react-native";
import { BRAND } from "@/src/theme";

export type TradeAppWordmarkProps = {
  /** Height the lockup's block occupies, in px. The logo's width scales from it. Default 64. */
  size?: number;
  /**
   * Colour of the surface's foreground. White (the default) selects the logo for dark backgrounds; a dark tint
   * selects the logo for light backgrounds.
   */
  tint?: string;
  /** Kept for compatibility with the previous text lockup; the image has its own colours. */
  onTint?: string;
  /** Kept for compatibility with the previous text lockup; the new logo has no rules. */
  showRules?: boolean;
  /** Optional accessibility label override. */
  accessibilityLabel?: string;
};

// Artwork size of the logo files (logo-tradeapp-2026*.png).
const ASPECT = 1400 / 202;
// The previous lockup was about 3.6 times as wide as `size`; keep that width.
const WIDTH_PER_SIZE = 3.6;

/** True for a dark foreground colour, which means the surface behind the logo is light. */
function isDarkTint(tint: string): boolean {
  const m = /^#?([0-9a-f]{6})$/i.exec(tint.trim());
  if (!m) return false;
  const n = parseInt(m[1], 16);
  const luminance = (0.299 * ((n >> 16) & 255) + 0.587 * ((n >> 8) & 255) + 0.114 * (n & 255)) / 255;
  return luminance < 0.5;
}

export default function TradeAppWordmark({
  size = 64,
  tint = "#FFFFFF",
  accessibilityLabel = "TradeAPP",
}: TradeAppWordmarkProps) {
  const width = Math.round(size * WIDTH_PER_SIZE);
  const height = Math.round(width / ASPECT);
  return (
    <View style={[styles.wrap, { minHeight: size }]} accessibilityRole="image" accessibilityLabel={accessibilityLabel}>
      <Image
        source={isDarkTint(tint) ? BRAND.logoLight : BRAND.logo}
        style={{ width, height, maxWidth: "100%" }}
        resizeMode="contain"
      />
    </View>
  );
}

const styles = StyleSheet.create({
  wrap: {
    alignItems: "center",
    justifyContent: "center",
  },
});
