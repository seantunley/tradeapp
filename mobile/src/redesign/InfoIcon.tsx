/**
 * The ⓘ on a tooltip button (owner, 9 Dec 2026: first "looks low res and horrible", then, after a bold 20 px white disc,
 * "needs to be more subtle"). Now quiet and still sharp: 16 px, a thin ring with no fill, a small dot and a slim stem, in the
 * muted sand of the labels it sits beside; it brightens to white when the tooltip is open or the pointer is on it, so it is
 * findable without pulling the eye from the figures. It is drawn, not a font or a bitmap, so it stays sharp at any size and
 * on any screen density. Its touch target is the button around it (padding and hit slop, 44 px), not the drawing.
 */
import React from "react";
import { Platform } from "react-native";
import Svg, { Circle, Rect } from "react-native-svg";

import { C } from "./tokens";

export const INFO_ICON_SIZE = 16;

/** A drawing screen readers skip. An Svg passes its props straight to the browser, which only knows aria-hidden. */
export const DECORATIVE = Platform.OS === "web" ? { "aria-hidden": true }
  : { accessibilityElementsHidden: true, importantForAccessibility: "no-hide-descendants" as const };

export function InfoIcon({ size = INFO_ICON_SIZE, active = false, color }: { size?: number; active?: boolean; color?: string }) {
  const c = color ?? (active ? C.white : C.sand);
  return (
    <Svg width={size} height={size} viewBox="0 0 24 24" {...DECORATIVE}>
      <Circle cx={12} cy={12} r={9.6} fill="none" stroke={c} strokeWidth={1.7} strokeOpacity={active ? 1 : 0.8} />
      <Circle cx={12} cy={7.7} r={1.3} fill={c} fillOpacity={active ? 1 : 0.85} />
      <Rect x={11} y={10.6} width={2} height={6.8} rx={1} fill={c} fillOpacity={active ? 1 : 0.85} />
    </Svg>
  );
}
