import FileCheck from "lucide-react-native/icons/file-check";
import Lock from "lucide-react-native/icons/lock";
import React, { useId, useState } from "react";
import { Pressable, StyleSheet, Text, View } from "react-native";
import Svg, { Circle, Defs, LinearGradient, Path, RadialGradient, Rect, Stop } from "react-native-svg";

import { TradeAppMark } from "../components/brand/Wordmark";
import { body, TYPE } from "./fonts";
import { C, CONTROL, radius } from "./tokens";

export function TrustSeal({ compact = false }: { compact?: boolean }) {
  const id = useId().replace(/[^a-z0-9]/gi, "");
  const metal = `medal-metal-${id}`;
  const enamel = `medal-enamel-${id}`;
  const rim = `url(#${metal})`;
  return (
    <View style={compact ? s.smallMedal : s.medal} aria-hidden pointerEvents="none" testID={compact ? "trust-report-seal" : undefined}>
      <Svg width={compact ? 28 : 43} height={compact ? 30 : 46} viewBox="0 0 43 46">
        <Defs>
          <LinearGradient id={metal} x1="12%" y1="0%" x2="88%" y2="100%">
            <Stop offset="0" stopColor="#FFF3CF" />
            <Stop offset="0.3" stopColor="#E5B96F" />
            <Stop offset="0.52" stopColor="#8E612F" />
            <Stop offset="0.72" stopColor="#FCE1A4" />
            <Stop offset="1" stopColor="#A46F32" />
          </LinearGradient>
          <RadialGradient id={enamel} cx="36%" cy="22%" rx="76%" ry="80%">
            <Stop offset="0" stopColor="#3A3B38" />
            <Stop offset="0.66" stopColor="#191B1D" />
            <Stop offset="1" stopColor="#0D0E11" />
          </RadialGradient>
        </Defs>
        <Path d="m13 25-9 18 8-2 3 4 8-17m7-3 9 18-8-2-3 4-8-17" fill={C.ink} stroke={rim} strokeWidth="1.25" />
        <Path d="m15 31-5 10m18-10 5 10" stroke="#8E612F" opacity="0.65" />
        <Circle cx="21.5" cy="20" r="18" fill="#43301C" />
        <Circle cx="21.5" cy="18.5" r="17.5" fill={rim} stroke="#EED4A3" strokeWidth="0.7" />
        <Circle cx="21.5" cy="18.5" r="16.2" fill="none" stroke="#5C3D21" strokeWidth="0.7" strokeDasharray="0.9 1.6" />
        <Circle cx="21.5" cy="18.5" r="15" fill={`url(#${enamel})`} stroke={rim} strokeWidth="1.5" />
        <Path d="M10 14a12.5 12.5 0 0 1 17-7" fill="none" stroke="#FFF3CF" strokeWidth="0.65" opacity="0.45" />
        <Circle cx="10.5" cy="19" r="1" fill={C.reportGold} />
        <Circle cx="32.5" cy="19" r="1" fill={C.reportGold} />
      </Svg>
      <View style={compact ? s.smallMark : s.medalMark}><TradeAppMark size={compact ? 12 : 15} tone="onDark" /></View>
      {!compact && <Text style={s.medalTitle}>TRUST</Text>}
    </View>
  );
}

export function TrustReportButton({ onPress, testID, pending = false, disabled = false, block = false, preview = false, waiting = false, flat = false, simple = flat, certificate = false, locked = false }: {
  onPress: () => void; testID: string; pending?: boolean; disabled?: boolean; block?: boolean; preview?: boolean;
  /** The vehicle history is still arriving (#838): the report can't be opened yet. */
  waiting?: boolean; simple?: boolean;
  /** `simple`, lower and without its glow, for the desktop car pages (#1530). */
  flat?: boolean; certificate?: boolean; locked?: boolean;
}) {
  const [focused, setFocused] = useState(false);
  const face = `report-${useId().replace(/[^a-z0-9]/gi, "")}`;
  return (
    <Pressable accessibilityRole="button" accessibilityLabel={certificate ? (locked ? "Cover Certificate locked" : "Download Cover Certificate PDF") : `${preview ? "Open" : "Download"} Trust Report PDF`}
      accessibilityState={{ disabled: disabled || pending || waiting || locked, busy: pending || waiting }} disabled={disabled || pending || waiting || locked}
      onPress={onPress} onFocus={() => setFocused(true)} onBlur={() => setFocused(false)} testID={testID}
      style={({ pressed, hovered }) => [s.button, block && s.block, hovered && s.hover, pressed && s.pressed,
        flat && s.flat, flat && locked && s.locked, focused && s.focused, (pending || disabled || waiting || (locked && !flat)) && s.disabled]}>
      {flat ? null : <View style={StyleSheet.absoluteFill} pointerEvents="none" aria-hidden>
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
      </View>}
      {simple ? <FileCheck size={flat ? 24 : 34} strokeWidth={flat ? 1.75 : 2} color={C.green} aria-hidden /> :
        <View style={s.mark} aria-hidden><TradeAppMark size={29} tone="onDark" /></View>}
      <View style={s.labels}>
        <Text style={[s.title, flat && s.flatTitle]}>{certificate ? (pending ? "Preparing certificate…" : "Cover Certificate") : pending ? "Preparing PDF…" : waiting ? "Trust Report in progress" : simple ? "Trust Report PDF" : "Trust Report"}</Text>
        <Text style={[s.sub, simple && { fontSize: 14, lineHeight: 19 }, flat && s.flatSub]}>{certificate ? (locked ? "Submit an active cover to unlock" : waiting ? "Vehicle history still arriving" : "Private · Download PDF") : waiting ? "Vehicle history still arriving" : simple ? "Verified by TradeApp" : "PDF · Verified by TradeApp"}</Text>
      </View>
      {!simple ? <TrustSeal /> : flat && locked ? <Lock size={16} color={C.sand} aria-hidden /> : null}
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
  flat: { minHeight: 48, paddingLeft: 11, paddingRight: 14, paddingVertical: 4, borderRadius: 9 },
  // Locked, it stays readable: it says how to unlock it.
  locked: { borderStyle: "dashed", borderColor: CONTROL.edge },
  flatTitle: { fontSize: 14, lineHeight: 17 },
  flatSub: { ...body(500), fontSize: 12, lineHeight: 15 },
  disabled: { opacity: 0.6 },
  mark: { width: 39, height: 39, alignItems: "center", justifyContent: "center", borderRadius: radius.nav,
    backgroundColor: C.void, borderWidth: 1, borderColor: C.mist },
  labels: { flexShrink: 1, flexGrow: 1, minWidth: 0 },
  title: { ...body(700), fontSize: 16, lineHeight: 20, color: C.white },
  sub: { ...TYPE.textXs, fontSize: 11, lineHeight: 15, color: C.sand },
  medal: { width: 43, height: 46, alignItems: "center" },
  smallMedal: { width: 28, height: 30 },
  smallMark: { position: "absolute", top: 6, left: 8 },
  medalMark: { position: "absolute", top: 8, left: 14 },
  medalTitle: { position: "absolute", top: 23, ...body(700), fontSize: 6, lineHeight: 8, letterSpacing: 0.55, color: C.reportGold },
});
