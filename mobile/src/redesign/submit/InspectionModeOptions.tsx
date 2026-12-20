import React from "react";
import { Pressable, StyleSheet, Text, View } from "react-native";
import type { InspectionMode } from "@/src/features/submit/guidedInspection";
import { C, HOME } from "../tokens";
import { body, TYPE } from "../fonts";
import { radioKeys } from "./radioKeys";
import { NavIcon } from "../NavIcon";

export const INSPECTION_MODE_LABELS: Record<InspectionMode,string> = {
  guided: "Guided Inspection", notes: "Inspection Note-Taker",
};
const options: { mode: InspectionMode; sub: string }[] = [
  { mode: "guided", sub: "She guides. You inspect." },
  { mode: "notes", sub: "You lead. She listens." },
];
export function InspectionModeOptions({ mode, onChange, disabled, saving, saveError, testID = "inspection-mode" }: {
  mode: InspectionMode; onChange: (mode: InspectionMode) => void; disabled?: boolean; saving?: boolean; saveError?: boolean; testID?: string;
}) {
  return <View style={s.group} accessibilityRole="radiogroup" accessibilityLabel="Inspection assistant mode" testID={testID}>
    {options.map(item => <Pressable key={item.mode} accessibilityRole="radio" accessibilityLabel={INSPECTION_MODE_LABELS[item.mode]}
      aria-checked={mode === item.mode} {...radioKeys(mode === item.mode)}
      accessibilityState={{ checked: mode === item.mode, disabled: !!disabled || !!saving }}
      testID={testID + "-" + item.mode} disabled={disabled || saving} onPress={() => onChange(item.mode)}
      style={[s.choice, mode === item.mode && s.selected, (disabled || saving) && { opacity: .7 }]}>
      <NavIcon name={item.mode === "guided" ? "getCover" : "chat"} size={22} color={mode === item.mode ? HOME.surfaces.mint[0] : C.sand} />
      <View style={{ flex: 1, minWidth: 0, gap: 2 }}>
        <Text style={s.title}>{INSPECTION_MODE_LABELS[item.mode]}</Text>
        <Text style={s.hint}>{item.sub}</Text>
      </View>
      {mode === item.mode ? <NavIcon name="check" size={18} color={HOME.surfaces.mint[0]} /> : null}
    </Pressable>)}
    {saveError ? <Text style={[s.hint, { color: C.amber }]}>Choice active for now. Could not remember it on this device; tap again to retry.</Text> : null}
  </View>;
}
const s = StyleSheet.create({
  group: { gap: 7 },
  choice: { flexDirection: "row", alignItems: "center", gap: 10, minHeight: 60, padding: 11,
    borderRadius: 13, borderWidth: 1, borderColor: "#405C54", backgroundColor: "#192B27" },
  selected: { borderColor: HOME.surfaces.mint[0], backgroundColor: "#294339" },
  title: { ...body(700), color: C.white, fontSize: 14 },
  hint: { ...TYPE.textXs, color: C.sand },
});
