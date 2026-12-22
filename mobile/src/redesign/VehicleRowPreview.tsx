import React from "react";
import { Image, StyleSheet, Text, View } from "react-native";

import { TYPE } from "./fonts";
import { Hatch } from "./Hatch";
import { ListPhoto, type ListPicture } from "./ListPhoto";
import { C, radius } from "./tokens";
import { VehicleListName, type VehicleListIdentity } from "./VehicleListName";

/** Stack the photo above the vehicle name when the table has less horizontal room. */
export const VEHICLE_PREVIEW_COMPACT_AT = 1200;

export function VehicleRowPreview({ photo, vehicle, fallback, description, compact, children }: {
  photo?: ListPicture; vehicle: VehicleListIdentity; fallback?: string; description?: string; compact: boolean; children?: React.ReactNode;
}) {
  return (
    <View style={[s.row, compact && s.stacked]}>
      <View style={[s.photo, compact && s.photoCompact]} testID="vehicle-row-photo">
        <ListPhoto photo={photo}>
          {uri => uri ? <Image source={{ uri }} style={StyleSheet.absoluteFill} resizeMode="cover" accessibilityIgnoresInvertColors aria-hidden /> : <Hatch />}
        </ListPhoto>
      </View>
      <View style={[s.details, !compact && s.detailsWide]}>
        <VehicleListName vehicle={vehicle} fallback={fallback} />
        {description ? <Text style={s.description}>{description}</Text> : null}
        {children}
      </View>
    </View>
  );
}

const s = StyleSheet.create({
  row: { flexDirection: "row", alignItems: "center", alignSelf: "stretch", gap: 12, minWidth: 0 },
  stacked: { flexDirection: "column", alignItems: "stretch", gap: 8 },
  photo: { width: 152, height: 88, flexShrink: 0, borderRadius: radius.thumb, backgroundColor: C.slate, overflow: "hidden" },
  photoCompact: { width: 100, height: 60 },
  details: { minWidth: 0, gap: 4 },
  detailsWide: { flex: 1 },
  description: { ...TYPE.textMd, color: C.paper },
});
