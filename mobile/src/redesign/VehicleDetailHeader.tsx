import React from "react";
import { Image, StyleSheet, useWindowDimensions, View } from "react-native";

import { makeLogo } from "@/src/data/makeLogos";

export function VehicleDetailHeader({ back, report, actions, make, children, testID }: {
  back: React.ReactNode; report: React.ReactNode; actions?: React.ReactNode; make?: string | null;
  children: React.ReactNode; testID: string;
}) {
  const { width } = useWindowDimensions();
  const narrow = width < 1200;
  const logo = makeLogo(make);
  return (
    <View style={s.header} testID={testID}>
      <View style={s.navigation}>
        {back}
        {narrow ? actions : null}
      </View>
      <View style={[s.row, narrow && s.stack]}>
        <View style={[s.identity, narrow && s.identityStack]}>
          {logo ? (
            <View style={s.makeSlot} testID="vehicle-make-logo" aria-hidden>
              <Image source={logo} style={s.makeLogo} resizeMode="contain" accessibilityIgnoresInvertColors />
            </View>
          ) : null}
          <View style={s.identityText}>{children}</View>
        </View>
        <View style={s.report}>{report}</View>
        {narrow ? null : <View style={s.actions}>{actions}</View>}
      </View>
    </View>
  );
}

const s = StyleSheet.create({
  header: { gap: 8 },
  navigation: { flexDirection: "row", alignItems: "center", justifyContent: "space-between", gap: 10, flexWrap: "wrap" },
  row: { flexDirection: "row", alignItems: "center", gap: 16 },
  stack: { flexDirection: "column", alignItems: "stretch", gap: 10 },
  identity: { flex: 1, minWidth: 0, flexDirection: "row", alignItems: "center", gap: 14 },
  identityStack: { flex: 0 },
  identityText: { minWidth: 0, flexShrink: 1, gap: 7 },
  makeSlot: { width: 64, height: 64, flexShrink: 0, alignItems: "center", justifyContent: "center" },
  makeLogo: { width: 54, height: 54, filter: "drop-shadow(0 0 1px rgba(233,228,220,0.65))" },
  report: { alignSelf: "center", maxWidth: "100%" },
  actions: { flex: 1, minWidth: 0, alignSelf: "stretch", justifyContent: "flex-end", alignItems: "flex-end" },
});
