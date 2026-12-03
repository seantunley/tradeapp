/** The TradeAPP wordmark for the current theme (the light file on Day), at a given height. */
import React from "react";
import { Image } from "react-native";
import { BRAND } from "@/src/theme";
import { useThemeMode } from "@/src/theme/ThemeContext";

const ON_LIGHT = require("@/assets/images/logo-tradeapp-on-light.png");
const ASPECT = 901 / 324; // the PNGs' size

export function TradeLogo({ height = 26 }: { height?: number }) {
  const mode = useThemeMode();
  return <Image source={mode === "light" ? ON_LIGHT : BRAND.logo} style={{ height, width: height * ASPECT }} resizeMode="contain" accessibilityLabel="TradeAPP" />;
}
