import React from "react";
import { Image, Pressable, StyleSheet, Text, View, useWindowDimensions } from "react-native";
import { LinearGradient } from "expo-linear-gradient";
import User from "lucide-react-native/icons/user";
import Building from "lucide-react-native/icons/building-2";
import Store from "lucide-react-native/icons/store";
import File from "lucide-react-native/icons/file-text";
import Sliders from "lucide-react-native/icons/sliders-horizontal";
import Check from "lucide-react-native/icons/check";
import CloudCheck from "lucide-react-native/icons/cloud-check";
import ArrowRight from "lucide-react-native/icons/arrow-right";
import { Logo } from "../TopBar";
import { body, heading, TYPE } from "../fonts";
import { C } from "../tokens";
import { STEPS } from "./model";

export const mint = "#79F3C4";
const icons = [User, Building, Store, File, Sliders, Check];
const labels = ["Your details", "Business", "Operations", "Documents", "Preferences", "Review"];
const photo = require("@/assets/images/stock/onboarding-showroom.jpg");

export function ApplicationBar({ wide, signIn, disabled }: { wide: boolean; signIn: () => void; disabled: boolean }) {
  return <View style={[s.bar, { paddingHorizontal: wide ? "5%" : 16, minHeight: wide ? 68 : 58 }]}>
    <Logo height={wide ? 26 : 22} />
    <View style={s.row}>
      {wide && <Text style={s.copy}>Already have an account?</Text>}
      <Pressable disabled={disabled} accessibilityRole="link" onPress={signIn} style={s.signIn}>
        <Text style={[TYPE.textSm, body(600), { color: C.white }]}>Sign in</Text>
      </Pressable>
    </View>
  </View>;
}

export function Showroom({ wide, step }: { wide: boolean; step: number }) {
  const { width, height } = useWindowDimensions();
  const compact = width < 1170 || height < 790;
  if (!wide) return <View style={{ height: Math.min(184, height * 0.19, width * 0.43), overflow: "hidden", justifyContent: "center" }}>
    <Image source={photo} accessible={false} style={{ position: "absolute", width: "82%", aspectRatio: 1, right: 0, top: "-22%" }} />
    <LinearGradient colors={["#0c0f11", "#0c0f11eb", "#0c0f1100"]} locations={[0, 0.22, 0.66]}
      start={{ x: 0, y: 0 }} end={{ x: 1, y: 0 }} style={StyleSheet.absoluteFill} />
    <Text style={[s.headline, { paddingLeft: 17, fontSize: width < 360 ? 20 : 24, lineHeight: 29 }]}>Join the{"\n"}dealer network</Text>
  </View>;
  return <View style={{ width: "48%", justifyContent: "flex-end", overflow: "hidden" }}>
    <View style={{ flex: 1, minHeight: 280 }}>
      <Image source={photo} accessible={false} resizeMode="cover" style={StyleSheet.absoluteFill} />
      <LinearGradient colors={["transparent", "#0c0f11"]} style={{ position: "absolute", bottom: 0, width: "100%", height: "24%" }} />
    </View>
    <View style={{ paddingHorizontal: "6%", paddingBottom: compact ? 22 : 48, gap: compact ? 8 : 14 }}>
      <View style={s.row}><Text style={s.kicker}>DEALER APPLICATION</Text><View style={{ height: 1, width: 80, backgroundColor: "#527568" }} /></View>
      <Text style={[s.headline, { fontSize: compact ? 32 : 44, lineHeight: compact ? 42 : 56 }]}>Join the dealer network</Text>
    </View>
    <View style={{ flexDirection: "row", paddingHorizontal: 8, paddingBottom: compact ? 24 : 46 }}>
      {labels.map((label, i) => {
        const Icon = i < step ? Check : icons[i];
        const active = i === step;
        return <View key={label} style={{ flex: 1, alignItems: "center", gap: 7 }} accessibilityState={{ selected: active }}>
          {i > 0 && <View style={[s.line, { left: 0, right: "50%", backgroundColor: i <= step ? mint : "#72797c" }]} />}
          {i < labels.length - 1 && <View style={[s.line, { right: 0, left: "50%", backgroundColor: i < step ? mint : "#72797c" }]} />}
          <View style={[s.node, i <= step && { borderColor: mint }, active && { backgroundColor: mint }]}>
            <Icon color={active ? C.void : i < step ? mint : C.white} size={18} strokeWidth={1.6} />
          </View>
          <Text style={[TYPE.textXs, { color: active ? mint : "#e1e5e6", textAlign: "center" }]}>{label}</Text>
        </View>;
      })}
    </View>
  </View>;
}

