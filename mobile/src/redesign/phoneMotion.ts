import { Platform } from "react-native";
import { LAYOUT } from "./tokens";

// Phone browser and phone standalone mode share a UA. A narrow window, a touchscreen
// laptop or standalone display mode alone must never opt a desktop into these effects.
let media: MediaQueryList | undefined;
export function phoneMotion(): boolean {
  if (Platform.OS !== "web" || typeof window === "undefined" || !window.matchMedia ||
      !/iPhone|iPod|Android.+Mobile/i.test(window.navigator.userAgent)) return false;
  media ??= window.matchMedia(`(max-width: ${LAYOUT.deskFrom - 1}px) and (pointer: coarse) and (prefers-reduced-motion: no-preference)`);
  return media.matches && typeof window.Element?.prototype.animate === "function";
}

// No frame callbacks, timers or retained fill styles. Listen for setting changes only
// during the short animation. Missing browser support must never block the action.
export function move(target: unknown, duration: number, ...poses: string[]) {
  if (!phoneMotion() || !(target instanceof window.Element)) return;
  try {
    const animation = target.animate([...poses, "none"].map(transform => ({ transform })), {
      duration, easing: "cubic-bezier(.22,.76,.25,1)",
    });
    const cancel = () => animation.cancel();
    const release = () => media?.removeEventListener?.("change", cancel);
    animation.onfinish = animation.oncancel = release;
    media?.addEventListener?.("change", cancel);
  } catch { /* silent-ok: some older web views reject perspective on SVG; the screen just doesn't move */ }
}

export function tabPress(target: unknown) {
  move(target, 120, "none", "translateY(1px) scale(.96)");
}

export function bookmarkPress(target: unknown) {
  move(target, 160, "none", "perspective(120px) rotateX(36deg) scale(.92)");
}

export function liftPanel(node: SVGPathElement | null) {
  if (node) move(node, 150, "none", "translateY(-4px)");
}
