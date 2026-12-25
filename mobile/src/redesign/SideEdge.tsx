import React from "react";
import { StyleSheet, View } from "react-native";
import { usePathname } from "expo-router";

import { activeKey } from "./nav";
import { SIDES, sideOf } from "./side";

/** A line along the top of the page in its side's colour: green for getting cover, blue for giving it (#1546). */
export function SideEdge() {
  const side = sideOf(activeKey(usePathname() || "/"));
  return side ? <View testID={`side-edge-${side}`} aria-hidden style={[s.edge, { backgroundColor: SIDES[side].accent }]} /> : null;
}

const s = StyleSheet.create({ edge: { position: "absolute", top: 0, left: 0, right: 0, height: 3, zIndex: 5, pointerEvents: "none" } });
