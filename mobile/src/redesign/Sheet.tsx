/**
 * Dialogs (styles.css `.sheet`, `.veil`; desktop.css "the phone sheet becomes a centred dialog").
 * Phone: a bottom sheet in ink with a 24 top radius, a grab handle and a 60% void veil, at most 88% of the screen,
 * sliding up over 0.35s. Desktop: a centred 600-wide dialog (14 radius, mist stroke) that fades in over 0.2s, its
 * buttons in a row on the right. With reduced motion it simply appears and goes.
 *
 * One focus lifecycle on the web (tested in redesignWebKeys, and in a real browser by docs/design/reskin-476/
 * check_keys.py): the dialog draws in its own layer (Layer.web: a portal, not react-native-web's Modal, whose own
 * focus trap and restore fought this one). The title takes the first focus (never a destructive button); Tab and
 * Shift+Tab wrap over the visible controls inside; focus that wanders out comes back; Esc closes the newest dialog
 * only; on close the focus goes back to what opened it. The veil closes it on a click but is never focused.
 * The title and a Close mark are pinned at the top and the buttons at the bottom; only the content between them scrolls, so a
 * long dialog (the listings) never hides its Close. On iOS and Android the layer is a Modal (its own window; the back button closes it). The dialog and the app's
 * toast host sit together inside the modal part, so a toast raised while it is open shows above it and is read out;
 * the veil is outside it, hidden from screen readers.
 */
