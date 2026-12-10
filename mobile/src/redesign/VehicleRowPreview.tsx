import React from "react";
import { Image, StyleSheet, Text, View } from "react-native";

import { heading, TYPE } from "./fonts";
import { Hatch } from "./Hatch";
import { C, radius } from "./tokens";

/** Use a smaller photo where the other desktop table columns leave less room. */
export const VEHICLE_PREVIEW_COMPACT_AT = 1100;

export function VehicleRowPreview({ photo, title, description, compact, children }: {
  photo?: string | null; title: string; description: string; compact: boolean; children?: React.ReactNode;
}) {
  return (
    <View style={s.row}>
      <View style={[s.photo, compact && s.photoCompact]} testID="vehicle-row-photo">
        {photo ? <Image source={{ uri: photo }} style={StyleSheet.absoluteFill} resizeMode="cover" accessibilityIgnoresInvertColors aria-hidden /> : <Hatch />}
      </View>
      <View style={s.details}>
        <Text style={s.title} numberOfLines={2}>{title}</Text>
        {description ? <Text style={s.description}>{description}</Text> : null}
        {children}
      </View>
    </View>
  );
}

const s = StyleSheet.create({
  row: { flexDirection: "row", alignItems: "center", alignSelf: "stretch", gap: 12, minWidth: 0 },
  photo: { width: 128, height: 72, borderRadius: radius.nav, backgroundColor: C.slate, overflow: "hidden" },
  photoCompact: { width: 84, height: 52 },
  details: { flex: 1, minWidth: 0, gap: 3 },
  title: { ...heading(600), fontSize: 18, lineHeight: 22, color: C.white },
  description: { ...TYPE.textSm, color: C.paper },
});
