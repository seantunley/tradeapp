/**
 * An ⓘ that shows a short explanation: on hover or focus (desktop), on tap (phone). Read out as the button's hint.
 * The estimate tag's (#704: the owner asked for the estimate's explanation in a tooltip); the same look as My offer's.
 */
import React, { useState } from "react";
import { Pressable, StyleSheet, Text, View } from "react-native";

import { ESTIMATE_TAG, estimateLine } from "@/src/features/vehicle/tuAnswer";
import { body, TYPE } from "./fonts";
import { NavIcon } from "./NavIcon";
import { C } from "./tokens";
import { Tag } from "./ui";

export function InfoTip({ label, text, below, testID }: { label: string; text: string; below?: boolean; testID?: string }) {
  const [open, setOpen] = useState(false);
  return (
    <Pressable accessibilityRole="button" accessibilityLabel={label} accessibilityHint={text} testID={testID}
      onHoverIn={() => setOpen(true)} onHoverOut={() => setOpen(false)} onFocus={() => setOpen(true)} onBlur={() => setOpen(false)}
      onPress={() => setOpen((v) => !v)} style={{ padding: 2 }}>
      <NavIcon name="info" size={16} color={C.sand} />
      {open ? <Text role="tooltip" style={[s.tip, below ? { top: 26 } : { bottom: 26 }, TYPE.textXs, body(400)]}>{text}</Text> : null}
    </Pressable>
  );
}

/** The estimate's amber tag, its explanation in the ⓘ beside it (#704). `answered`: TransUnion was asked and had no
 *  price (the default), else it was never asked and the line says so. */
export function EstimateTag({ below, answered = true }: { below?: boolean; answered?: boolean }) {
  return (
    <View style={s.row} testID="estimate-tag">
      <Tag label={ESTIMATE_TAG} tone="amber" />
      <InfoTip label="About this estimate" text={estimateLine(answered)} below={below} testID="estimate-info" />
    </View>
  );
}

const s = StyleSheet.create({
  row: { flexDirection: "row", alignItems: "center", gap: 6, alignSelf: "flex-start", zIndex: 2 },
  tip: { position: "absolute", left: -10, width: 280, zIndex: 10, paddingVertical: 10, paddingHorizontal: 12, borderRadius: 10,
    backgroundColor: C.slate, borderWidth: 1, borderColor: C.mist, color: C.white },
});
