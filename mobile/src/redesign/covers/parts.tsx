/** Pieces shared by Covers received on desktop and phone: the car thumbnail, the radio, Call / WhatsApp links. */
import React from "react";
import { Image, Linking, StyleSheet, View } from "react-native";

import { PHOTO_ORDER } from "@/src/types/vehicle";
import { resolvePhoto } from "@/src/utils/vehicle-detail";
import { Hatch } from "../Hatch";
import { useTokens } from "../tokens";

export function Thumb({ sub, width, height }: { sub: any; width: number; height: number }) {
  const t = useTokens();
  const uri = sub?.thumbnail || PHOTO_ORDER.map((p) => resolvePhoto(sub?.photos, p.key, p.fallback)).find(Boolean);
  return (
    <View style={{ width, height, borderRadius: 4, borderWidth: 1, borderColor: t.divider, overflow: "hidden" }}>
      {uri ? <Image source={{ uri }} style={StyleSheet.absoluteFill} resizeMode="cover" /> : <Hatch />}
    </View>
  );
}

export function Radio({ on }: { on: boolean }) {
  const t = useTokens();
  return (
    <View style={{ width: 18, height: 18, borderRadius: 9, borderWidth: 1.5, borderColor: t.text, alignItems: "center", justifyContent: "center" }}>
      <View style={{ width: 10, height: 10, borderRadius: 5, backgroundColor: on ? t.accent : "transparent" }} />
    </View>
  );
}

const digits = (p: string) => p.replace(/[^\d+]/g, "");
export const call = (phone: string) => Linking.openURL(`tel:${digits(phone)}`);
export const whatsapp = (phone: string) => {
  const d = digits(phone).replace(/^\+/, "");
  Linking.openURL(`https://wa.me/${d.startsWith("0") ? `27${d.slice(1)}` : d}`);
};
