import { useContext, useLayoutEffect, useState } from "react";
import { AccessibilityInfo, Animated, Easing, Modal, Platform, StyleSheet, type ModalProps } from "react-native";

import { ToastHost } from "@/src/components/feedback/ToastHost";
import { SheetFocusContext } from "@/src/redesign/sheetFocusContext";

const NATIVE_DRIVER = Platform.OS !== "web";

/**
 * Every modal in the app: a pop-up that fades in, never a sheet sliding up from the bottom (owner decision,
 * 2 December 2026). Lay it out with `popupBackdrop` and `popupCard` (src/theme/popup.ts).
 *
 * - Depth: as it opens, the pop-up tilts forward from 8° to flat and settles from slightly larger, so it comes
 *   towards the viewer (skipped when the device asks for reduced motion). Full-screen modals just fade.
 * - It carries its own toast host, so messages show above it: an Android modal is a window of its own.
 */
export function PopupModal({ children, visible, transparent, ...props }: ModalProps) {
  const [enter] = useState(() => new Animated.Value(1));
  const yieldFocus = useContext(SheetFocusContext);
  useLayoutEffect(() => {
    if (visible && Platform.OS === "web") return yieldFocus?.();
  }, [visible, yieldFocus]);
  // Before paint, so a re-opened pop-up never shows a flat frame before it tilts in.
  useLayoutEffect(() => {
    if (!visible || !transparent) return;
    let cancelled = false;
    enter.setValue(0);
    AccessibilityInfo.isReduceMotionEnabled().then((reduce) => {
      if (cancelled) return;
      if (reduce) enter.setValue(1);
      else Animated.timing(enter, { toValue: 1, duration: 280, easing: Easing.out(Easing.cubic), useNativeDriver: NATIVE_DRIVER }).start();
    }, () => enter.setValue(1));
    return () => {
      cancelled = true;
    };
  }, [visible, transparent, enter]);
  const depth = {
    transform: [
      { perspective: 1000 },
      { rotateX: enter.interpolate({ inputRange: [0, 1], outputRange: ["8deg", "0deg"] }) },
      // Starts a touch larger, so the tilted top edge still covers the backdrop's corners.
      { scale: enter.interpolate({ inputRange: [0, 1], outputRange: [1.05, 1] }) },
    ],
  };
  return (
    <Modal {...props} visible={visible} transparent={transparent} animationType="fade">
      {transparent ? <Animated.View style={[styles.fill, depth]}>{children}</Animated.View> : children}
      <ToastHost />
    </Modal>
  );
}

const styles = StyleSheet.create({ fill: { flex: 1 } });
