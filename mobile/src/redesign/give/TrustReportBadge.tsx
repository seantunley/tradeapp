import React from "react";
import { Platform, StyleSheet, View } from "react-native";
import { TrustSeal } from "../TrustReportButton";
import { C, radius } from "../tokens";

const label = "Trust Report on file";
const explanation = "The submitting dealership generated a full Trust Report for this vehicle. Open the vehicle to view it.";

export function TrustReportBadge() {
  const tooltip = Platform.OS === "web" ? { dataSet: { tooltip: `${label}. ${explanation}` }, tabIndex: 0 } as object : {};
  return (
    <View style={s.badge} accessible accessibilityLabel={`${label}. ${explanation}`} testID="trust-report-on-file" {...tooltip}>
      <TrustSeal />
    </View>
  );
}

const s = StyleSheet.create({
  badge: {
    alignItems: "center", justifyContent: "center", alignSelf: "flex-start",
    flexShrink: 0, width: 52, height: 54, borderRadius: radius.nav,
    backgroundColor: C.ink, borderWidth: 1, borderColor: "#856944",
  },
});
