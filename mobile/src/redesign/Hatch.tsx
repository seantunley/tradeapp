/** The mockups' hatched photo placeholder: 1px lines at text 13%, every 9px, at 135°. Shown where a photo is missing. */
import React from "react";
import { StyleSheet, View } from "react-native";
import Svg, { Defs, Line, Pattern, Rect } from "react-native-svg";

import { useTokens } from "./tokens";

let n = 0;

export function Hatch() {
  const t = useTokens();
  const id = React.useMemo(() => `hatch${++n}`, []);
  const stroke = t.mode === "dark" ? "rgba(244,244,242,0.13)" : "rgba(12,12,12,0.13)";
  return (
    <View style={StyleSheet.absoluteFill} pointerEvents="none">
      <Svg width="100%" height="100%">
        <Defs>
          <Pattern id={id} patternUnits="userSpaceOnUse" width={12.73} height={12.73} patternTransform="rotate(45)">
            <Line x1={0.5} y1={0} x2={0.5} y2={12.73} stroke={stroke} strokeWidth={1} />
          </Pattern>
        </Defs>
        <Rect x={0} y={0} width="100%" height="100%" fill={`url(#${id})`} />
      </Svg>
    </View>
  );
}
