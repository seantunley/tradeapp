import React, { useState } from "react";
import { Image, Platform, StyleSheet, View, type ImageSourcePropType } from "react-native";
import { Asset } from "expo-asset";
import { badgeIndex, gridSide as side } from "./pickLogos";

export const photos = [require("@/assets/picker/hilux-white.jpg"), require("@/assets/picker/x3.jpg"),
  require("@/assets/picker/polo.jpg"), require("@/assets/picker/merc.jpg")];
const sheet = Platform.OS === "web" ? Asset.fromModule(require("@/assets/picker/makes.webp")).uri : "";

// Start alongside the catalogue, and only fetch body photos once the agent enters setup.
// Installed native builds already ship the individual badges and photos.
export function warmPickerArt(bodies: boolean) {
  if (!sheet) return;
  const urls = bodies ? photos.map(photo => Asset.fromModule(photo).uri) : [sheet];
  for (const url of urls) void Image.prefetch(url).catch(() => {});
}

export function Badge({ name, source }: { name: string; source: ImageSourcePropType }) {
  const [failed, setFailed] = useState(false);
  const index = badgeIndex(name);
  if (failed || !sheet || index === undefined) {
    return <Image source={source} resizeMode="contain" fadeDuration={0} style={s.logo} />;
  }
  // Crop inside the tile's padding so subpixel movement never reveals the neighbouring cell.
  const cell = 104;
  const offset = (n: number) => -(n * cell + (cell - 100) / 2) + "%";
  return <View style={s.logo} pointerEvents="none">
    <img alt="" draggable={false} src={sheet} onError={() => setFailed(true)} style={{
      position: "absolute", maxWidth: "none", width: side * cell + "%", height: side * cell + "%",
      left: offset(index % side), top: offset(Math.floor(index / side)),
    }} />
  </View>;
}

const s = StyleSheet.create({
  logo: { width: "68%", height: "54%", marginTop: "-4%", overflow: "hidden" },
});
