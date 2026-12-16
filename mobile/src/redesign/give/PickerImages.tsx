import React from "react";
import { Image, StyleSheet, type ImageSourcePropType } from "react-native";

export const photos = [require("@/assets/picker/hilux-white.jpg"), require("@/assets/picker/x3.jpg"),
  require("@/assets/picker/polo.jpg"), require("@/assets/picker/merc.jpg")];

export type BadgeProps = { name: string; source: ImageSourcePropType };

export function IndividualBadge({ source }: BadgeProps) {
  return <Image source={source} resizeMode="contain" fadeDuration={0} style={styles.logo} />;
}

export const styles = StyleSheet.create({
  logo: { width: "68%", height: "54%", marginTop: "-4%", overflow: "hidden" },
});
