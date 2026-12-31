/** The badge and note for a car the police gave a new VIN (#1632): on its owner's page, on Give cover and on a shared
 *  car. Nothing for any other car. */
import React from "react";
import { Text, View, type StyleProp, type ViewStyle } from "react-native";

import { policeVin } from "@/src/utils/vin";
import { TYPE } from "./fonts";
import { C } from "./tokens";
import { Tag } from "./ui";

export function PoliceVin({ vin, style }: { vin: string | null | undefined; style?: StyleProp<ViewStyle> }) {
  if (!policeVin(vin)) return null;
  return <View style={[{ gap: 6, alignItems: "flex-start" }, style]} testID="police-vin">
    <Tag tone="amber" label="Police Assigned VIN" />
    <Text style={[TYPE.textSm, { color: C.sand }]}>
      The police gave this car a new VIN. Reports on it may not show history recorded under its original VIN.
    </Text>
  </View>;
}
