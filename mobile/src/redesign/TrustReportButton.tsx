import React, { useId, useState } from "react";
import { Pressable, StyleSheet, Text, View } from "react-native";
import Svg, { Circle, Defs, LinearGradient, Path, Rect, Stop } from "react-native-svg";

import { TradeAppMark } from "../components/brand/Wordmark";
import { body, TYPE } from "./fonts";
import { C, radius } from "./tokens";

function TrustSeal() {
  const metal = `metal-${useId().replace(/[^a-z0-9]/gi, "")}`;
  const rim = `url(#${metal})`;
  return (
    <View style={s.medal} aria-hidden pointerEvents="none">
      <Svg width={43} height={46} viewBox="0 0 43 46">
        <Defs>
          <LinearGradient id={metal} x1="0%" y1="0%" x2="80%" y2="100%">
            <Stop offset="0" stopColor={C.paper} />
            <Stop offset="0.38" stopColor={C.amber} />
            <Stop offset="0.7" stopColor={C.sand} />
            <Stop offset="1" stopColor={C.amber} />
          </LinearGradient>
        </Defs>
        <Path d="M11 25 3 43l8-2 3 4 9-17m9-3 8 18-8-2-3 4-9-17" fill={C.ink} stroke={rim} strokeWidth="1.2" />
        <Circle cx="21.5" cy="18.5" r="17" fill={C.head} stroke={rim} strokeWidth="3" />
        <Circle cx="21.5" cy="18.5" r="18" fill="none" stroke={rim} strokeWidth="1.5" strokeDasharray="1.3 2.2" strokeLinecap="round" />
        <Circle cx="21.5" cy="18.5" r="14.25" fill="none" stroke={C.sand} strokeWidth="0.5" opacity="0.55" />
        <Circle cx="10.5" cy="18" r="1" fill={C.amber} />
        <Circle cx="32.5" cy="18" r="1" fill={C.amber} />
        <Path d="m16 15 4 4 7-8" fill="none" stroke={C.green} strokeWidth="2.8" strokeLinecap="round" strokeLinejoin="round" />
      </Svg>
      <Text style={s.medalTitle}>TRUST</Text>
    </View>
  );
}

export function TrustReportButton({ onPress, testID, pending = false, disabled = false, block = false, preview = false }: {
  onPress: () => void; testID: string; pending?: boolean; disabled?: boolean; block?: boolean; preview?: boolean;
}) {
  const [focused, setFocused] = useState(false);
  const face = `report-${useId().replace(/[^a-z0-9]/gi, "")}`;
  return (
    <Pressable accessibilityRole="button" accessibilityLabel={`${preview ? "Open" : "Download"} Trust Report PDF`}
      accessibilityState={{ disabled: disabled || pending, busy: pending }} disabled={disabled || pending}
      onPress={onPress} onFocus={() => setFocused(true)} onBlur={() => setFocused(false)} testID={testID}
      style={({ pressed, hovered }) => [s.button, block && s.block, hovered && s.hover, pressed && s.pressed,
        focused && s.focused, (pending || disabled) && s.disabled]}>
      <View style={StyleSheet.absoluteFill} pointerEvents="none" aria-hidden>
        <Svg width="100%" height="100%" viewBox="0 0 100 100" preserveAspectRatio="none">
          <Defs>
            <LinearGradient id={face} x1="0%" y1="0%" x2="75%" y2="100%">
              <Stop offset="0" stopColor={C.green} stopOpacity="0.14" />
              <Stop offset="0.65" stopColor={C.void} stopOpacity="0" />
              <Stop offset="1" stopColor={C.void} stopOpacity="0.8" />
            </LinearGradient>
          </Defs>
          <Rect width="100" height="100" fill={`url(#${face})`} />
        </Svg>
      </View>
      <View style={s.mark} aria-hidden><TradeAppMark size={29} tone="onDark" /></View>
      <View style={s.labels}>
        <Text style={s.title}>{pending ? "Preparing PDF…" : "Trust Report"}</Text>
        <Text style={s.sub}>PDF · Verified by TradeApp</Text>
      </View>
      <TrustSeal />
    </Pressable>
  );
}

const s = StyleSheet.create({
  button: { flexDirection: "row", alignItems: "center", gap: 10, flexShrink: 0, minHeight: 58, maxWidth: "100%", overflow: "hidden",
    paddingHorizontal: 10, paddingVertical: 5, borderWidth: 1, borderColor: C.green, borderRadius: radius.block,
    backgroundColor: C.ink, outlineWidth: 0 },
  block: { alignSelf: "stretch" },
  hover: { backgroundColor: C.slate },
  pressed: { backgroundColor: C.mist },
  focused: { outlineColor: C.green, outlineStyle: "solid", outlineWidth: 2, outlineOffset: 2 },
  disabled: { opacity: 0.6 },
  mark: { width: 39, height: 39, alignItems: "center", justifyContent: "center", borderRadius: radius.nav,
    backgroundColor: C.void, borderWidth: 1, borderColor: C.mist },
  labels: { flexShrink: 1, flexGrow: 1, minWidth: 0 },
  title: { ...body(700), fontSize: 16, lineHeight: 20, color: C.white },
  sub: { ...TYPE.textXs, fontSize: 11, lineHeight: 15, color: C.sand },
  medal: { width: 43, height: 46, alignItems: "center" },
  medalTitle: { position: "absolute", top: 22, ...body(700), fontSize: 6, lineHeight: 8, letterSpacing: 0.55, color: C.amber },
});
