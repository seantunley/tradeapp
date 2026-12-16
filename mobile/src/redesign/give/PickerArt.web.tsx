import React, { useSyncExternalStore } from "react";
import { Image, View } from "react-native";
import { Asset } from "expo-asset";
import grid from "@/assets/picker/makes.json";
import { makeKey } from "./picks";
import { IndividualBadge, photos, styles, type BadgeProps } from "./PickerImages";

export { photos };

const sheet = Asset.fromModule(require("@/assets/picker/makes.webp")).uri;
const side = grid.side;
const positions = new Map(grid.names.map((key, i) => [key, i]));
export const badgeIndex = (name: string) => positions.get(makeKey(name));

// A failed sheet switches all mounted badges and future pages to local files until reload.
let sheetFailed = false;
const listeners = new Set<() => void>();
const hasFailed = () => sheetFailed;
function subscribe(listener: () => void) {
  listeners.add(listener);
  return () => { listeners.delete(listener); };
}
function failSheet() {
  if (sheetFailed) return;
  sheetFailed = true;
  listeners.forEach(listener => listener());
}

export function warmPickerArt(bodies: boolean) {
  if (bodies) {
    // silent-ok: a warm-up only; a photo that fails to prefetch loads normally when the picker shows it
    for (const photo of photos) void Image.prefetch(Asset.fromModule(photo).uri).catch(() => {});
  } else if (!sheetFailed) {
    void Image.prefetch(sheet).catch(failSheet);
  }
}

export function Badge(props: BadgeProps) {
  const failed = useSyncExternalStore(subscribe, hasFailed, hasFailed);
  const index = badgeIndex(props.name);
  if (failed || index === undefined) return <IndividualBadge {...props} />;
  // Crop inside the tile's padding so subpixel movement never reveals the neighbouring cell.
  const cell = 104;
  const offset = (n: number) => -(n * cell + (cell - 100) / 2) + "%";
  return <View style={styles.logo} pointerEvents="none">
    <img alt="" draggable={false} src={sheet} onError={failSheet} style={{
      position: "absolute", maxWidth: "none", width: side * cell + "%", height: side * cell + "%",
      left: offset(index % side), top: offset(Math.floor(index / side)),
    }} />
  </View>;
}
