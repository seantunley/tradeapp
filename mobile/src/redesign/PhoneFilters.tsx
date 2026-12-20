/** Counted phone filters wrap as a grid so the last option never disappears off the right edge. */
import React from "react";
import { Pressable, StyleSheet, Text, View } from "react-native";
import { body } from "./fonts";
import { C, CONTROL } from "./tokens";

type Choice = {
  label: string;
  count?: number | string;
  testID: string;
  selected: boolean;
  onPress: () => void;
};

export function PhoneFilters({ label, choices }: { label: string; choices: Choice[] }) {
  return <View role="group" accessibilityLabel={label} style={s.grid}>
    {choices.map(item => (
      <Pressable key={item.testID} accessibilityRole="button" accessibilityState={{ selected: item.selected }}
        testID={item.testID} onPress={item.onPress}
        style={({ pressed }) => [s.option, item.count == null && s.center, choices.length === 3 && s.third, item.selected && s.active, pressed && s.pressed]}>
        <Text style={[s.label, item.selected && s.mint]}>{item.label}</Text>
        {item.count != null ? <Text style={[s.count, item.selected && s.mint]}>{item.count}</Text> : null}
      </Pressable>
    ))}
  </View>;
}

const s = StyleSheet.create({
  grid: { flexDirection: "row", flexWrap: "wrap", gap: 7 },
  option: { flexDirection: "row", flexBasis: "46%", flexGrow: 1, alignItems: "center", justifyContent: "space-between",
    minHeight: 45, paddingVertical: 6, paddingHorizontal: 10, gap: 4, borderRadius: CONTROL.radius,
    backgroundColor: CONTROL.surface, borderWidth: 1, borderColor: CONTROL.edge },
  center: { justifyContent: "center" },
  third: { flexBasis: "29%", flexDirection: "column", justifyContent: "center", paddingHorizontal: 3, gap: 1 },
  active: { backgroundColor: CONTROL.selected, borderColor: CONTROL.selected },
  label: { ...body(600), fontSize: 13, lineHeight: 18, color: CONTROL.text, flexShrink: 1, textAlign: "center" },
  count: { ...body(700), fontSize: 15, lineHeight: 20, color: C.white, fontVariant: ["tabular-nums"] },
  mint: { color: CONTROL.selectedText },
  pressed: { opacity: 0.75 },
});
