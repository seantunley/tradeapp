import React from "react";
import { Image, StyleSheet, Text, View } from "react-native";

import { heading, TYPE } from "./fonts";
import { Hatch } from "./Hatch";
import { C, radius } from "./tokens";

/** Stack the photo above the vehicle name when the table has less horizontal room. */
export const VEHICLE_PREVIEW_COMPACT_AT = 1200;

export function VehicleRowPreview({ photo, title, titleAside, description, compact, children }: {
  photo?: string | null; title: string; titleAside?: React.ReactNode; description?: string; compact: boolean; children?: React.ReactNode;
}) {
  return (
    <View style={[s.row, compact && s.stacked]}>
      <View style={[s.photo, compact && s.photoCompact]} testID="vehicle-row-photo">
        {photo ? <Image source={{ uri: photo }} style={StyleSheet.absoluteFill} resizeMode="cover" accessibilityIgnoresInvertColors aria-hidden /> : <Hatch />}
      </View>
      <View style={[s.details, !compact && s.detailsWide]}>
        <Text style={s.title}>{title}</Text>
        {description ? <Text style={s.description}>{description}</Text> : null}
        {children}
      </View>
      {titleAside ? <View style={compact ? s.badgeCompact : undefined}>{titleAside}</View> : null}
    </View>
  );
}

const s = StyleSheet.create({
  row: { flexDirection: "row", alignItems: "center", alignSelf: "stretch", gap: 16, minWidth: 0 },
  stacked: { flexDirection: "column", alignItems: "stretch", gap: 8 },
  photo: { width: 152, height: 88, borderRadius: radius.thumb, backgroundColor: C.slate, overflow: "hidden" },
  photoCompact: { width: 100, height: 60 },
  details: { minWidth: 0, gap: 4 },
  detailsWide: { flex: 1 },
  badgeCompact: { alignSelf: "flex-start" },
  title: { ...heading(600), fontSize: 22, lineHeight: 27, color: C.white },
  description: { ...TYPE.textMd, color: C.paper },
});
