/**
 * The ⓘ on a tooltip button (owner, 9 Dec 2026: the old one "looks low res and horrible"). The old one was NavIcon's thin
 * 1.75-unit outline at 16 px, about 1.2 px of line in muted sand: faint and ragged on an ordinary screen. This one is
 * larger (20 px), a solid disc with a bold ring, a round dot and a rounded stem filled in, so there is no hairline to blur,
 * in white; it brightens when the tooltip is open or the pointer is on it. It is drawn, not a font or a bitmap, so it
 * stays sharp at any size and on any screen density.
 */
import React from "react";
import Svg, { Circle, Rect } from "react-native-svg";

import { C } from "./tokens";

export function InfoIcon({ size = 20, active = false, color = C.white }: { size?: number; active?: boolean; color?: string }) {
  return (
    <Svg width={size} height={size} viewBox="0 0 24 24" accessibilityElementsHidden importantForAccessibility="no-hide-descendants">
      <Circle cx={12} cy={12} r={10.2} fill={color} fillOpacity={active ? 0.26 : 0.12} stroke={color} strokeWidth={2.2} strokeOpacity={active ? 1 : 0.85} />
      <Circle cx={12} cy={7.4} r={1.65} fill={color} fillOpacity={active ? 1 : 0.92} />
      <Rect x={10.7} y={10.4} width={2.6} height={7.6} rx={1.3} fill={color} fillOpacity={active ? 1 : 0.92} />
    </Svg>
  );
}
