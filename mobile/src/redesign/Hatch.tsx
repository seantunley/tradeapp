/** The mockups' hatched photo placeholder: 1px lines at text 13%, every 9px, at 135°. Shown where a photo is missing. */
import React from "react";
import { StyleSheet, View } from "react-native";
import Svg, { Defs, Line, Pattern, Rect } from "react-native-svg";

import { useTokens } from "./tokens";

let n = 0;

/** `color` and `size` (the pattern's side) override the photo placeholder's lines, e.g. the scan screen's camera area. */
export function Hatch({ color, size = 12.73 }: { color?: string; size?: number } = {}) {
  const t = useTokens();
  const id = React.useMemo(() => `hatch${++n}`, []);
  const stroke = color ?? (t.mode === "dark" ? "rgba(244,244,242,0.13)" : "rgba(12,12,12,0.13)");
  return (
    <View style={StyleSheet.absoluteFill} pointerEvents="none">
      <Svg width="100%" height="100%">
        <Defs>
          <Pattern id={id} patternUnits="userSpaceOnUse" width={size} height={size} patternTransform="rotate(45)">
            <Line x1={0.5} y1={0} x2={0.5} y2={size} stroke={stroke} strokeWidth={1} />
          </Pattern>
        </Defs>
        <Rect x={0} y={0} width="100%" height="100%" fill={`url(#${id})`} />
      </Svg>
    </View>
  );
}
