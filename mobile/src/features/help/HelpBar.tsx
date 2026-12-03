/** The top bar of the public help pages: the logo, then the page's own actions on the right. */
import React from "react";
import { View } from "react-native";
import { useThemeColors } from "@/src/theme";
import { TradeLogo } from "@/src/features/shell/TradeLogo";

export function HelpBar({ children }: { children?: React.ReactNode }) {
  const c = useThemeColors();
  return (
    <View style={{ flexDirection: "row", alignItems: "center", gap: 14, paddingHorizontal: 28, paddingVertical: 14, borderBottomWidth: 1, borderBottomColor: c.border }}>
      <TradeLogo />
      <View style={{ flex: 1 }} />
      {children}
    </View>
  );
}
