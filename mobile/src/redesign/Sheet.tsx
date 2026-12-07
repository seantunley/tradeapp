/**
 * Dialogs (styles.css `.sheet`, `.veil`; desktop.css "the phone sheet becomes a centred dialog").
 * Phone: a bottom sheet in ink with a 24 top radius, a grab handle and a 60% void veil, at most 88% of the screen,
 * sliding up over 0.35s. Desktop: a centred 600-wide dialog (14 radius, mist stroke) that fades in over 0.2s, its
 * buttons in a row on the right. With reduced motion it simply appears and goes.
 *
 * Focus (web; tested in redesignWebKeys): the title takes the first focus (never a destructive button), Tab and
 * Shift+Tab wrap inside, Esc closes the newest dialog only, and the focus goes back to what opened it. The veil
 * closes it on a click but is never focused. The dialog mounts the app's toast host, so a toast raised while it is open shows above it (Android and iOS
 * draw a modal in its own window).
 */
import React, { useCallback, useEffect, useRef, useState } from "react";
import { Animated, Easing, Modal, Platform, Pressable, ScrollView, StyleSheet, Text, useWindowDimensions, View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";

import { ToastHost } from "@/src/components/feedback/ToastHost";
import { body, heading } from "./fonts";
import { C, MOTION, radius, useDesk } from "./tokens";
import { useReduceMotion } from "./useReduceMotion";

const ease = Easing.bezier(...MOTION.ease);
const native = Platform.OS !== "web";
let nextId = 1;

/** Dialogs open on the web, newest last: only the newest one keeps the focus (a dialog opened from a dialog). */
const openStack: number[] = [];
const isTop = (id: number) => openStack[openStack.length - 1] === id;
const tabbables = (box: HTMLElement) => Array.from(box.querySelectorAll<HTMLElement>("a[href],button,input,select,textarea,[tabindex]"))
  .filter((el) => el.tabIndex >= 0 && !el.hasAttribute("disabled") && el.getAttribute("aria-disabled") !== "true");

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
  const [id] = useState(() => nextId++);
  const titleId = `sheet-title-${id}`;

  // Web focus. The title takes the first focus: a safe place, never a destructive button. Tab and Shift+Tab wrap
  // inside the dialog, focus that wanders out comes back, and on close the focus returns to what opened it.
  const boxEl = useRef<HTMLElement | null>(null);
  const headEl = useRef<HTMLElement | null>(null);
  const returnTo = useRef<HTMLElement | null>(null);
  const attachHead = useCallback((el: unknown) => {
    if (Platform.OS !== "web" || typeof document === "undefined") return;
    if (el) {
      headEl.current = el as HTMLElement;
      if (!openStack.includes(id)) { returnTo.current = document.activeElement as HTMLElement | null; openStack.push(id); }
      headEl.current.focus?.();
    } else if (headEl.current) {
      headEl.current = null;
      openStack.splice(openStack.indexOf(id), 1);
      const back = returnTo.current;
      returnTo.current = null;
      if (back && document.contains(back)) back.focus?.();
    }
  }, [id]);
  const attachBox = useCallback((el: unknown) => { boxEl.current = el as HTMLElement | null; }, []);
  const onKeyDown = (e: { key: string; shiftKey: boolean; target: unknown; preventDefault: () => void }) => {
    const box = boxEl.current, head = headEl.current;
    if (e.key !== "Tab" || !box || !head || !isTop(id) || !box.contains(e.target as Node)) return;
    const items = tabbables(box), at = document.activeElement;
    if (!items.length) { e.preventDefault(); head.focus(); return; }
    const first = items[0], last = items[items.length - 1];
    if (e.shiftKey && (at === first || at === head)) { e.preventDefault(); last.focus(); }
    else if (!e.shiftKey && at === last) { e.preventDefault(); first.focus(); }
  };

  const [shown, setShown] = useState(open);
  if (open && !shown) setShown(true); // opening mounts it at once; closing waits for the animation
  const [p] = useState(() => new Animated.Value(0));
  useEffect(() => {
    Animated.timing(p, { toValue: open ? 1 : 0, duration: reduce ? 0 : desk ? MOTION.state : MOTION.sheet, easing: ease, useNativeDriver: native })
      .start(({ finished }) => { if (finished && !open) setShown(false); });
  }, [open, desk, reduce, p]);
  useEffect(() => {
    if (Platform.OS !== "web" || !shown || typeof document === "undefined") return;
    const keepIn = () => {
      const box = boxEl.current, head = headEl.current;
      if (box && head && isTop(id) && !box.contains(document.activeElement)) head.focus();
    };
    document.addEventListener("focusin", keepIn);
    return () => document.removeEventListener("focusin", keepIn);
  }, [shown, id]);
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
          <View ref={attachBox as never} style={s.inner} {...({ onKeyDown } as object)}>
          {desk ? null : <View style={s.grab} />}
          <ScrollView style={{ flexGrow: 0 }} contentContainerStyle={{ gap: desk ? 12 : 0 }}>
            <Text ref={attachHead as never} nativeID={titleId} role="heading" {...(Platform.OS === "web" ? { tabIndex: -1 } : {})} style={[heading(700), desk ? { fontSize: 24, lineHeight: 28 } : { fontSize: 40, lineHeight: 46 }, { color: C.white }]}>{title}</Text>
            {typeof children === "string" ? <Text style={[body(400), { fontSize: 16, lineHeight: 24, color: C.sand }]}>{children}</Text> : children}
            {actions ? <View style={desk ? s.actionsDesk : s.actionsPhone}>{actions}</View> : null}
          </ScrollView>
          </View>
        </Animated.View>
        {/* After the dialog in the page, under it on screen: so the first focus lands inside the dialog. */}
        <Animated.View style={[StyleSheet.absoluteFill, s.veil, { opacity: p }]}>
          <Pressable style={StyleSheet.absoluteFill} onPress={onClose} tabIndex={-1} accessible={false} testID={testID ? `${testID}-veil` : undefined} />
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
  inner: { flexShrink: 1, minHeight: 0 },
  dialog: { zIndex: 1, backgroundColor: C.ink, borderWidth: 1, borderColor: C.mist, borderRadius: radius.block, paddingVertical: 24, paddingHorizontal: 28 },
  sheet: { zIndex: 1, backgroundColor: C.ink, borderTopLeftRadius: radius.panel, borderTopRightRadius: radius.panel, borderTopWidth: 1, borderTopColor: C.mist, paddingTop: 10, paddingHorizontal: 22 },
  grab: { width: 44, height: 5, borderRadius: 3, backgroundColor: C.mist, alignSelf: "center", marginBottom: 6 },
  actionsDesk: { flexDirection: "row", justifyContent: "flex-end", alignItems: "center", gap: 12, flexWrap: "wrap" },
  actionsPhone: { gap: 12, marginTop: 12 },
});
