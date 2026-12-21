import { Fragment, forwardRef } from "react";
import { ScrollView, View, type ScrollViewProps, type ViewStyle } from "react-native";

// Web uses DOM focus scrolling and PanResponder. The native keyboard controller
// has no keyboard events on this platform. Keep a single flex root for both.
export { View as GestureHandlerRootView, Fragment as KeyboardProvider };

export const KeyboardAwareScrollView = forwardRef<ScrollView, ScrollViewProps & { bottomOffset?: number }>(
  function KeyboardAwareScrollView({ bottomOffset = 0, style, ...props }, ref) {
    const padding = { scrollPaddingBottom: bottomOffset } as ViewStyle;
    return <ScrollView {...props} ref={ref} style={[padding, style]} />;
  },
);
