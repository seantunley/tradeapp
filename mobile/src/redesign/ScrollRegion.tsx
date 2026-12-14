import React from "react";
import { Platform, ScrollView, StyleSheet, type ScrollViewProps, type ViewStyle } from "react-native";

/** Web scroll stays on its panel when the pointer reaches either end. */
export function ScrollRegion({ style, onEnd, ...props }: React.ComponentPropsWithRef<typeof ScrollView> & { onEnd?: () => void }) {
  return <ScrollView {...endScroll(onEnd)} {...props} style={[Platform.OS === "web" && contained, style]} />;
}

export function endScroll(onEnd?: () => void): Pick<ScrollViewProps, "onScroll" | "scrollEventThrottle"> {
  if (!onEnd) return {};
  return { scrollEventThrottle: 120, onScroll: ({ nativeEvent: e }) => {
    if (e.contentOffset.y > 0 && e.contentOffset.y + e.layoutMeasurement.height >= e.contentSize.height - 320) onEnd();
  } };
}

const contained = { overscrollBehavior: "contain" } as ViewStyle;

export const desktopViewport = StyleSheet.create({
  frame: { position: "fixed" as never, top: 0, right: 0, bottom: 0, left: 0, overflow: "hidden" },
  column: { minWidth: 0, minHeight: 0, overflow: "hidden" },
});
