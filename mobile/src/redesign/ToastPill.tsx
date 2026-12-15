/**
 * The Car Feed toast (styles.css `.toast`): a white pill dropping from the top centre, 14/600, lifted by the one shadow
 * the design allows. The app-wide ToastHost draws toasts this way while a redesign screen is mounted (useToastPill), so
 * there is still one host: it keeps its iOS overlay window and its pop-up hosts. An error's reason and hint go on a
 * second line. Confirmed no-charge report results use a compact card within that same stack.
 */
import FileSearch from "lucide-react-native/icons/file-search";
import ShieldCheck from "lucide-react-native/icons/shield-check";
import X from "lucide-react-native/icons/x";
import React, { useEffect, useState } from "react";
import { Animated, Easing, Platform, Pressable, StyleSheet, Text, useWindowDimensions, View } from "react-native";

import { DURATION_MS, toast, type Toast } from "@/src/components/feedback/toast";
import { body } from "./fonts";
import { C, HOME, MOTION, radius, vehicleColors as V } from "./tokens";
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
  const [focused, setFocused] = useState(false);
  useEffect(() => {
    Animated.timing(drop, { toValue: 1, duration: reduce ? 0 : MOTION.sheet, easing: Easing.bezier(...MOTION.ease), useNativeDriver: Platform.OS !== "web" }).start();
  }, [drop, reduce]);
  useEffect(() => {
    if (held || focused) return;
    const timer = setTimeout(() => toast.dismiss(item.id), DURATION_MS[item.kind]);
    return () => clearTimeout(timer);
  }, [held, focused, item.id, item.kind]);
  const more = [item.detail, item.hint].filter(Boolean).join(" ");
  return (
    <Animated.View style={{ transform: [{ translateY: drop.interpolate({ inputRange: [0, 1], outputRange: [-80, 0] }) }], opacity: drop }}>
      {item.noCharge ? (
        <View testID="toast-report-result"
          onPointerEnter={e => { if (e.nativeEvent.pointerType === "mouse") hold(true); }}
          onPointerLeave={() => hold(false)} style={[s.result, { width: Math.min(428, width - 28) }]}>
          <View style={s.icon} aria-hidden>
            <FileSearch size={22} color={C.amber} strokeWidth={1.8} />
          </View>
          <View style={s.content} accessible accessibilityLiveRegion="polite"
            accessibilityLabel={`${item.title}. ${item.detail} ${item.hint}.`} role="status">
            <Text style={s.heading}>{item.title}</Text>
            <Text style={s.detail}>{item.detail}</Text>
            <View style={s.badge}>
              <ShieldCheck size={15} color={V.badge.green} strokeWidth={2} />
              <Text style={s.badgeText}>{item.hint}</Text>
            </View>
          </View>
          <Pressable accessibilityRole="button" accessibilityLabel="Dismiss report message" testID="dismiss-report-result"
            onFocus={() => setFocused(true)} onBlur={() => setFocused(false)} onPress={() => toast.dismiss(item.id)}
            style={({ pressed }) => [s.close, pressed && { backgroundColor: C.washGlyph }]}>
            <X size={18} color={HOME.muted} />
          </Pressable>
        </View>
      ) : (
        <Pressable testID={`toast-${item.kind}`} onPress={() => toast.dismiss(item.id)} onHoverIn={() => hold(true)} onHoverOut={() => hold(false)}
          accessibilityRole={item.kind === "error" ? "alert" : "text"} accessibilityLiveRegion={item.kind === "error" ? "assertive" : "polite"}
          accessibilityHint="Dismisses the message" style={[s.toast, { maxWidth: width * 0.9 }, more ? { borderRadius: 20 } : null]}>
          <Text style={[body(600), s.text]}>{item.title}</Text>
          {more ? <Text style={[body(400), s.text]}>{more}</Text> : null}
        </Pressable>
      )}
    </Animated.View>
  );
}

const s = StyleSheet.create({
  host: { position: "absolute", left: 0, right: 0, alignItems: "center", gap: 8 },
  result: {
    flexDirection: "row", alignItems: "flex-start", gap: 12, paddingVertical: 16, paddingLeft: 15, paddingRight: 8,
    backgroundColor: HOME.panel, borderRadius: 16, borderWidth: 1, borderColor: V.border, elevation: 7,
    ...(Platform.OS === "web" ? {
      backgroundImage: "radial-gradient(circle at 0% 0%, #ffb86b14, transparent 42%), " + V.cardGradient,
      boxShadow: "inset 0 1px 0 #ffffff0a, 0 10px 32px #0008",
    } : {}),
  },
  icon: { width: 40, height: 40, borderRadius: 12, alignItems: "center", justifyContent: "center",
    backgroundColor: C.amberTint, borderWidth: 1, borderColor: "#ffb86b42" },
  content: { flex: 1, minWidth: 0, gap: 5 },
  heading: { ...body(700), fontSize: 16, lineHeight: 22, color: C.white },
  detail: { ...body(), fontSize: 14, lineHeight: 20, color: HOME.muted },
  badge: { alignSelf: "flex-start", flexDirection: "row", alignItems: "center", gap: 5, marginTop: 5,
    backgroundColor: C.greenTint, paddingVertical: 4, paddingHorizontal: 9, borderRadius: 8 },
  badgeText: { ...body(600), fontSize: 13, lineHeight: 18, color: V.badge.green, flexShrink: 1 },
  close: { width: 44, height: 44, alignItems: "center", justifyContent: "center", marginTop: -10,
    marginLeft: -8, marginRight: -4, borderRadius: 12 },
  toast: {
    backgroundColor: C.white, borderRadius: radius.pill, paddingVertical: 12, paddingHorizontal: 18, alignItems: "center",
    ...({ boxShadow: "0 8px 24px rgba(0,0,0,.35)" } as object),
  },
  text: { fontSize: 14, lineHeight: 20, color: C.void, textAlign: "center" },
});