import React, { useCallback, useEffect, useRef, useState } from "react";
import { Animated, Easing, Platform, Pressable, StyleSheet, Text, useWindowDimensions, View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";

import { ToastHost } from "@/src/components/feedback/ToastHost";
import { body, heading } from "./fonts";
import { Layer } from "./Layer";
import { NavIcon, type IconName } from "./NavIcon";
import { lookAgain, Scroller } from "./ScrollRegion";
import { SheetFocusContext } from "./sheetFocusContext";
import { C, MOTION, radius, useDesk } from "./tokens";
import { useReduceMotion } from "./useReduceMotion";

const ease = Easing.bezier(...MOTION.ease);
const native = Platform.OS !== "web";
const web = (o: object) => (Platform.OS === "web" ? o : {});
let nextId = 1;

/** Dialogs open on the web, newest last: only the newest one holds the focus and answers Esc. */
const openStack: number[] = [];
const isTop = (id: number) => openStack[openStack.length - 1] === id;

/** The controls Tab can reach inside a dialog: enabled, a Tab stop, and not hidden. */
export function tabbables(box: HTMLElement): HTMLElement[] {
  return Array.from(box.querySelectorAll<HTMLElement>("a[href],button,input,select,textarea,[tabindex]")).filter((el) => {
    if (el.tabIndex < 0 || el.hasAttribute("disabled") || el.getAttribute("aria-disabled") === "true") return false;
    if (el.closest("[hidden],[inert],[aria-hidden='true']")) return false;
    const st = typeof getComputedStyle === "function" ? getComputedStyle(el) : null;
    return !st || (st.display !== "none" && st.visibility !== "hidden");
  });
}

type SheetProps = {
  open: boolean;
  onClose: () => void;
  title: string;
  titleDetail?: string;
  /** Optional desktop view selector, pinned below the title as the form scrolls. */
  headerControl?: React.ReactNode;
  /** Phone web detail supplies its own header and scroll view, but shares the stack with its nested dialogs. */
  fullScreen?: boolean;
  /** A full-screen child can keep the list visible while it verifies a selection. */
  transparent?: boolean;
  children?: React.ReactNode;
  /** Buttons: stacked full width on the phone (pass `block`), a row on the right on desktop, in the order given. */
  actions?: React.ReactNode;
  /** Desktop width (`min(600, window - 48)` by default; the listings dialog is 920). */
  width?: number;
  accent?: string;
  icon?: IconName;
  testID?: string;
};

export function Sheet({ open, onClose, title, titleDetail, headerControl, fullScreen, transparent, children, actions, width = 600, accent = C.fog, icon, testID }: SheetProps) {
  const desk = useDesk();
  const reduce = useReduceMotion();
  const win = useWindowDimensions();
  const insets = useSafeAreaInsets();
  const [id] = useState(() => nextId++);
  const titleId = `sheet-title-${id}`;

  // Web focus. The title's arrival opens the lifecycle (remember the opener, take the focus); its removal ends it
  // (give the focus back). Nothing else moves the focus.
  const boxEl = useRef<HTMLElement | null>(null);
  const headEl = useRef<HTMLElement | null>(null);
  const returnTo = useRef<HTMLElement | null>(null);
  const popups = useRef(0);
  const yieldFocus = useCallback(() => {
    popups.current += 1;
    return () => { popups.current -= 1; };
  }, []);
  const closeRef = useRef(onClose);
  useEffect(() => { closeRef.current = onClose; });
  const attachHead = useCallback((el: unknown) => {
    if (Platform.OS !== "web" || typeof document === "undefined") return;
    if (el) {
      headEl.current = el as HTMLElement;
      if (!openStack.includes(id)) { returnTo.current = document.activeElement as HTMLElement | null; openStack.push(id); }
      headEl.current.focus?.();
    } else if (headEl.current) {
      headEl.current = null;
      const at = openStack.indexOf(id);
      if (at >= 0) openStack.splice(at, 1);
      const back = returnTo.current;
      returnTo.current = null;
      if (back && document.contains(back)) back.focus?.();
    }
  }, [id]);
  const attachBox = useCallback((el: unknown) => { boxEl.current = el as HTMLElement | null; }, []);
  const onKeyDown = (e: { key: string; shiftKey: boolean; target: unknown; preventDefault: () => void }) => {
    const box = boxEl.current, head = headEl.current;
    if (e.key !== "Tab" || !box || !head || popups.current || !isTop(id) || !box.contains(e.target as Node)) return;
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
      .start(({ finished }) => {
        if (finished && !open) setShown(false);
        if (finished && open && native) requestAnimationFrame(lookAgain); // its rows were measured below the screen, on their way up
      });
  }, [open, desk, reduce, p]);
  useEffect(() => {
    if (Platform.OS !== "web" || !shown || typeof document === "undefined") return;
    const keepIn = () => {
      const box = boxEl.current, head = headEl.current;
      if (box && head && !popups.current && isTop(id) && !box.contains(document.activeElement)) head.focus();
    };
    const esc = (e: KeyboardEvent) => {
      if (e.key !== "Escape" || e.defaultPrevented || popups.current || !isTop(id)) return;
      e.preventDefault();
      closeRef.current();
    };
    document.addEventListener("focusin", keepIn);
    document.addEventListener("keydown", esc);
    return () => { document.removeEventListener("focusin", keepIn); document.removeEventListener("keydown", esc); };
  }, [shown, id]);
  if (!shown) return null;

  if (fullScreen) {
    return (
      <Layer onRequestClose={onClose}>
        <View ref={attachBox as never} style={[StyleSheet.absoluteFill, !transparent && { backgroundColor: C.void }]} role="dialog" accessibilityLabel={title}
          testID={testID} {...web({ "aria-modal": true })} {...(Platform.OS === "web" ? { onKeyDown, dataSet: { sheetFocusScope: "true" } } : {})}>
          <View ref={attachHead as never} style={{ flex: 1 }} {...web({ tabIndex: -1 })}>
            <SheetFocusContext.Provider value={yieldFocus}>{children}</SheetFocusContext.Provider>
          </View>
          <ToastHost />
        </View>
      </Layer>
    );
  }

  const box = desk
    ? [s.dialog, web({ boxShadow: `0 26px 70px #000b, inset 0 1px 0 ${accent}55` }), { width: Math.min(width, win.width - 48), maxHeight: win.height * 0.85, opacity: p,
      transform: [{ translateY: p.interpolate({ inputRange: [0, 1], outputRange: [win.height * 0.03, 0] }) }] }]
    : [s.sheet, { maxHeight: win.height * 0.88, paddingBottom: 24 + insets.bottom,
      transform: [{ translateY: p.interpolate({ inputRange: [0, 1], outputRange: [win.height, 0] }) }] }];
  return (
    <Layer onRequestClose={onClose}>
      <View style={StyleSheet.absoluteFill} testID={testID ? `${testID}-layer` : undefined}>
        {/* The veil: under the dialog, outside its modal part, so screen readers and Tab never reach it. */}
        <Animated.View style={[StyleSheet.absoluteFill, web({ backdropFilter: "blur(4px)" }), { backgroundColor: C.veil, opacity: p }]}>
          <Pressable style={StyleSheet.absoluteFill} onPress={onClose} accessible={false} testID={testID ? `${testID}-veil` : undefined} {...web({ tabIndex: -1 })} />
        </Animated.View>
        <View style={[StyleSheet.absoluteFill, desk ? s.center : s.bottom, { pointerEvents: "box-none" }]} accessibilityViewIsModal>
          <Animated.View style={box} role="dialog" accessibilityLabel={title} testID={testID} {...web({ "aria-modal": true, "aria-labelledby": titleId })}>
            <View ref={attachBox as never} style={s.inner} {...(Platform.OS === "web" ? { onKeyDown, dataSet: { sheetFocusScope: "true" } } : {})}>
              {desk ? null : <View style={s.grab} />}
              {/* The title and a Close mark stay in view; only the content scrolls; the buttons are pinned below it (owner,
                  9 Dec 2026: a long dialog hid its Close at the very end of the scroll). */}
              <View style={[s.head, { borderBottomColor: `${accent}48` }]}>
                {icon ? <View accessibilityElementsHidden aria-hidden style={[s.headIcon, { backgroundColor: `${accent}22`, borderColor: `${accent}58` }]}>
                  <NavIcon name={icon} size={21} color={accent} />
                </View> : null}
                <Text ref={attachHead as never} nativeID={titleId} role="heading" {...web({ tabIndex: -1 })}
                  style={[heading(700), desk ? s.titleDesk : s.titlePhone, s.title]}>{title}{titleDetail ? (
                    <Text style={[body(400), { fontSize: 15, textTransform: "none", color: C.paper }]}>   {titleDetail}</Text>
                  ) : null}</Text>
                <Pressable accessibilityRole="button" accessibilityLabel={`Close ${title}`} onPress={onClose}
                  style={({ hovered }) => [s.x, hovered && s.xHover]}
                  testID={testID ? `${testID}-x` : undefined}>
                  <NavIcon name="x" size={20} color={C.sand} />
                </Pressable>
              </View>
              {headerControl}
              {/* Move the overlay scrollbar into the phone gutter without narrowing the content. */}
              <Scroller style={[s.scroll, !desk && s.phoneScroll]}
                contentContainerStyle={desk ? s.dialogContent : s.phoneContent}>
                <SheetFocusContext.Provider value={yieldFocus}>
                  {typeof children === "string" ? <Text style={[body(400), { fontSize: 16, lineHeight: 24, color: C.sand }]}>{children}</Text> : children}
                </SheetFocusContext.Provider>
              </Scroller>
              {actions ? <View style={[desk ? s.actionsDesk : s.actionsPhone, s.foot]} testID={testID ? `${testID}-actions` : undefined}>{actions}</View> : null}
            </View>
          </Animated.View>
          <ToastHost />
        </View>
      </View>
    </Layer>
  );
}

