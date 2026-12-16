import React from "react";
import { Pressable, StyleSheet, Text, View } from "react-native";
import { Image } from "expo-image";

import { MECHANICAL, PANELS, WHEEL_POSITIONS, panelDetails, type MarkedPanel } from "@/src/features/submit/options";
import { body } from "../fonts";
import { NavIcon } from "../NavIcon";
import { C } from "../tokens";

const art: Record<string, number> = {
  tyre: require("../../../assets/images/inspection-tyre.webp"),
  rim: require("../../../assets/images/inspection-rim.webp"),
  suspension: require("../../../assets/images/inspection-suspension.webp"),
  gearbox: require("../../../assets/images/inspection-gearbox.webp"),
  drivetrain: require("../../../assets/images/inspection-drivetrain.webp"),
  engine: require("../../../assets/images/inspection-engine.webp"),
  electrical: require("../../../assets/images/inspection-electrical.webp"),
  brakes: require("../../../assets/images/inspection-brakes.webp"),
};

export function ConditionParts({ mechanical, marks, selected, onSelect, photoPanels = [], fill }: {
  mechanical: boolean; marks: MarkedPanel[]; selected?: string | null; onSelect?: (id: string) => void;
  photoPanels?: string[]; fill?: boolean;
}) {
  const part = (id: string, kind = id, spare = false) => {
    const active = selected === id;
    const index = marks.findIndex(m => m.panel === id);
    const mark = marks[index];
    const name = PANELS.find(([key]) => key === id)?.[1] ?? id;
    const photo = photoPanels.includes(id);
    const label = mechanical || spare ? name : kind === "tyre" ? "Tyre" : "Rim";
    return <Pressable key={id} testID={"panel-" + id} onPress={() => onSelect?.(id)} disabled={!onSelect}
      accessibilityRole="button" accessibilityState={{ selected: active }}
      accessibilityLabel={[name, ...(mark ? panelDetails(mark) : []), photo && "photo attached"].filter(Boolean).join(", ")}
      style={({ hovered, focused, pressed }: any) => [s.part, mechanical && s.system, spare && s.spare,
        (hovered || pressed) && { backgroundColor: C.wash, borderColor: C.sand },
        active && { backgroundColor: C.green + "14", borderColor: C.green },
        focused && { borderColor: C.white }]}>
      {!spare ? <Image source={art[kind]} contentFit="contain" style={mechanical ? s.machine : s.wheel} /> : null}
      <Text style={[s.label, active && { color: C.green }]}>{label}</Text>
      {mark ? <View style={[s.badge, !spare && s.top, { backgroundColor: active ? C.green : "#FFBC43" }]}>
        <Text style={s.number}>{index + 1}</Text>
      </View> : null}
      {photo ? <View style={s.camera}><NavIcon name="camera" size={13} color={C.white} /></View> : null}
    </Pressable>;
  };
  const systemIds = Object.keys(MECHANICAL);
  return <View style={[s.grid, fill && { width: "100%" }]} accessibilityLabel={mechanical ? "Mechanical" : "Tyres and rims"}>
    {mechanical ? systemIds.filter((_, i) => i % 2 === 0).map((id, i) =>
      <View key={id} style={s.row}>{part(id)}{part(systemIds[i * 2 + 1])}</View>) : <>
      <Text style={s.orientation}>↑ FRONT</Text>
      {[0, 2].map(i => <View key={i} style={s.row}>
        {WHEEL_POSITIONS.slice(i, i + 2).map(pos => <View key={pos} style={s.group}>
          <Text style={s.label}>{pos[0].toUpperCase() + pos.slice(1).replace("_", " ")}</Text>
          <View style={s.pair}>
            {part(pos + "_tyre", "tyre")}
            <View style={s.divider} />
            {part(pos + "_rim", "rim")}
          </View>
        </View>)}
      </View>)}
      <Text style={s.orientation}>REAR ↓</Text>
      <View style={s.row}>{part("spare_tyre", "tyre", true)}{part("spare_rim", "rim", true)}</View>
    </>}
  </View>;
}

const s = StyleSheet.create({
  grid: { width: "48%", gap: 9 },
  row: { flexDirection: "row", gap: 10 },
  pair: { flexDirection: "row", alignItems: "stretch", gap: 2 },
  divider: { width: 1, backgroundColor: C.mist, marginVertical: 8 },
  group: { flex: 1, gap: 4, padding: 5, paddingTop: 10, borderRadius: 13, borderWidth: 1, borderColor: C.fog },
  part: { flex: 1, minWidth: 0, gap: 5, borderWidth: 1, borderRadius: 10, borderColor: "transparent",
    alignItems: "center", justifyContent: "center", paddingVertical: 7 },
  system: { borderColor: C.fog, paddingVertical: 9 },
  spare: { borderColor: C.fog, flexDirection: "row", minHeight: 44 },
  machine: { width: "94%", aspectRatio: 1.85, maxHeight: 135 },
  wheel: { width: "97%", aspectRatio: 0.78, maxHeight: 149 },
  label: { ...body(700), fontSize: 14, textAlign: "center", color: C.white, flexShrink: 1 },
  number: { ...body(700), fontSize: 13, color: C.void },
  badge: { width: 23, height: 23, alignItems: "center", justifyContent: "center", borderRadius: 12 },
  top: { position: "absolute", top: 4, right: 3 },
  camera: { position: "absolute", top: 4, left: 3, padding: 4, backgroundColor: C.ink, borderRadius: 11 },
  orientation: { ...body(700), fontSize: 11, letterSpacing: 2, color: C.paper, textAlign: "center" },
});
