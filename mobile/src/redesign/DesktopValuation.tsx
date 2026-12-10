import React from "react";
import { Image, StyleSheet, Text, View } from "react-native";

import { valueLabel } from "@/src/features/vehicle/tuAnswer";
import { EstimateTag } from "./InfoTip";
import { body, TYPE } from "./fonts";
import { rand } from "./format";
import { C } from "./tokens";

const TRANSUNION_WORDMARK = require("@/assets/transunion-logo.png");

export function DesktopValuation({ trade, retail, estimate, answered }: {
  trade: number | null; retail: number | null; estimate: boolean; answered: boolean;
}) {
  return (
    <View style={s.strip} testID="desktop-valuation">
      <View style={s.source} testID={estimate ? "spec-estimate" : undefined}>
        {estimate ? <EstimateTag answered={answered} wrap /> : (
          <Image source={TRANSUNION_WORDMARK} style={s.wordmark} resizeMode="contain" accessibilityLabel="TransUnion" />
        )}
      </View>
      <View style={s.values}>
        <View style={s.value} testID="valuation-trade">
          <Text style={s.label}>{valueLabel("trade", estimate)}</Text>
          <Text style={s.amount}>{rand(trade)}</Text>
        </View>
        <View style={s.value} testID="valuation-retail">
          <Text style={s.label}>{valueLabel("retail", estimate)}</Text>
          <Text style={s.amount}>{rand(retail)}</Text>
        </View>
      </View>
    </View>
  );
}

const s = StyleSheet.create({
  strip: { flexDirection: "row", flexWrap: "wrap", alignItems: "center", columnGap: 14, rowGap: 8 },
  source: { width: 174, minHeight: 44, justifyContent: "center" },
  wordmark: { width: 120, height: 32 },
  values: { flexDirection: "row", alignItems: "flex-start", flexGrow: 1, minWidth: 212, maxWidth: 290, gap: 12,
    borderLeftWidth: 1, borderColor: C.mist, paddingLeft: 14 },
  value: { flex: 1, minWidth: 0 },
  label: { ...TYPE.textXs, color: C.paper },
  amount: { ...body(700), color: C.white, fontSize: 19, lineHeight: 24, fontVariant: ["tabular-nums"] },
});
