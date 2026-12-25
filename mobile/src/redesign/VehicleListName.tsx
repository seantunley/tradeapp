import React from "react";
import { Image, Platform, StyleSheet, Text, View } from "react-native";

import { makeLogo } from "@/src/data/makeLogos";
import { carNameParts } from "@/src/utils/carName";
import { body } from "./fonts";
import { C, radius } from "./tokens";

export type VehicleListIdentity = {
  year?: unknown;
  year_registered?: unknown;
  year_of_production?: unknown;
  make_name?: string | null;
  model_name?: string | null;
  derivative_name?: string | null;
};

/** The detail heading's name and dark make badge, sized for a list cell. */
export function VehicleListName({ vehicle, fallback = "Vehicle", small = false, badge = true }: {
  vehicle: VehicleListIdentity; fallback?: string; small?: boolean; badge?: boolean;
}) {
  const { year, year_registered, year_of_production, make_name, model_name, derivative_name } = vehicle;
  const { yearAndMake, modelAndDerivative } = carNameParts(year_registered ?? year ?? year_of_production, make_name, model_name, derivative_name);
  const logo = badge ? makeLogo(make_name) : null;

  return (
    <View style={[s.name, small && s.smallName]} testID="vehicle-list-name">
      {logo ? <View style={[s.badge, small && s.smallBadge]} testID="vehicle-list-make-logo" aria-hidden>
        <Image source={logo} style={[s.logo, small && s.smallLogo]} resizeMode="contain" accessibilityIgnoresInvertColors />
      </View> : null}
      <View style={s.lines}>
        <Text style={[s.primary, small && s.smallPrimary]}>{yearAndMake || modelAndDerivative || fallback}</Text>
        {yearAndMake && modelAndDerivative ? <Text style={[s.secondary, small && s.smallSecondary]}>{modelAndDerivative}</Text> : null}
      </View>
    </View>
  );
}

const s = StyleSheet.create({
  name: { flexDirection: "row", alignItems: "center", gap: 9, minWidth: 0 },
  smallName: { gap: 7 },
  badge: { width: 38, height: 38, flexShrink: 0, alignItems: "center", justifyContent: "center", backgroundColor: C.slate,
    borderWidth: 1, borderColor: C.fog, borderRadius: radius.thumb },
  smallBadge: { width: 28, height: 28, borderRadius: 6 },
  logo: { width: 27, height: 27, ...(Platform.OS === "web" ? { filter: "drop-shadow(0 0 1px rgba(233,228,220,0.45))" } : {}) },
  smallLogo: { width: 20, height: 20 },
  lines: { minWidth: 0, flexShrink: 1, gap: 2 },
  primary: { ...body(700), fontSize: 17, lineHeight: 21, color: C.white },
  secondary: { ...body(700), fontSize: 14, lineHeight: 18, color: C.paper, textTransform: "uppercase" },
  smallPrimary: { fontSize: 15, lineHeight: 19 },
  smallSecondary: { fontSize: 12, lineHeight: 16 },
});
