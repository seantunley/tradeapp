/** The desktop car pages' header: back, then the make, the car's name with its derivative, its status line and the actions. */
import React from "react";
import { Image, StyleSheet, Text, View } from "react-native";

import { makeLogo } from "@/src/data/makeLogos";
import { carNameParts, modelName } from "@/src/utils/carName";
import { body } from "./fonts";
import { C } from "./tokens";

export function VehicleDetailHeader({ back, actions, year, make, model, derivative, children, testID }: {
  back: React.ReactNode; actions?: React.ReactNode;
  year?: unknown; make?: string | null; model?: string | null; derivative?: string | null;
  children: React.ReactNode; testID: string;
}) {
  const logo = makeLogo(make);
  const { yearAndMake, modelAndDerivative } = carNameParts(year, make, model, derivative);
  // Move only a complete leading model beside the make. Catalogue derivatives can
  // repeat a make or contain a different model, so keep the canonical name intact.
  const name = modelName(model, derivative, make);
  const split = name && (modelAndDerivative + " ").toLowerCase().startsWith(name.toLowerCase() + " ");
  const title = split ? [yearAndMake, name].filter(Boolean).join(" ") : yearAndMake || modelAndDerivative || "Vehicle";
  const subtitle = split ? modelAndDerivative.slice(name.length).trim() : yearAndMake ? modelAndDerivative : "";
  return (
    <View style={s.header} testID={testID}>
      {back}
      <View style={s.row}>
        {logo ? (
          <View style={s.makeSlot} testID="vehicle-make-logo" aria-hidden>
            <Image source={logo} style={s.makeLogo} resizeMode="contain" accessibilityIgnoresInvertColors />
          </View>
        ) : null}
        <View style={s.identity}>
          <View style={s.name} accessibilityRole="header">
            <Text style={s.title}>{title}</Text>
            {subtitle ? <Text style={s.derivative}>{subtitle}</Text> : null}
          </View>
          {children}
        </View>
        {actions ? <View style={s.actions}>{actions}</View> : null}
      </View>
    </View>
  );
}

const s = StyleSheet.create({
  header: { gap: 8 },
  row: { flexDirection: "row", alignItems: "center", gap: 14 },
  identity: { flex: 1, minWidth: 0, gap: 5 },
  name: { flexDirection: "row", flexWrap: "wrap", alignItems: "baseline", columnGap: 12, rowGap: 3 },
  title: { ...body(700), color: C.white, fontSize: 26, lineHeight: 30, letterSpacing: -0.26 },
  derivative: { ...body(600), color: C.paper, fontSize: 17, lineHeight: 20 },
  makeSlot: { width: 56, height: 56, flexShrink: 0, alignItems: "center", justifyContent: "center",
    backgroundColor: C.slate, borderWidth: 1, borderColor: C.mist, borderRadius: 9 },
  makeLogo: { width: 44, height: 44 },
  actions: { flexDirection: "row", alignItems: "center", gap: 10, flexShrink: 0 },
});
