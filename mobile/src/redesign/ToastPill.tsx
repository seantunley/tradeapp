/**
 * The Car Feed toast (styles.css `.toast`): a white pill dropping from the top centre, 14/600, lifted by the one shadow
 * the design allows. The app-wide ToastHost draws toasts this way while a redesign screen is mounted (useToastPill), so
 * there is still one host: it keeps its iOS overlay window and its pop-up hosts. An error's reason and hint go on a
 * second line.
 */
import React, { useEffect, useState } from "react";
import { Animated, Easing, Platform, Pressable, StyleSheet, Text, useWindowDimensions, View } from "react-native";

import { DURATION_MS, toast, type Toast } from "@/src/components/feedback/toast";
import { body } from "./fonts";
import { C, MOTION, radius } from "./tokens";
import { useReduceMotion } from "./useReduceMotion";

export function ToastPills({ items, top }: { items: Toast[]; top: number }) {
  return (
    <View pointerEvents="box-none" testID="toast-pills"
      style={[s.host, { top }, Platform.OS === "web" ? ({ position: "fixed", zIndex: 2147483000 } as object) : null]}>
      {items.map((t) => <ToastPill key={t.id} item={t} />)}
    </View>
  );
}

function ToastPill({ item }: { item: Toast }) {
  const reduce = useReduceMotion();
  const { width } = useWindowDimensions();
  const [drop] = useState(() => new Animated.Value(0));
  const [held, hold] = useState(false);
  useEffect(() => {
    Animated.timing(drop, { toValue: 1, duration: reduce ? 0 : MOTION.sheet, easing: Easing.bezier(...MOTION.ease), useNativeDriver: Platform.OS !== "web" }).start();
  }, [drop, reduce]);
  useEffect(() => {
    if (held) return;
    const timer = setTimeout(() => toast.dismiss(item.id), DURATION_MS[item.kind]);
    return () => clearTimeout(timer);
  }, [held, item.id, item.kind]);
  const more = [item.detail, item.hint].filter(Boolean).join(" ");
  return (
    <Animated.View style={{ transform: [{ translateY: drop.interpolate({ inputRange: [0, 1], outputRange: [-80, 0] }) }], opacity: drop }}>
      <Pressable testID={`toast-${item.kind}`} onPress={() => toast.dismiss(item.id)} onHoverIn={() => hold(true)} onHoverOut={() => hold(false)}
        accessibilityRole={item.kind === "error" ? "alert" : "text"} accessibilityLiveRegion={item.kind === "error" ? "assertive" : "polite"}
        accessibilityHint="Dismisses the message" style={[s.toast, { maxWidth: width * 0.9 }, more ? { borderRadius: 20 } : null]}>
        <Text style={[body(600), s.text]}>{item.title}</Text>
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
  text: { fontSize: 14, lineHeight: 20, color: C.void, textAlign: "center" },
});
