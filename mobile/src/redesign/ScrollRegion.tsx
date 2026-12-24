import React, { createContext } from "react";
import { Platform, ScrollView, StyleSheet, type ViewStyle } from "react-native";

type ScrollerProps = React.ComponentPropsWithRef<typeof ScrollView> & { onEnd?: () => void };

/** The photos of rows not near the screen yet. A phone build has no IntersectionObserver, so each looks again when a page moves. */
export const waitingPhotos = new Set<() => void>();
export const lookAgain = () => waitingPhotos.forEach(look => look());

/** True inside a Scroller, which draws all its rows at once. A FlatList draws only those near the screen. */
export const EveryRowDrawn = createContext(false);

/** A ScrollView that says when its end is near and, on a phone, when the photos in it should look again. */
export function Scroller({ onEnd, onScroll, onContentSizeChange, ...props }: ScrollerProps) {
  const phone = Platform.OS !== "web";
  return <EveryRowDrawn.Provider value>
    <ScrollView scrollEventThrottle={120} {...props}
      onContentSizeChange={phone ? (width, height) => { onContentSizeChange?.(width, height); lookAgain(); } : onContentSizeChange}
      onScroll={phone || onEnd || onScroll ? event => {
        const e = event.nativeEvent;
        onScroll?.(event);
        if (onEnd && e.contentOffset.y > 0 && e.contentOffset.y + e.layoutMeasurement.height >= e.contentSize.height - 320) onEnd();
        if (phone) lookAgain();
      } : undefined} />
  </EveryRowDrawn.Provider>;
}

/** Web scroll stays on its panel when the pointer reaches either end. */
export function ScrollRegion({ style, ...props }: ScrollerProps) {
  return <Scroller {...props} style={[Platform.OS === "web" && contained, style]} />;
}

const contained = { overscrollBehavior: "contain" } as ViewStyle;

export const desktopViewport = StyleSheet.create({
  frame: { position: "fixed" as never, top: 0, right: 0, bottom: 0, left: 0, overflow: "hidden" },
  column: { minWidth: 0, minHeight: 0, overflow: "hidden" },
});
