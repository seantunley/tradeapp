import { useMemo, useState } from "react";
import { Animated, Platform, type NativeScrollEvent, type NativeSyntheticEvent } from "react-native";

const NATIVE_DRIVER = Platform.OS !== "web";

/**
 * A picker wheel as a turning drum: each row tilts away, shrinks and fades with its distance from the centre row,
 * driven by the scroll position itself (on the native driver on phones, so it stays smooth). Use `onScroll` on an
 * Animated.ScrollView (scrollEventThrottle 16) whose row i is centred at scroll y = i × rowHeight, and wrap each row's
 * content in an Animated.View with `rowStyle(i)`.
 */
export function useDrum(rowHeight: number, rows: number,
                        listener?: (e: NativeSyntheticEvent<NativeScrollEvent>) => void) {
  const [scrollY] = useState(() => new Animated.Value(0));
  const onScroll = useMemo(
    () => Animated.event([{ nativeEvent: { contentOffset: { y: scrollY } } }], { useNativeDriver: NATIVE_DRIVER, listener }),
    [scrollY, listener],
  );
  const styles = useMemo(() => Array.from({ length: rows }, (_, i) => {
    const away = Animated.subtract(scrollY, i * rowHeight); // > 0: the row has passed above the centre
    const near = [-2 * rowHeight, 0, 2 * rowHeight];
    return {
      opacity: away.interpolate({ inputRange: [-3 * rowHeight, 0, 3 * rowHeight], outputRange: [0.15, 1, 0.15], extrapolate: "clamp" }),
      transform: [
        { perspective: 600 },
        { rotateX: away.interpolate({ inputRange: near, outputRange: ["-55deg", "0deg", "55deg"], extrapolate: "clamp" }) },
        { scale: away.interpolate({ inputRange: near, outputRange: [0.86, 1, 0.86], extrapolate: "clamp" }) },
      ],
    };
  }), [rows, rowHeight, scrollY]);
  return { onScroll, rowStyle: (i: number) => styles[i] };
}
