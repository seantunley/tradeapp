import React, { useEffect, useState } from "react";
import { Animated, Easing, Platform, StyleSheet, View, type ActivityIndicatorProps } from "react-native";

import { useReduceMotion } from "@/src/redesign/useReduceMotion";
import { TradeAppMark } from "./Wordmark";

export function TradeAppLoading({
  animating = true, hidesWhenStopped = true, size = "small", style, testID,
  accessibilityLabel = "Loading", accessibilityHint,
}: ActivityIndicatorProps) {
  const reduced = useReduceMotion();
  const [pulse] = useState(() => new Animated.Value(0));
  const visible = animating || !hidesWhenStopped;
  const dimension = size === "small" ? 20 : size === "large" ? 36 : size;

  useEffect(() => {
    if (!animating || reduced) {
      pulse.setValue(0);
      return;
    }
    const animation = Animated.loop(Animated.sequence([
      Animated.timing(pulse, { toValue: 1, duration: 490, easing: Easing.inOut(Easing.quad), useNativeDriver: Platform.OS !== "web", isInteraction: false }),
      Animated.timing(pulse, { toValue: 0, duration: 570, easing: Easing.inOut(Easing.quad), useNativeDriver: Platform.OS !== "web", isInteraction: false }),
    ]));
    animation.start();
    return () => animation.stop();
  }, [animating, reduced, pulse]);

  return (
    <View style={[styles.container, style]} testID={testID} accessibilityRole={visible ? "progressbar" : undefined}
      accessibilityLabel={visible ? accessibilityLabel : undefined} accessibilityHint={accessibilityHint}
      accessibilityState={{ busy: animating }} aria-hidden={!visible}>
      <Animated.View testID="tradeapp-loading-mark" style={{
        width: dimension, height: dimension,
        opacity: visible ? pulse.interpolate({ inputRange: [0, 1], outputRange: [0.67, 1] }) : 0,
        transform: [{ scale: pulse.interpolate({ inputRange: [0, 1], outputRange: [0.91, 1] }) }],
      }}>
        <TradeAppMark size={dimension} />
      </Animated.View>
    </View>
  );
}

const styles = StyleSheet.create({
  container: { alignItems: "center", justifyContent: "center" },
});
