import React from "react";
import { Platform, ScrollView, StyleSheet, type ViewStyle } from "react-native";

/** Web scroll stays on its panel when the pointer reaches either end. */
export function ScrollRegion({ style, ...props }: React.ComponentPropsWithRef<typeof ScrollView>) {
  return <ScrollView {...props} style={[Platform.OS === "web" && contained, style]} />;
}

const contained = { overscrollBehavior: "contain" } as ViewStyle;

export const desktopViewport = StyleSheet.create({
  frame: { position: "fixed" as never, top: 0, right: 0, bottom: 0, left: 0, overflow: "hidden" },
  column: { minWidth: 0, minHeight: 0, overflow: "hidden" },
});
