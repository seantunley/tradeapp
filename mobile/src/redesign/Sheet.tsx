/**
 * Dialogs (styles.css `.sheet`, `.veil`; desktop.css "the phone sheet becomes a centred dialog").
 * Phone: a bottom sheet in ink with a 24 top radius, a grab handle and a 60% void veil, at most 88% of the screen,
 * sliding up over 0.35s. Desktop: a centred 600-wide dialog (14 radius, mist stroke) that fades in over 0.2s, its
 * buttons in a row on the right. With reduced motion it simply appears and goes.
 *
 * Focus (web, from the Modal; tested in redesignSheetFocus): the first field or button inside takes the focus, Tab
 * stays inside, Esc closes, and the focus goes back to what opened it. The veil closes it on a click but is not a Tab
 * stop. The dialog mounts the app's toast host, so a toast raised while it is open shows above it (Android and iOS
 * draw a modal in its own window).
 */
import React, { useEffect, useState } from "react";
import { Animated, Easing, Modal, Platform, Pressable, ScrollView, StyleSheet, Text, useWindowDimensions, View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";

import { ToastHost } from "@/src/components/feedback/ToastHost";
import { body, heading } from "./fonts";
import { C, MOTION, radius, useDesk } from "./tokens";
import { useReduceMotion } from "./useReduceMotion";

const ease = Easing.bezier(...MOTION.ease);
const native = Platform.OS !== "web";
let nextId = 1;

type SheetProps = {
  open: boolean;
  onClose: () => void;
  title: string;
  children?: React.ReactNode;
  /** Buttons: stacked full width on the phone (pass `block`), a row on the right on desktop, in the order given. */
  actions?: React.ReactNode;
  /** Desktop width (`min(600, window - 48)` by default; the listings dialog is 920). */
  width?: number;
  testID?: string;
};

export function Sheet({ open, onClose, title, children, actions, width = 600, testID }: SheetProps) {
  const desk = useDesk();
  const reduce = useReduceMotion();
  const win = useWindowDimensions();
  const insets = useSafeAreaInsets();
  const [titleId] = useState(() => `sheet-title-${nextId++}`);
  const [shown, setShown] = useState(open);
  if (open && !shown) setShown(true); // opening mounts it at once; closing waits for the animation
  const [p] = useState(() => new Animated.Value(0));
  useEffect(() => {
    Animated.timing(p, { toValue: open ? 1 : 0, duration: reduce ? 0 : desk ? MOTION.state : MOTION.sheet, easing: ease, useNativeDriver: native })
      .start(({ finished }) => { if (finished && !open) setShown(false); });
  }, [open, desk, reduce, p]);
  if (!shown) return null;

  const box = desk
    ? [s.dialog, { width: Math.min(width, win.width - 48), maxHeight: win.height * 0.85, opacity: p,
      transform: [{ translateY: p.interpolate({ inputRange: [0, 1], outputRange: [win.height * 0.03, 0] }) }] }]
    : [s.sheet, { maxHeight: win.height * 0.88, paddingBottom: 24 + insets.bottom,
      transform: [{ translateY: p.interpolate({ inputRange: [0, 1], outputRange: [win.height, 0] }) }] }];
  return (
    <Modal transparent visible onRequestClose={onClose} animationType="none" statusBarTranslucent>
      <View style={[StyleSheet.absoluteFill, desk ? s.center : s.bottom]} testID={testID ? `${testID}-layer` : undefined}>
        <Animated.View style={box} role="dialog" accessibilityViewIsModal accessibilityLabel={title} testID={testID}
          {...(Platform.OS === "web" ? { "aria-modal": true, "aria-labelledby": titleId } : {})}>
          {desk ? null : <View style={s.grab} />}
          <ScrollView style={{ flexGrow: 0 }} contentContainerStyle={{ gap: desk ? 12 : 0 }}>
            <Text nativeID={titleId} role="heading" style={[heading(700), desk ? { fontSize: 24, lineHeight: 28 } : { fontSize: 40, lineHeight: 46 }, { color: C.white }]}>{title}</Text>
            {typeof children === "string" ? <Text style={[body(400), { fontSize: 16, lineHeight: 24, color: C.sand }]}>{children}</Text> : children}
            {actions ? <View style={desk ? s.actionsDesk : s.actionsPhone}>{actions}</View> : null}
          </ScrollView>
        </Animated.View>
        {/* After the dialog in the page, under it on screen: so the first focus lands inside the dialog. */}
        <Animated.View style={[StyleSheet.absoluteFill, s.veil, { opacity: p }]}>
          <Pressable style={StyleSheet.absoluteFill} onPress={onClose} focusable={false} accessible={false} testID={testID ? `${testID}-veil` : undefined} />
        </Animated.View>
        <ToastHost />
      </View>
    </Modal>
  );
}

const s = StyleSheet.create({
  center: { alignItems: "center", justifyContent: "center" },
  bottom: { justifyContent: "flex-end" },
  veil: { backgroundColor: C.veil, zIndex: 0 },
  dialog: { zIndex: 1, backgroundColor: C.ink, borderWidth: 1, borderColor: C.mist, borderRadius: radius.block, paddingVertical: 24, paddingHorizontal: 28 },
  sheet: { zIndex: 1, backgroundColor: C.ink, borderTopLeftRadius: radius.panel, borderTopRightRadius: radius.panel, borderTopWidth: 1, borderTopColor: C.mist, paddingTop: 10, paddingHorizontal: 22 },
  grab: { width: 44, height: 5, borderRadius: 3, backgroundColor: C.mist, alignSelf: "center", marginBottom: 6 },
  actionsDesk: { flexDirection: "row", justifyContent: "flex-end", alignItems: "center", gap: 12, flexWrap: "wrap" },
  actionsPhone: { gap: 12, marginTop: 12 },
});
