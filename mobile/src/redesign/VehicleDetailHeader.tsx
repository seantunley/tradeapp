import React from "react";
import { Image, StyleSheet, Text, useWindowDimensions, View } from "react-native";

import { makeLogo } from "@/src/data/makeLogos";
import { carNameParts, modelLabel } from "@/src/utils/carName";
import { body } from "./fonts";
import { C, radius } from "./tokens";

export function VehicleDetailHeader({ back, report, actions, year, make, model, derivative, children, testID, modelInTitle }: {
  back: React.ReactNode; report: React.ReactNode; actions?: React.ReactNode;
  year?: unknown; make?: string | null; model?: string | null; derivative?: string | null;
  children: React.ReactNode; testID: string; modelInTitle?: boolean;
}) {
  const { width } = useWindowDimensions();
  const narrow = width < (modelInTitle ? 1120 : 1200);
  const logo = makeLogo(make);
  const { yearAndMake, modelAndDerivative } = carNameParts(year, make, model, derivative);
  // Move only a complete leading model to the first line. Catalogue derivatives can
  // repeat a make or contain a different model, so keep the canonical name intact.
  const name = modelInTitle ? modelLabel(model, derivative, make) : "";
  const split = name && (modelAndDerivative + " ").toLowerCase().startsWith(name.toLowerCase() + " ");
  const title = split ? [yearAndMake, name].filter(Boolean).join(" ") : yearAndMake || modelAndDerivative || "Vehicle";
  const subtitle = split ? modelAndDerivative.slice(name.length).trim() : yearAndMake ? modelAndDerivative : "";
  return (
    <View style={s.header} testID={testID}>
      <View style={s.navigation}>
        {back}
        {narrow ? actions : null}
      </View>
      <View style={[s.row, narrow && s.stack]}>
        <View style={[s.identity, !narrow && s.identityWide, !narrow && modelInTitle && width < 1550 && { flex: 1.7 }]}>
          <View style={s.titleRow}>
            {logo ? (
              <View style={[s.makeSlot, modelInTitle && { height: 60 }]} testID="vehicle-make-logo" aria-hidden>
                <Image source={logo} style={s.makeLogo} resizeMode="contain" accessibilityIgnoresInvertColors />
              </View>
            ) : null}
            <View style={s.identityText} accessibilityRole="header">
              <Text style={s.title}>{title}</Text>
              {subtitle ? <Text style={[s.derivative, modelInTitle && { textTransform: "none" }]}>{subtitle}</Text> : null}
            </View>
          </View>
          {children}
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
  identity: { minWidth: 0, gap: 8 },
  identityWide: { flex: 1 },
  titleRow: { flexDirection: "row", alignItems: "center", gap: 14 },
  identityText: { minWidth: 0, flexShrink: 1, gap: 3 },
  title: { ...body(700), color: C.white, fontSize: 31, lineHeight: 34 },
  derivative: { ...body(700), color: C.paper, fontSize: 22, lineHeight: 26, textTransform: "uppercase" },
  makeSlot: { width: 74, height: 74, flexShrink: 0, alignItems: "center", justifyContent: "center",
    backgroundColor: C.slate, borderWidth: 1, borderColor: C.fog, borderRadius: radius.thumbLg },
  makeLogo: { width: 62, height: 62 },
  report: { alignSelf: "center", maxWidth: "100%" },
  actions: { flex: 1, minWidth: 0, alignSelf: "stretch", justifyContent: "flex-end", alignItems: "flex-end" },
});
