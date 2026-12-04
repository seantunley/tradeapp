/**
 * The large hero wordmark (sign-in, the older Home). Since the brand kit (3 December 2026) it draws the kit's vector
 * master (src/components/brand/Wordmark) instead of the earlier text-and-badge lockup. `size` keeps its meaning as
 * the lockup's old height, so every call site keeps about the same width: the mark is half of it high.
 */
import React from "react";
import { View } from "react-native";

import { Wordmark } from "@/src/components/brand/Wordmark";

export type TradeAppWordmarkProps = {
  /** The old lockup's height in px; the mark is drawn at half of it. Default 64. */
  size?: number;
  /** Dark text for light backgrounds when not white. Default white (dark backgrounds). */
  tint?: string;
  /** Kept for older call sites; unused. */
  onTint?: string;
  showRules?: boolean;
  accessibilityLabel?: string;
};

export default function TradeAppWordmark({ size = 64, tint = "#FFFFFF", accessibilityLabel = "TradeAPP" }: TradeAppWordmarkProps) {
  const onDark = /^#?f{3}(f{3})?$/i.test(tint.replace("#", "")) || tint.toLowerCase() === "white";
  return (
    <View style={{ alignItems: "center", justifyContent: "center" }} accessibilityRole="image" accessibilityLabel={accessibilityLabel}>
      <Wordmark height={size * 0.5} tone={onDark ? "onDark" : "onLight"} />
    </View>
  );
}
