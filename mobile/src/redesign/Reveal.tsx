/**
 * The body of a section that opens and closes (#1214). Opening, it grows from nothing to its own height and fades in
 * over MOTION.reveal on the design system's ease; closing, it shrinks and fades the same way, then is gone. Once open
 * it takes its natural height, so content that arrives later still fits. With reduced motion it simply appears and goes.
 * `style` is the body's own (padding, gap): it is on the measured inner view.
 */
import React, { useEffect, useRef, useState } from "react";
import { Animated, Easing, View, type LayoutChangeEvent, type StyleProp, type ViewStyle } from "react-native";

import { MOTION } from "./tokens";
import { useReduceMotion } from "./useReduceMotion";

const ease = Easing.bezier(...MOTION.ease);

export function Reveal({ open, style, children, testID }: {
  open: boolean; style?: StyleProp<ViewStyle>; children: React.ReactNode; testID?: string;
}) {
  const reduce = useReduceMotion();
  // `closing`: shut but still shrinking, so on screen. `settled`: a run to open finished and nothing has moved since,
  // so the body is unclipped. Both change the moment `open` does, so a reversal mid-run never snaps.
  const [was, setWas] = useState(open);
  const [closing, setClosing] = useState(false);
  const [settled, setSettled] = useState(open);
  const [height, setHeight] = useState(0);
  const [p] = useState(() => new Animated.Value(open ? 1 : 0));
  if (was !== open) { setWas(open); setSettled(false); setClosing(!open); }

  const mounted = useRef(false);
  useEffect(() => {
    if (!mounted.current) { mounted.current = true; return; } // p already sits where `open` says: nothing to run
    if (reduce) { p.setValue(open ? 1 : 0); return; } // drawn from `open` alone: `closing` doesn't matter
    // From wherever p is now, so a reversal turns back. Height can't use the native driver; the body is small, the run short.
    const run = Animated.timing(p, { toValue: open ? 1 : 0, duration: MOTION.reveal, easing: ease, useNativeDriver: false });
    run.start(({ finished }) => { if (!finished) return; if (open) setSettled(true); else setClosing(false); });
    return () => run.stop();
  }, [open, reduce, p]);

  if (reduce) return open ? <View testID={testID}><View style={style}>{children}</View></View> : null;
  if (!open && !closing) return null;
  const onLayout = (e: LayoutChangeEvent) => setHeight(e.nativeEvent.layout.height);
  return (
    <Animated.View testID={testID} style={open && settled ? null : {
      overflow: "hidden", opacity: p, height: p.interpolate({ inputRange: [0, 1], outputRange: [0, height] }),
    }}>
      <View onLayout={onLayout} style={style}>{children}</View>
    </Animated.View>
  );
}
