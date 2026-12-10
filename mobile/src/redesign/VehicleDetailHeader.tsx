import React from "react";
import { StyleSheet, useWindowDimensions, View } from "react-native";

export function VehicleDetailHeader({ back, report, actions, children, testID }: {
  back: React.ReactNode; report: React.ReactNode; actions?: React.ReactNode; children: React.ReactNode; testID: string;
}) {
  const { width } = useWindowDimensions();
  const narrow = width < 1200;
  return (
    <View style={s.header} testID={testID}>
      <View style={s.navigation}>
        {back}
        {narrow ? actions : null}
      </View>
      <View style={[s.row, narrow && s.stack]}>
        <View style={[s.identity, narrow && s.identityStack]}>{children}</View>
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
  identity: { flex: 1, minWidth: 0, gap: 7 },
  identityStack: { flex: 0 },
  report: { alignSelf: "center", maxWidth: "100%" },
  actions: { flex: 1, minWidth: 0, alignSelf: "stretch", justifyContent: "flex-end", alignItems: "flex-end" },
});
