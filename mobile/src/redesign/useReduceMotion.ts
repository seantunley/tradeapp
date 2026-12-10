/** The viewer's "reduce motion" setting: the browser's media query on the web, the system setting on iOS and Android.
 * Every redesign animation (sheet, dialog, switch, toast, gauge needle) checks it and simply jumps to the end. */
import { useEffect, useState } from "react";
import { AccessibilityInfo, Platform } from "react-native";

import { usePrefersReducedMotion } from "@/src/hooks/usePrefersReducedMotion";

export function useReduceMotion(): boolean {
  const onWeb = usePrefersReducedMotion();
  const [onNative, setOnNative] = useState(false);
  useEffect(() => {
    if (Platform.OS === "web") return;
    let live = true;
    AccessibilityInfo.isReduceMotionEnabled()?.then((v) => { if (live) setOnNative(v); }, () => {});
    const sub = AccessibilityInfo.addEventListener("reduceMotionChanged", (v: boolean) => setOnNative(v));
    return () => { live = false; sub?.remove?.(); };
  }, []);
  return Platform.OS === "web" ? onWeb : onNative;
}
