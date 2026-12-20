import React from "react";
import { Platform, StyleSheet, View } from "react-native";
import { TrustSeal } from "../TrustReportButton";
import { C, radius } from "../tokens";

const label = "Trust Report on file";
// Dealer wording: no "generated" (#1403).
const explanation = "The dealership that loaded this car has a full Trust Report for it. Give cover to unlock your private Cover Certificate.";

export function TrustReportBadge({ small }: { small?: boolean }) {
  const tooltip = Platform.OS === "web" ? { dataSet: { tooltip: `${label}. ${explanation}` }, tabIndex: 0 } as object : {};
  return (
    <View style={[s.badge, small && s.small]} accessible accessibilityLabel={`${label}. ${explanation}`} testID="trust-report-on-file" {...tooltip}>
      <View style={small ? s.smallSeal : undefined}><TrustSeal /></View>
    </View>
  );
}

const s = StyleSheet.create({
  badge: {
    alignItems: "center", justifyContent: "center", alignSelf: "flex-start",
    flexShrink: 0, width: 52, height: 54, borderRadius: radius.nav,
    backgroundColor: C.ink, borderWidth: 1, borderColor: "#856944",
  },
  small: { width: 44, height: 46, alignSelf: "center" },
  smallSeal: { transform: [{ scale: 0.85 }] },
});