export function Progress({ wide, step, status, saved, failed }: {
  wide: boolean; step: number; status: string; saved: boolean; failed: boolean;
}) {
  return <View style={{ gap: 10 }}>
    <View style={[s.row, { justifyContent: "space-between", flexWrap: "wrap" }]}>
      <Text style={s.kicker}>STEP {step + 1} OF {STEPS.length}</Text>
      <View style={[s.row, { gap: 6 }]}>
        {saved && <CloudCheck color={mint} size={19} />}
        <Text accessibilityLiveRegion="polite" style={[TYPE.textXs, { color: failed ? C.red : saved ? mint : C.white }]}>{status}</Text>
      </View>
    </View>
    {!wide && <View accessibilityRole="progressbar" accessibilityLabel={STEPS[step]}
      accessibilityValue={{ min: 0, max: STEPS.length, now: step + 1 }} style={{ flexDirection: "row", gap: 5 }}>
      {STEPS.map((name, i) => <View key={name} style={{ flex: 1, height: 4, borderRadius: 3, backgroundColor: i <= step ? mint : "#53595e" }} />)}
    </View>}
  </View>;
}

export function ContinueButton({ label, disabled, onPress }: { label: string; disabled: boolean; onPress: () => void }) {
  return <Pressable accessibilityRole="button" accessibilityState={{ disabled }} disabled={disabled} onPress={onPress}
    style={({ pressed }) => ({ opacity: disabled ? 0.55 : pressed ? 0.8 : 1, flexShrink: 1 })}>
    <LinearGradient colors={["#96f7d5", "#5debb3"]} style={s.action}>
      <Text style={[TYPE.textMd, body(700), { color: "#08231a", flexShrink: 1, textAlign: "center" }]}>{label}</Text>
      <ArrowRight size={20} color="#08231a" />
    </LinearGradient>
  </Pressable>;
}

export const s = StyleSheet.create({
  bar: { borderBottomWidth: 1, borderColor: "#414649", flexDirection: "row", justifyContent: "space-between", alignItems: "center" },
  row: { flexDirection: "row", gap: 14, alignItems: "center" },
  signIn: { borderWidth: 1, borderColor: "#848a8e", borderRadius: 8, paddingHorizontal: 16, minHeight: 40, justifyContent: "center" },
  copy: { ...TYPE.textSm, color: "#c5cbd1" },
  headline: { ...heading(700), color: C.white },
  kicker: { ...TYPE.textXs, letterSpacing: 2, color: mint },
  line: { position: "absolute", top: 18, height: 1 },
  node: { width: 36, height: 36, borderWidth: 1, borderRadius: 18, borderColor: "#a2aaae", backgroundColor: "#111416", justifyContent: "center", alignItems: "center" },
  panel: { borderWidth: 1, borderColor: "#475155", borderTopColor: "#97a5ab", borderLeftColor: "#667176", borderRadius: 20 },
  action: { borderRadius: 10, borderWidth: 1, borderColor: "#a9f7d5", flexDirection: "row", gap: 16, paddingHorizontal: 18, paddingVertical: 12, justifyContent: "center", alignItems: "center", minHeight: 50 },
});
