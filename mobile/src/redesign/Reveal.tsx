/**
 * The body of a section that opens and closes (#1214). Opening, it grows from nothing to its own height and fades in
 * over MOTION.reveal on the design system's ease; closing, it shrinks and fades the same way, then is gone. Once open
 * it takes its natural height, so content that arrives later still fits. With reduced motion it simply appears and goes.
 * `style` is the body's own (padding, gap): it is on the measured inner view.
 */
import React, { useEffect, useState } from "react";
import { Animated, Easing, View, type LayoutChangeEvent, type StyleProp, type ViewStyle } from "react-native";

import { MOTION } from "./tokens";
import { useReduceMotion } from "./useReduceMotion";

const ease = Easing.bezier(...MOTION.ease);

export function Reveal({ open, style, children, testID }: {
  open: boolean; style?: StyleProp<ViewStyle>; children: React.ReactNode; testID?: string;
}) {
  const reduce = useReduceMotion();
  const [was, setWas] = useState(open);
  const [shown, setShown] = useState(open);
  const [settled, setSettled] = useState(open); // fully open: natural height, no clipping
  const [height, setHeight] = useState(0);
  const [p] = useState(() => new Animated.Value(open ? 1 : 0));
  if (open !== was) { // a change starts a run: opening mounts the body at once, closing waits for the animation
    setWas(open);
    setSettled(false);
    if (open) setShown(true);
  }

  useEffect(() => {
    if (reduce) { p.setValue(open ? 1 : 0); return; }
    // Height can't use the native driver; the body is small and the run is short.
    const run = Animated.timing(p, { toValue: open ? 1 : 0, duration: MOTION.reveal, easing: ease, useNativeDriver: false });
    run.start(({ finished }) => {
      if (!finished) return;
      if (open) setSettled(true);
      else setShown(false);
    });
    return () => run.stop();
  }, [open, reduce, p]);

  if (reduce) return open ? <View testID={testID}><View style={style}>{children}</View></View> : null;
  if (!shown) return null;
  const onLayout = (e: LayoutChangeEvent) => setHeight(e.nativeEvent.layout.height);
  return (
    <Animated.View testID={testID} style={settled ? null : {
      overflow: "hidden", opacity: p, height: p.interpolate({ inputRange: [0, 1], outputRange: [0, height] }),
    }}>
      <View onLayout={onLayout} style={style}>{children}</View>
    </Animated.View>
  );
}
