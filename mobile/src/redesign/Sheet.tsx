/**
 * Dialogs and toasts (styles.css `.sheet`, `.veil`, `.toast`; desktop.css "the phone sheet becomes a centred dialog").
 * Phone: a bottom sheet in ink with a 24 top radius, a grab handle and a 60% void veil, at most 88% of the screen,
 * sliding up over 0.35s. Desktop: a centred 600-wide dialog (14 radius, mist stroke) that fades in over 0.2s, its
 * buttons in a row on the right. The web Modal keeps the focus inside and closes on Esc.
 */
import React, { useEffect, useState } from "react";
import { AccessibilityInfo, Animated, Easing, Modal, Platform, Pressable, ScrollView, StyleSheet, Text, useWindowDimensions, View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";

import { DURATION_MS, subscribeToasts, toast, type Toast } from "@/src/components/feedback/toast";
import { useIsTopHost } from "@/src/components/feedback/ToastHost";
import { body, heading } from "./fonts";
import { C, MOTION, radius, useDesk } from "./tokens";

const ease = Easing.bezier(...MOTION.ease);
const native = Platform.OS !== "web";

type SheetProps = {
  open: boolean;
  onClose: () => void;
  title: string;
  children?: React.ReactNode;
  /** Buttons: stacked full width on the phone; on desktop a row on the right (put the ghost button first). */
  actions?: React.ReactNode;
  /** Desktop width (`min(600, window - 48)` by default; the listings dialog is 920). */
  width?: number;
  testID?: string;
};

export function Sheet({ open, onClose, title, children, actions, width = 600, testID }: SheetProps) {
  const desk = useDesk();
  const win = useWindowDimensions();
  const insets = useSafeAreaInsets();
  const [shown, setShown] = useState(open);
  if (open && !shown) setShown(true); // opening mounts it at once; closing waits for the animation
  const [p] = useState(() => new Animated.Value(0));
  useEffect(() => {
    Animated.timing(p, { toValue: open ? 1 : 0, duration: desk ? MOTION.state : MOTION.sheet, easing: ease, useNativeDriver: native })
      .start(({ finished }) => { if (finished && !open) setShown(false); });
  }, [open, desk, p]);
  if (!shown) return null;

  const box = desk
    ? [s.dialog, { width: Math.min(width, win.width - 48), maxHeight: win.height * 0.85, opacity: p,
      transform: [{ translateY: p.interpolate({ inputRange: [0, 1], outputRange: [win.height * 0.03, 0] }) }] }]
    : [s.sheet, { maxHeight: win.height * 0.88, paddingBottom: 24 + insets.bottom,
      transform: [{ translateY: p.interpolate({ inputRange: [0, 1], outputRange: [win.height, 0] }) }] }];
  return (
    <Modal transparent visible onRequestClose={onClose} animationType="none" statusBarTranslucent>
      <View style={[StyleSheet.absoluteFill, desk ? s.center : s.bottom]}>
        <Animated.View style={[StyleSheet.absoluteFill, { backgroundColor: C.veil, opacity: p }]}>
          <Pressable style={StyleSheet.absoluteFill} onPress={onClose} accessibilityLabel="Close" />
        </Animated.View>
        <Animated.View style={box} accessibilityViewIsModal accessibilityRole={"dialog" as never} accessibilityLabel={title} testID={testID}>
          {desk ? null : <View style={s.grab} />}
          <ScrollView style={{ flexGrow: 0 }} contentContainerStyle={{ gap: desk ? 12 : 0 }}>
            <Text accessibilityRole="header" style={[heading(700), desk ? { fontSize: 24, lineHeight: 28 } : { fontSize: 40, lineHeight: 46 }, { color: C.white }]}>{title}</Text>
            {typeof children === "string" ? <Text style={[body(400), { fontSize: 16, lineHeight: 24, color: C.sand }]}>{children}</Text> : children}
            {actions ? <View style={desk ? s.actionsDesk : s.actionsPhone}>{actions}</View> : null}
          </ScrollView>
        </Animated.View>
      </View>
    </Modal>
  );
}

/**
 * The redesign's toasts: a white pill dropping from the top centre, 14/600 (`.toast`). Mounted by the dealer layout
 * and the signed-out pages; while mounted it takes over from the app-wide ToastHost (only the newest host shows).
 * The messages are the same `toast.*` calls; an error's reason and hint go on a second line.
 */
export function Toasts() {
  const [items, setItems] = useState<Toast[]>([]);
  const top = useIsTopHost();
  const insets = useSafeAreaInsets();
  useEffect(() => subscribeToasts(setItems), []);
  if (!top || !items.length) return null;
  return (
    <View pointerEvents="box-none" style={[s.toasts, { top: 18 + insets.top }, Platform.OS === "web" ? ({ position: "fixed", zIndex: 2147483000 } as object) : null]}>
      {items.map((t) => <ToastPill key={t.id} item={t} />)}
    </View>
  );
}

function ToastPill({ item }: { item: Toast }) {
  const { width } = useWindowDimensions();
  const [drop] = useState(() => new Animated.Value(0));
  const [held, hold] = useState(false);
  useEffect(() => {
    AccessibilityInfo.isReduceMotionEnabled().then(
      (reduce) => reduce ? drop.setValue(1) : Animated.timing(drop, { toValue: 1, duration: MOTION.sheet, easing: ease, useNativeDriver: native }).start(),
      () => drop.setValue(1),
    );
  }, [drop]);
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
        <Text style={[body(600), s.toastText]}>{item.title}</Text>
        {more ? <Text style={[body(400), s.toastText]}>{more}</Text> : null}
      </Pressable>
    </Animated.View>
  );
}

const s = StyleSheet.create({
  center: { alignItems: "center", justifyContent: "center" },
  bottom: { justifyContent: "flex-end" },
  dialog: { backgroundColor: C.ink, borderWidth: 1, borderColor: C.mist, borderRadius: radius.block, paddingVertical: 24, paddingHorizontal: 28 },
  sheet: { backgroundColor: C.ink, borderTopLeftRadius: radius.panel, borderTopRightRadius: radius.panel, borderTopWidth: 1, borderTopColor: C.mist, paddingTop: 10, paddingHorizontal: 22 },
  grab: { width: 44, height: 5, borderRadius: 3, backgroundColor: C.mist, alignSelf: "center", marginBottom: 6 },
  actionsDesk: { flexDirection: "row", justifyContent: "flex-end", alignItems: "center", gap: 12, flexWrap: "wrap" },
  actionsPhone: { gap: 12, marginTop: 12 },
  toasts: { position: "absolute", left: 0, right: 0, alignItems: "center", gap: 8 },
  toast: {
    backgroundColor: C.white, borderRadius: radius.pill, paddingVertical: 12, paddingHorizontal: 18, alignItems: "center",
    ...({ boxShadow: "0 8px 24px rgba(0,0,0,.35)" } as object),
  },
  toastText: { fontSize: 14, lineHeight: 20, color: C.void, textAlign: "center" },
});