const indicatorRoom = 12;
const s = StyleSheet.create({
  scroll: { flexGrow: 0, flexShrink: 1 },
  phoneScroll: { marginRight: -indicatorRoom },
  phoneContent: { paddingTop: 8, paddingRight: indicatorRoom, paddingBottom: 12 },
  dialogContent: { gap: 12, paddingTop: 12 },
  center: { alignItems: "center", justifyContent: "center" },
  bottom: { justifyContent: "flex-end" },
  inner: { flexShrink: 1, minHeight: 0 },
  dialog: { backgroundColor: C.ink, borderWidth: 1, borderColor: C.fog, borderRadius: radius.panel, paddingVertical: 20, paddingHorizontal: 24 },
  sheet: { backgroundColor: C.ink, borderTopLeftRadius: radius.panel, borderTopRightRadius: radius.panel, borderTopWidth: 1, borderTopColor: C.mist, paddingTop: 10, paddingHorizontal: 22 },
  grab: { width: 44, height: 5, borderRadius: 3, backgroundColor: C.mist, alignSelf: "center", marginBottom: 6 },
  head: { flexDirection: "row", alignItems: "center", gap: 10, borderBottomWidth: 1, paddingBottom: 12 },
  headIcon: { width: 36, height: 36, borderRadius: radius.nav, borderWidth: 1, alignItems: "center", justifyContent: "center" },
  title: { color: C.white, flex: 1, minWidth: 0 },
  titleDesk: { fontSize: 25, lineHeight: 30 },
  titlePhone: { fontSize: 30, lineHeight: 34 },
  x: { width: 44, height: 44, borderRadius: radius.nav, alignItems: "center", justifyContent: "center", borderWidth: 1, borderColor: C.mist, backgroundColor: C.slate },
  xHover: { borderColor: C.fog, backgroundColor: C.washGlyph },
  foot: { marginTop: 14, paddingTop: 14, borderTopWidth: 1, borderTopColor: C.mist },
  actionsDesk: { flexDirection: "row", justifyContent: "flex-end", alignItems: "center", gap: 12, flexWrap: "wrap" },
  actionsPhone: { gap: 12 },
});
