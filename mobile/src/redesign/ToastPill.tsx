/**
 * The Car Feed toast (styles.css `.toast`): a white pill dropping from the top centre, 14/600, lifted by the one shadow
 * the design allows. The app-wide ToastHost draws toasts this way while a redesign screen is mounted (useToastPill), so
 * there is still one host: it keeps its iOS overlay window and its pop-up hosts. An error's reason and hint go on a
 * second line.
 */
import React, { useEffect, useMemo, useState } from "react";
import { Animated, Easing, PanResponder, Platform, Pressable, StyleSheet, Text, useWindowDimensions, View } from "react-native";

import { DURATION_MS, isToastSwipeUp, toast, type Toast } from "@/src/components/feedback/toast";
import { PhoneMark } from "./PhoneMark";
import { phoneMotion } from "./phoneMotion";
import { body } from "./fonts";
import { C, MOTION, radius, useDesk } from "./tokens";
import { useReduceMotion } from "./useReduceMotion";

export function ToastPills({ items, top }: { items: Toast[]; top: number }) {
  return (
    <View pointerEvents="box-none" testID="toast-pills"
      style={[s.host, { top }, Platform.OS === "web" ? ({ position: "fixed", zIndex: 2147483000 } as object) : null]}>
      {items.map((t) => <ToastPill key={t.id} item={t} />)}
    </View>
  );
}

// Closing the confirmation sheet moves the same toast to the next host.
const played = new WeakSet<Toast>();
// Toasts whose current swipe used more than one finger; a multi-finger swipe never dismisses.
const multiTouch = new Set<number>();

/** One local gesture per toast. No global listeners, server requests or Alerts mutations. */
export function useToastSwipe(id: number) {
  const desk = useDesk();
  const enabled = Platform.OS !== "web" || !desk;
  const [swiping, setSwiping] = useState(false);
  const responder = useMemo(() => {
    return PanResponder.create({
    onMoveShouldSetPanResponderCapture: (_, g) => enabled && isToastSwipeUp(g.dx, g.dy, g.numberActiveTouches, 12),
    onPanResponderGrant: (_, g) => {
      if (g.numberActiveTouches > 1) multiTouch.add(id); else multiTouch.delete(id);
      setSwiping(true);
    },
    onPanResponderMove: (_, g) => { if (g.numberActiveTouches > 1) multiTouch.add(id); },
    onPanResponderRelease: (_, g) => {
      setSwiping(false);
      if (!multiTouch.delete(id) && isToastSwipeUp(g.dx, g.dy, g.numberActiveTouches)) toast.dismiss(id);
    },
    onPanResponderTerminate: () => { multiTouch.delete(id); setSwiping(false); },
    onPanResponderTerminationRequest: () => true,
    });
  }, [enabled, id]);
  return {
    swiping,
    handlers: enabled ? responder.panHandlers : {},
    style: enabled && Platform.OS === "web" ? ({ touchAction: "pan-x pinch-zoom" } as unknown as import("react-native").ViewStyle) : undefined,
  };
}

function ToastPill({ item }: { item: Toast }) {
  const reduce = useReduceMotion();
  const { width } = useWindowDimensions();
  const mark = item.kind === "success" && !reduce && item.mark && phoneMotion() ? item.mark : null;
  const [still] = useState(() => played.has(item));
  const [drop] = useState(() => new Animated.Value(mark ? 1 : 0));
  const [held, hold] = useState(false);
  const swipe = useToastSwipe(item.id);
  useEffect(() => {
    if (mark) {
      played.add(item);
      drop.setValue(1);
      return;
    }
    Animated.timing(drop, { toValue: 1, duration: reduce ? 0 : MOTION.sheet, easing: Easing.bezier(...MOTION.ease), useNativeDriver: Platform.OS !== "web" }).start();
  }, [drop, reduce, mark, item]);
  useEffect(() => {
    if (held || swipe.swiping) return;
    const timer = setTimeout(() => toast.dismiss(item.id), DURATION_MS[item.kind]);
    return () => clearTimeout(timer);
  }, [held, swipe.swiping, item.id, item.kind]);
  const more = [item.detail, item.hint].filter(Boolean).join(" ");
  return (
    <Animated.View {...swipe.handlers} style={[swipe.style, { transform: [{ translateY: drop.interpolate({ inputRange: [0, 1], outputRange: [-80, 0] }) }], opacity: drop }]}>
      <Pressable testID={`toast-${item.kind}`} onPress={() => toast.dismiss(item.id)} onHoverIn={() => hold(true)} onHoverOut={() => hold(false)}
        accessibilityRole={item.kind === "error" ? "alert" : "text"} accessibilityLiveRegion={item.kind === "error" ? "assertive" : "polite"}
        accessibilityHint="Tap or swipe up to dismiss the message" style={[s.toast, { maxWidth: width * 0.9 }, more || mark ? { borderRadius: 20 } : null,
          mark ? s.marked : null, mark === "deal" ? s.deal : null]}>
        {mark ? <PhoneMark kind={mark} size={mark === "deal" ? 54 : 44} still={still} /> : null}
        <Text style={[body(600), s.text, mark ? s.markText : null, mark === "deal" ? s.dealText : null]}>{item.title}</Text>
        {more ? <Text style={[body(400), s.text]}>{more}</Text> : null}
      </Pressable>
    </Animated.View>
  );
}

const s = StyleSheet.create({
  host: { position: "absolute", left: 0, right: 0, alignItems: "center", gap: 8 },
  toast: {
    backgroundColor: C.white, borderRadius: radius.pill, paddingVertical: 12, paddingHorizontal: 18, alignItems: "center",
    ...({ boxShadow: "0 8px 24px rgba(0,0,0,.35)" } as object),
  },
  marked: { flexDirection: "row", gap: 10, paddingVertical: 8, paddingHorizontal: 14 },
  markText: { flexShrink: 1, textAlign: "left" },
  deal: { backgroundColor: "#191e1e", borderColor: "#40474a", borderWidth: 1 },
  dealText: { color: C.green, fontSize: 18, lineHeight: 24 },
  text: { fontSize: 14, lineHeight: 20, color: C.void, textAlign: "center" },
});
